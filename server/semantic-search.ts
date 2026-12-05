import { z } from "zod";
import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  parseIndexedTags,
  toNote,
  type NoteRow,
  type SqliteDatabase,
} from "./core";
import { searchableNoteTextFromMarkdown } from "./note-search";

type Environment = Record<string, string | undefined>;
type Config = {
  url: string;
  model: string;
  key: string;
  chunkSize: number;
  dimensions?: number;
  documentPrefix: string;
  queryPrefix: string;
  hash: string;
};

export function semanticConfig(env: Environment): Config | null {
  const url = env.XIANGYING_EMBEDDING_URL?.trim() ?? "";
  const model = env.XIANGYING_EMBEDDING_MODEL?.trim() ?? "";
  if (!url && !model) return null;
  if (!url || !model)
    throw new Error("必须同时配置 XIANGYING_EMBEDDING_URL 和 XIANGYING_EMBEDDING_MODEL");
  const parsed = new URL(url);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    throw new Error("嵌入端点地址无效");
  const chunkSize = Number(env.XIANGYING_EMBEDDING_CHUNK_SIZE ?? "512");
  if (!Number.isInteger(chunkSize) || chunkSize < 64 || chunkSize > 8192)
    throw new Error("嵌入分段长度必须为 64 到 8192");
  const rawDimensions = env.XIANGYING_EMBEDDING_DIMENSIONS?.trim();
  const dimensions = rawDimensions ? Number(rawDimensions) : undefined;
  if (
    dimensions !== undefined &&
    (!/^[0-9]+$/.test(rawDimensions!) ||
      !Number.isSafeInteger(dimensions) ||
      dimensions < 1 ||
      dimensions > 16384)
  )
    throw new Error("嵌入向量维度必须为 1 到 16384 的整数");
  const documentPrefix = env.XIANGYING_EMBEDDING_DOCUMENT_PREFIX ?? "";
  const queryPrefix = env.XIANGYING_EMBEDDING_QUERY_PREFIX ?? "";
  const identity = [url, model, chunkSize, documentPrefix, queryPrefix, 1];
  if (dimensions !== undefined) identity.push(dimensions);
  const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify(identity)).digest("hex");
  return {
    url,
    model,
    key: env.XIANGYING_EMBEDDING_API_KEY ?? "",
    chunkSize,
    dimensions,
    documentPrefix,
    queryPrefix,
    hash,
  };
}

const responseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number().finite()).min(1).max(16384),
    }),
  ),
});
async function embed(config: Config, input: string): Promise<Float32Array> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (config.key) headers.set("Authorization", `Bearer ${config.key}`);
  const response = await fetch(config.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model,
      input,
      ...(config.dimensions !== undefined ? { dimensions: config.dimensions } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`嵌入端点返回 HTTP ${response.status}`);
  const result = responseSchema.safeParse(await response.json());
  if (!result.success || result.data.data.length !== 1 || result.data.data[0].index !== 0)
    throw new Error("嵌入端点返回无效向量");
  const vector = Float32Array.from(result.data.data[0].embedding);
  if (config.dimensions !== undefined && vector.length !== config.dimensions)
    throw new Error("嵌入端点返回的向量维度与配置不一致");
  let norm = 0;
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error("嵌入向量包含无效数值");
    norm += value * value;
  }
  if (!Number.isFinite(norm) || norm === 0) throw new Error("嵌入向量长度无效");
  norm = Math.sqrt(norm);
  for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  return vector;
}

function chunks(title: string, content: string, config: Config): string[] {
  const prefix = `${config.documentPrefix}${title.trim() || "未命名笔记"}\n`;
  const budget = config.chunkSize - Array.from(prefix).length;
  if (budget < 1) throw new Error("笔记标题和文档前缀超过分段长度");
  const text = Array.from(content.trim());
  if (!text.length) return [prefix.trim()];
  const output: string[] = [];
  const overlap = Math.min(40, Math.floor(budget / 10));
  for (let start = 0; start < text.length; start += Math.max(1, budget - overlap)) {
    output.push(prefix + text.slice(start, start + budget).join(""));
    if (start + budget >= text.length) break;
  }
  return output;
}

export function semanticIndexProgress(database: SqliteDatabase, configHash: string) {
  const row = database
    .query<{ total: number; ready: number }, [string]>(
      `
    SELECT count(*) AS total,
      count(CASE WHEN i.version = n.version AND i.config_hash = ? THEN 1 END) AS ready
    FROM notes n LEFT JOIN semantic_note_index i ON i.note_id = n.id
    WHERE n.deleted_at IS NULL
  `,
    )
    .get(configHash)!;
  return { total: row.total, ready: row.ready, pending: row.total - row.ready };
}

type Pending = { id: string; version: number; title: string; content_markdown: string };
class SemanticIndexError extends Error {
  constructor(
    readonly noteId: string,
    readonly version: number,
  ) {
    super("笔记索引失败");
  }
}

export async function indexOneSemanticNote(
  database: SqliteDatabase,
  config: Config,
  retryAfter: Map<string, { version: number; time: number }> = new Map(),
  onChunkProgress?: (completed: number, total: number) => void,
): Promise<boolean> {
  database
    .query(
      "DELETE FROM semantic_note_index WHERE note_id IN (SELECT id FROM notes WHERE deleted_at IS NOT NULL)",
    )
    .run();
  const pending = database.query<Pending, [string]>(
    `SELECT n.id, n.version, n.title, n.content_markdown FROM notes n LEFT JOIN semantic_note_index i ON i.note_id = n.id WHERE n.deleted_at IS NULL AND (i.note_id IS NULL OR i.version != n.version OR i.config_hash != ?) ORDER BY n.updated_at DESC`,
  );
  let note: Pending | undefined;
  for (const candidate of pending.iterate(config.hash)) {
    const retry = retryAfter.get(candidate.id);
    if (!retry || retry.version !== candidate.version || retry.time <= Date.now()) {
      note = candidate;
      break;
    }
  }
  if (!note) return false;
  let parts: string[];
  const vectors: Float32Array[] = [];
  try {
    parts = chunks(note.title, searchableNoteTextFromMarkdown(note.content_markdown), config);
    onChunkProgress?.(0, parts.length);
    for (const part of parts) {
      vectors.push(await embed(config, part));
      onChunkProgress?.(vectors.length, parts.length);
    }
    if (vectors.some((vector) => vector.length !== vectors[0].length))
      throw new Error("维度不一致");
  } catch {
    throw new SemanticIndexError(note.id, note.version);
  }
  const indexedNote = note;
  database
    .transaction(() => {
      const current = database
        .query<{ version: number; deleted_at: number | null }, [string]>(
          "SELECT version, deleted_at FROM notes WHERE id = ?",
        )
        .get(indexedNote.id);
      if (!current || current.version !== indexedNote.version || current.deleted_at !== null)
        return;
      database.query("DELETE FROM semantic_note_index WHERE note_id = ?").run(indexedNote.id);
      database
        .query("INSERT INTO semantic_note_index (note_id, version, config_hash) VALUES (?, ?, ?)")
        .run(indexedNote.id, indexedNote.version, config.hash);
      const insert = database.query(
        "INSERT INTO semantic_note_chunks (note_id, ordinal, text, embedding) VALUES (?, ?, ?, ?)",
      );
      parts.forEach((part, index) =>
        insert.run(indexedNote.id, index, part, new Uint8Array(vectors[index].buffer)),
      );
    })
    .immediate();
  retryAfter.delete(indexedNote.id);
  return true;
}

export function startSemanticIndexer(database: SqliteDatabase, env: Environment) {
  let config: Config | null;
  try {
    config = semanticConfig(env);
  } catch (error) {
    console.error("[semantic] 配置错误", error instanceof Error ? error.message : "配置无效");
    return async () => {};
  }
  if (!config) {
    console.info("[semantic] 未配置，语义搜索已关闭");
    return async () => {};
  }
  const activeConfig = config;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  let delay = 1000;
  let reportedIdle = false;
  const retryAfter = new Map<string, { version: number; time: number }>();
  const run = () => {
    running = (async () => {
      try {
        const hasWork = await indexOneSemanticNote(
          database,
          activeConfig,
          retryAfter,
          (completed, total) => {
            if (total > 1 && (completed === 0 || (completed % 10 === 0 && completed < total)))
              console.info(`[semantic] 正在索引笔记：片段 ${completed}/${total}`);
          },
        );
        delay = 1000;
        if (hasWork) {
          const progress = semanticIndexProgress(database, activeConfig.hash);
          console.info(
            `[semantic] 索引进度：${progress.ready}/${progress.total} 篇完成，${progress.pending} 篇待处理`,
          );
          reportedIdle = false;
        } else if (!reportedIdle) {
          const progress = semanticIndexProgress(database, activeConfig.hash);
          console.info(
            progress.pending === 0
              ? `[semantic] 索引完成：${progress.ready}/${progress.total} 篇`
              : `[semantic] 索引等待重试：${progress.ready}/${progress.total} 篇完成，${progress.pending} 篇待处理`,
          );
          reportedIdle = true;
        }
        if (!stopped) timer = setTimeout(run, hasWork ? 0 : 5000);
      } catch (error) {
        if (error instanceof SemanticIndexError) {
          retryAfter.set(error.noteId, { version: error.version, time: Date.now() + 60_000 });
          console.warn("[semantic] 笔记索引失败，将稍后重试");
        } else {
          console.error("[semantic] 索引处理失败，将稍后重试", error);
        }
        delay = Math.min(delay * 2, 60_000);
        if (!stopped) timer = setTimeout(run, delay);
      }
    })();
  };
  const initial = semanticIndexProgress(database, activeConfig.hash);
  console.info(
    `[semantic] 索引服务已启动：${initial.ready}/${initial.total} 篇完成，${initial.pending} 篇待处理`,
  );
  run();
  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await running;
  };
}

export async function semanticSearch(
  database: SqliteDatabase,
  env: Environment,
  userId: string,
  input: { query: string; view?: string; notebookId?: string; limit?: number },
) {
  let config: Config | null;
  try {
    config = semanticConfig(env);
  } catch {
    return { error: { code: "SEMANTIC_NOT_CONFIGURED", message: "语义搜索配置无效" } };
  }
  if (!config) return { error: { code: "SEMANTIC_NOT_CONFIGURED", message: "语义搜索未配置" } };
  const query = input.query.trim();
  if (!query || query.length > 80)
    return { error: { code: "INVALID_ARGUMENT", message: "查询不能为空且不能超过 80 个字符" } };
  if (input.view && !["all", "inbox", "favorites"].includes(input.view))
    return { error: { code: "INVALID_VIEW", message: "语义搜索不支持此视图" } };
  let vector: Float32Array;
  try {
    vector = await embed(config, config.queryPrefix + query);
  } catch {
    return { error: { code: "SEMANTIC_PROVIDER_ERROR", message: "嵌入服务不可用，请稍后重试" } };
  }
  const rows = database
    .query<
      { id: string; embedding: Uint8Array; text: string },
      [string, string, string, string, string, string]
    >(
      `SELECT n.id, c.embedding, c.text FROM notes n JOIN semantic_note_index i ON i.note_id = n.id AND i.version = n.version AND i.config_hash = ? JOIN semantic_note_chunks c ON c.note_id = n.id JOIN notebooks b ON b.id = n.notebook_id WHERE n.user_id = ? AND n.deleted_at IS NULL AND (? = '' OR n.notebook_id = ?) AND (? != 'favorites' OR n.is_favorite = 1) AND (? != 'inbox' OR b.is_system = 1)`,
    )
    .all(
      config.hash,
      userId,
      input.notebookId ?? "",
      input.notebookId ?? "",
      input.view ?? "all",
      input.view ?? "all",
    );
  const scores = new Map<string, { score: number; text: string }>();
  for (const row of rows) {
    if (row.embedding.byteLength !== vector.byteLength)
      return {
        error: {
          code: "SEMANTIC_DIMENSION_MISMATCH",
          message: "索引与查询向量维度不一致，请检查模型配置",
        },
      };
    const values = new Float32Array(
      row.embedding.buffer.slice(
        row.embedding.byteOffset,
        row.embedding.byteOffset + row.embedding.byteLength,
      ),
    );
    let score = 0;
    for (let i = 0; i < vector.length; i++) score += vector[i] * values[i];
    if (!Number.isFinite(score))
      return { error: { code: "SEMANTIC_INDEX_INVALID", message: "语义索引数据无效" } };
    if (!scores.has(row.id) || score > scores.get(row.id)!.score)
      scores.set(row.id, { score, text: row.text });
  }
  const ranked = [...scores]
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, Math.max(1, Math.min(input.limit ?? 100, 100)));
  const read = database.query<NoteRow & { tags_json: string }, [string, string]>(
    `SELECT ${NOTE_LIST_SELECT} FROM ${NOTE_FROM} WHERE n.id = ? AND n.user_id = ? AND n.deleted_at IS NULL`,
  );
  const notes = ranked.flatMap(([id, match]) => {
    const row = read.get(id, userId);
    return row
      ? [
          {
            ...toNote(row, parseIndexedTags(row.tags_json)),
            semanticScore: match.score,
            semanticSnippet: match.text.slice(
              (config.documentPrefix + row.title + "\n").length,
              (config.documentPrefix + row.title + "\n").length + 180,
            ),
          },
        ]
      : [];
  });
  const pending =
    database
      .query<{ count: number }, [string, string]>(
        `SELECT count(*) AS count FROM notes n LEFT JOIN semantic_note_index i ON i.note_id = n.id WHERE n.user_id = ? AND n.deleted_at IS NULL AND (i.note_id IS NULL OR i.version != n.version OR i.config_hash != ?)`,
      )
      .get(userId, config.hash)?.count ?? 0;
  return { notes, total: notes.length, incomplete: pending > 0, pending };
}
