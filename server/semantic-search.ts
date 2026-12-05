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
import { searchableBlocksFromMarkdown } from "./search-text";
import { normalizeNoteId } from "../shared/note-id";
import type { WikiLinkMatch } from "../shared/wiki-links";

export const SEMANTIC_SEARCH_LIMIT = 10;
export const SEMANTIC_INDEX_CONFIG_KEY = "semantic-index-config";
export const SEMANTIC_INDEX_VECTOR_SIZE_KEY = "semantic-index-vector-size";
export const SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY = "semantic-index-vector-size-candidate";
const SEMANTIC_INDEX_FORMAT_VERSION = "text-v2-grapheme-v1";
const MAX_SEMANTIC_INDEX_ATTEMPTS = 8;
const DEFAULT_MAX_SCAN_CHUNKS = 250_000;

type Environment = Record<string, string | undefined>;
type Config = {
  url: string;
  model: string;
  key: string;
  chunkSize: number;
  chunkStrategy: "fixed" | "paragraph";
  batchSize: number;
  dimensions?: number;
  documentPrefix: string;
  queryPrefix: string;
  minScore: number;
  hash: string;
  concurrency: number;
  maxScanChunks: number;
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
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname))
    throw new Error("远程嵌入端点必须使用 HTTPS；HTTP 仅允许本机回环地址");
  const chunkSize = Number(env.XIANGYING_EMBEDDING_CHUNK_SIZE ?? "512");
  if (!Number.isInteger(chunkSize) || chunkSize < 64 || chunkSize > 8192)
    throw new Error("嵌入分段长度必须为 64 到 8192");
  const chunkStrategy = env.XIANGYING_EMBEDDING_CHUNK_STRATEGY ?? "fixed";
  if (chunkStrategy !== "fixed" && chunkStrategy !== "paragraph")
    throw new Error("嵌入分段策略必须为 fixed 或 paragraph");
  const batchSize = Number(env.XIANGYING_EMBEDDING_BATCH_SIZE ?? "1");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 32)
    throw new Error("嵌入批量大小必须为 1 到 32");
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
  const concurrency = Number(env.XIANGYING_EMBEDDING_CONCURRENCY ?? "4");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16)
    throw new Error("嵌入并发数必须为 1 到 16 的整数");
  const documentPrefix = env.XIANGYING_EMBEDDING_DOCUMENT_PREFIX ?? "";
  const queryPrefix = env.XIANGYING_EMBEDDING_QUERY_PREFIX ?? "";
  if (textCharacters(documentPrefix).length + 3 > chunkSize)
    throw new Error("文档前缀过长，分段长度至少需比文档前缀多 3 个字符");
  if (textCharacters(queryPrefix).length > chunkSize) throw new Error("查询前缀不能超过分段长度");
  const maxScanChunks = Number(
    env.XIANGYING_EMBEDDING_MAX_SCAN_CHUNKS ?? String(DEFAULT_MAX_SCAN_CHUNKS),
  );
  if (!Number.isInteger(maxScanChunks) || maxScanChunks < 1_000 || maxScanChunks > 5_000_000)
    throw new Error("语义搜索扫描片段上限必须为 1000 到 5000000 的整数");
  const rawMinScore = env.XIANGYING_EMBEDDING_MIN_SCORE?.trim();
  const minScore = rawMinScore ? Number(rawMinScore) : 0.5;
  if (!Number.isFinite(minScore) || minScore < -1 || minScore > 1)
    throw new Error("语义搜索最低相似度必须为 -1 到 1 的数字");
  // 保留原查询前缀的位置，使未配置查询前缀的已有索引继续有效。
  const identity = [url, model, chunkSize, documentPrefix, "", 1, SEMANTIC_INDEX_FORMAT_VERSION];
  if (dimensions !== undefined) identity.push(dimensions);
  if (chunkStrategy === "paragraph") identity.push("paragraph-v1");
  const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify(identity)).digest("hex");
  return {
    url,
    model,
    key: env.XIANGYING_EMBEDDING_API_KEY ?? "",
    chunkSize,
    chunkStrategy,
    batchSize,
    dimensions,
    documentPrefix,
    queryPrefix,
    minScore,
    hash,
    concurrency,
    maxScanChunks,
  };
}

function isLoopbackHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

const responseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number().finite()).min(1).max(16384),
    }),
  ),
});
class EmbeddingHttpError extends Error {
  readonly retryAt: number;
  readonly status: number;

  constructor(status: number, retryAfter: string | null) {
    super(`嵌入端点返回 HTTP ${status}`);
    this.status = status;
    const now = Date.now();
    const fallback = status === 429 ? now + 60_000 : 0;
    if (status !== 429 || !retryAfter) {
      this.retryAt = fallback;
      return;
    }
    const value = /^\d+$/.test(retryAfter)
      ? now + Number(retryAfter) * 1000
      : Date.parse(retryAfter);
    const deadline = Number.isSafeInteger(value) && value >= now ? value : fallback;
    this.retryAt = deadline;
  }
}

async function embed(config: Config, input: string | string[], signal?: AbortSignal) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (config.key) headers.set("Authorization", `Bearer ${config.key}`);
  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.model,
        input,
        ...(config.dimensions !== undefined ? { dimensions: config.dimensions } : {}),
      }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("网络错误或请求超时");
  }
  if (!response.ok)
    throw new EmbeddingHttpError(response.status, response.headers.get("Retry-After"));
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("嵌入端点返回无效 JSON");
  }
  const result = responseSchema.safeParse(body);
  const expected = typeof input === "string" ? 1 : input.length;
  if (!result.success || result.data.data.length !== expected)
    throw new Error("嵌入端点返回无效向量");
  const entries = result.data.data.sort((a, b) => a.index - b.index);
  return entries.map((entry, index) => {
    if (entry.index !== index) throw new Error("嵌入端点返回无效向量序号");
    return normalizedVector(entry.embedding, config.dimensions);
  });
}

function squaredNorm(vector: Float32Array) {
  let norm = 0;
  for (const value of vector) norm += value * value;
  return norm;
}

function normalizedVector(values: number[], dimensions?: number) {
  const vector = Float32Array.from(values);
  if (dimensions !== undefined && vector.length !== dimensions)
    throw new Error("嵌入端点返回的向量维度与配置不一致");
  const norm = squaredNorm(vector);
  if (!Number.isFinite(norm) || norm === 0) throw new Error("嵌入向量长度无效");
  const length = Math.sqrt(norm);
  for (let i = 0; i < vector.length; i++) vector[i] /= length;
  return vector;
}

function cosineSimilarity(query: Float32Array, candidate: Float32Array, queryNorm: number) {
  let dot = 0;
  let candidateNorm = 0;
  for (let i = 0; i < query.length; i++) {
    const value = candidate[i];
    dot += query[i] * value;
    candidateNorm += value * value;
  }
  const score = dot / Math.sqrt(queryNorm * candidateNorm);
  if (Math.abs(score) >= 1 - 4 * Number.EPSILON) return Math.sign(score);
  return score;
}

type GraphemeSegmenter = {
  segment(input: string): Iterable<{ segment: string }>;
};

const SegmenterConstructor = (
  Intl as unknown as {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity: "grapheme" },
    ) => GraphemeSegmenter;
  }
).Segmenter;
const graphemeSegmenter = SegmenterConstructor
  ? new SegmenterConstructor(undefined, { granularity: "grapheme" })
  : undefined;

function textCharacters(text: string) {
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), (part) => part.segment)
    : Array.from(text);
}

type WikiLinkText = (link: WikiLinkMatch) => string;

function fittedTitle(title: string, maxCharacters: number) {
  const characters = textCharacters(title);
  if (characters.length <= maxCharacters) return title;
  if (maxCharacters === 1) return characters[0];
  return `${characters.slice(0, maxCharacters - 1).join("")}…`;
}

function chunkPrefix(title: string, config: Config) {
  const fullTitle = title.trim() || "未命名笔记";
  const availableTitleCharacters =
    config.chunkSize - textCharacters(config.documentPrefix).length - 2;
  const maxTitleCharacters =
    textCharacters(fullTitle).length <= availableTitleCharacters
      ? availableTitleCharacters
      : Math.max(1, Math.min(availableTitleCharacters, Math.floor(config.chunkSize / 2)));
  return `${config.documentPrefix}${fittedTitle(fullTitle, maxTitleCharacters)}\n`;
}

function chunks(
  title: string,
  markdown: string,
  config: Config,
  wikiLinkText: WikiLinkText,
): string[] {
  const prefix = chunkPrefix(title, config);
  const budget = config.chunkSize - textCharacters(prefix).length;
  if (budget < 1) throw new Error("笔记标题和文档前缀超过分段长度");
  if (config.chunkStrategy === "paragraph") {
    const result: string[] = [];
    let group = "";
    let length = 0;
    for (const block of searchableBlocksFromMarkdown(markdown, wikiLinkText)) {
      const characters = textCharacters(block);
      if (group && length + characters.length + 1 > budget) {
        result.push(prefix + group);
        group = "";
        length = 0;
      }
      if (characters.length > budget) {
        for (const segment of splitCharacters(characters, budget)) result.push(prefix + segment);
      } else {
        group += group ? "\n" + block : block;
        length += characters.length + (length ? 1 : 0);
      }
    }
    if (group) result.push(prefix + group);
    return result.length ? result : [prefix.trim()];
  }
  const text = textCharacters(searchableNoteTextFromMarkdown(markdown, undefined, wikiLinkText));
  return text.length
    ? splitCharacters(text, budget).map((segment) => prefix + segment)
    : [prefix.trim()];
}

function splitCharacters(text: string[], budget: number) {
  const output: string[] = [];
  const overlap = Math.min(40, Math.floor(budget / 10));
  for (let start = 0; start < text.length; start += Math.max(1, budget - overlap)) {
    output.push(text.slice(start, start + budget).join(""));
    if (start + budget >= text.length) break;
  }
  return output;
}

export function semanticIndexProgress(database: SqliteDatabase, configHash: string) {
  const row = database
    .query<{ total: number; ready: number }, [string]>(
      `
    SELECT count(*) AS total,
      count(CASE WHEN i.version = n.semantic_revision AND i.config_hash = ? THEN 1 END) AS ready
    FROM notes n LEFT JOIN semantic_note_index i ON i.note_id = n.id
    WHERE n.deleted_at IS NULL
  `,
    )
    .get(configHash)!;
  const failed =
    database
      .query<{ count: number }, []>(
        "SELECT count(*) AS count FROM semantic_index_jobs WHERE failed_at IS NOT NULL",
      )
      .get()?.count ?? 0;
  return {
    total: row.total,
    ready: row.ready,
    pending: Math.max(0, row.total - row.ready - failed),
    failed,
  };
}

type Pending = {
  id: string;
  user_id: string;
  revision: number;
  title: string;
  content_markdown: string;
};

function queuedConfiguration(database: SqliteDatabase) {
  return database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(SEMANTIC_INDEX_CONFIG_KEY)?.value;
}

function indexedVectorSize(database: SqliteDatabase) {
  const row = database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(SEMANTIC_INDEX_VECTOR_SIZE_KEY);
  if (!row) return undefined;
  const size = Number(row.value);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

function vectorSizeCandidate(database: SqliteDatabase) {
  const value = database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY)?.value;
  if (!value) return undefined;
  const [sizeText, countText] = value.split(":");
  const size = Number(sizeText);
  const count = Number(countText);
  if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(count) || count <= 0)
    return undefined;
  return { size, count };
}

function clearVectorSizeCandidate(database: SqliteDatabase) {
  database
    .query("DELETE FROM app_metadata WHERE key = ?")
    .run(SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY);
}

function acceptVectorSize(
  database: SqliteDatabase,
  configHash: string,
  beforeRequest: number | undefined,
  size: number,
) {
  if (!Number.isSafeInteger(size) || size <= 0) return false;
  const current = indexedVectorSize(database);
  if (current === size) {
    clearVectorSizeCandidate(database);
    return true;
  }
  // Another response may have changed dimensions while this request was in flight.
  if (current !== beforeRequest) return false;
  if (current !== undefined) {
    const candidate = vectorSizeCandidate(database);
    const count = candidate?.size === size ? candidate.count + 1 : 1;
    if (count < 2) {
      database
        .query("INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)")
        .run(SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY, `${size}:${count}`);
      return false;
    }
  }
  database
    .transaction(() => {
      const removed = database
        .query<{ note_id: string }, [string, number]>(
          `DELETE FROM semantic_note_index
           WHERE config_hash = ? AND note_id IN (
             SELECT note_id FROM semantic_note_chunks WHERE length(embedding) != ?
           )
           RETURNING note_id`,
        )
        .all(configHash, size);
      const requeue = database.query(`
        INSERT INTO semantic_index_jobs (note_id)
        SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL
        ON CONFLICT(note_id) DO UPDATE SET
          available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL
      `);
      for (const { note_id } of removed) requeue.run(note_id);
      database
        .query(
          "DELETE FROM semantic_pending_chunks WHERE config_hash = ? AND length(embedding) != ?",
        )
        .run(configHash, size);
      database
        .query("INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)")
        .run(SEMANTIC_INDEX_VECTOR_SIZE_KEY, String(size));
      database
        .query("DELETE FROM app_metadata WHERE key = ?")
        .run(SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY);
    })
    .immediate();
  return true;
}

function prepareSemanticJobs(database: SqliteDatabase, configHash: string) {
  if (queuedConfiguration(database) === configHash) return;
  database
    .transaction(() => {
      database.exec("DELETE FROM semantic_index_jobs");
      database
        .query("DELETE FROM app_metadata WHERE key IN (?, ?)")
        .run(SEMANTIC_INDEX_VECTOR_SIZE_KEY, SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY);
      // Content changes enqueue at zero so live edits precede historical backfill.
      database
        .query(
          `
      INSERT INTO semantic_index_jobs (note_id, available_at)
      SELECT n.id, 1 FROM notes n LEFT JOIN semantic_note_index i ON i.note_id = n.id
      WHERE n.deleted_at IS NULL
        AND (i.note_id IS NULL OR i.version != n.semantic_revision OR i.config_hash != ?)
    `,
        )
        .run(configHash);
      database
        .query(
          `
      INSERT INTO app_metadata (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `,
        )
        .run(SEMANTIC_INDEX_CONFIG_KEY, configHash);
    })
    .immediate();
}

function resetFailedSemanticJobs(database: SqliteDatabase) {
  database
    .query(
      `UPDATE semantic_index_jobs
       SET available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL
       WHERE failed_at IS NOT NULL`,
    )
    .run();
}

const PERMANENT_EMBEDDING_STATUSES = new Set([400, 401, 403, 404, 413, 422]);

function retryDelay(attempts: number) {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

class SemanticIndexError extends Error {
  readonly retryAt: number;
  readonly permanent: boolean;

  constructor(
    readonly noteId: string,
    readonly revision: number,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : "未知错误", { cause });
    this.retryAt = cause instanceof EmbeddingHttpError ? cause.retryAt : 0;
    this.permanent =
      cause instanceof EmbeddingHttpError && PERMANENT_EMBEDDING_STATUSES.has(cause.status);
  }
}

type EmbedParts = (input: string | string[]) => Promise<Float32Array[]>;

function wikiLinkTextForUser(database: SqliteDatabase, userId: string): WikiLinkText {
  const lookup = database.query<{ title: string }, [string, string]>(
    "SELECT title FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
  );
  const cache = new Map<string, string | null>();
  return (link) => {
    if (link.alias) return link.alias;
    const target = normalizeNoteId(link.target);
    let title = cache.get(target);
    if (!cache.has(target)) {
      title = lookup.get(target, userId)?.title.trim() || null;
      cache.set(target, title);
    }
    return title || link.label || " ";
  };
}

export async function indexOneSemanticNote(
  database: SqliteDatabase,
  config: Config,
  inFlight: Set<string> = new Set(),
  embedParts: EmbedParts = (input) => embed(config, input),
): Promise<boolean> {
  prepareSemanticJobs(database, config.hash);
  const candidates = database
    .query<{ note_id: string }, [number, number]>(
      `
    SELECT j.note_id FROM semantic_index_jobs j
    JOIN notes n ON n.id = j.note_id
    WHERE j.available_at <= ? AND j.failed_at IS NULL AND n.deleted_at IS NULL
    ORDER BY j.available_at, j.note_id LIMIT ?
  `,
    )
    .all(Date.now(), inFlight.size + 1);
  const candidate = candidates.find(({ note_id }) => !inFlight.has(note_id));
  if (!candidate) return false;
  const note = database
    .query<Pending, [string]>(
      `
    SELECT id, user_id, semantic_revision AS revision, title, content_markdown
    FROM notes WHERE id = ? AND deleted_at IS NULL
  `,
    )
    .get(candidate.note_id);
  if (!note) return false;
  inFlight.add(note.id);
  try {
    const parts = chunks(
      note.title,
      note.content_markdown,
      config,
      wikiLinkTextForUser(database, note.user_id),
    );
    database
      .query("DELETE FROM semantic_pending_chunks WHERE note_id = ? AND config_hash != ?")
      .run(note.id, config.hash);
    const currentParts = new Set(parts);
    const pendingParts = database
      .query<{ text: string }, [string]>(
        "SELECT text FROM semantic_pending_chunks WHERE note_id = ?",
      )
      .all(note.id);
    const removePending = database.query(
      "DELETE FROM semantic_pending_chunks WHERE note_id = ? AND text = ?",
    );
    for (const pendingPart of pendingParts) {
      if (!currentParts.has(pendingPart.text)) removePending.run(note.id, pendingPart.text);
    }
    const saved = database
      .query<{ text: string; embedding: Uint8Array }, [string, string]>(
        `SELECT c.text, c.embedding FROM semantic_note_chunks c JOIN semantic_note_index i ON i.note_id = c.note_id WHERE c.note_id = ? AND i.config_hash = ?
       UNION ALL SELECT text, embedding FROM semantic_pending_chunks WHERE note_id = ?1 AND config_hash = ?2`,
      )
      .all(note.id, config.hash);
    const cachedSize = indexedVectorSize(database) ?? saved[0]?.embedding.byteLength;
    const cache = new Map(
      saved
        .filter((row) => row.embedding.byteLength === cachedSize)
        .map((row) => [row.text, row.embedding]),
    );
    const missing = [...new Set(parts.filter((part) => !cache.has(part)))];
    const saveParts = database.transaction((batch: string[], vectors: Float32Array[]) => {
      const save = database.query(`
        INSERT OR REPLACE INTO semantic_pending_chunks (note_id, config_hash, text, embedding)
        SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM notes WHERE id = ? AND deleted_at IS NULL)
      `);
      for (const [index, part] of batch.entries()) {
        const bytes = new Uint8Array(vectors[index].buffer);
        save.run(note.id, config.hash, part, bytes, note.id);
        cache.set(part, bytes);
      }
    });
    let next = 0;
    let retry = false;
    const work = async () => {
      while (!retry && next < missing.length) {
        const batch = missing.slice(next, next + config.batchSize);
        next += config.batchSize;
        const beforeRequest = indexedVectorSize(database);
        const vectors = await embedParts(batch.length === 1 ? batch[0] : batch);
        const size = vectors[0].byteLength;
        if (vectors.some((vector) => vector.byteLength !== size)) throw new Error("向量维度不一致");
        if (!acceptVectorSize(database, config.hash, beforeRequest, size)) {
          retry = true;
          return;
        }
        saveParts.immediate(batch, vectors);
      }
    };
    const results = await Promise.allSettled(
      Array.from(
        { length: Math.min(config.concurrency, Math.ceil(missing.length / config.batchSize)) },
        work,
      ),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    const size = indexedVectorSize(database) ?? cachedSize;
    if (retry) return true;
    const vectors: Uint8Array[] = [];
    for (const part of parts) {
      const vector = cache.get(part);
      if (!vector || vector.byteLength !== size) return true;
      vectors.push(vector);
    }
    database
      .transaction(() => {
        const current = database
          .query<{ revision: number; deleted_at: number | null }, [string]>(
            "SELECT semantic_revision AS revision, deleted_at FROM notes WHERE id = ?",
          )
          .get(note.id);
        if (!current || current.revision !== note.revision || current.deleted_at !== null) return;
        database.query("DELETE FROM semantic_note_index WHERE note_id = ?").run(note.id);
        database
          .query("INSERT INTO semantic_note_index (note_id, version, config_hash) VALUES (?, ?, ?)")
          .run(note.id, note.revision, config.hash);
        const insert = database.query(
          "INSERT INTO semantic_note_chunks (note_id, ordinal, text, embedding) VALUES (?, ?, ?, ?)",
        );
        parts.forEach((part, index) => insert.run(note.id, index, part, vectors[index]!));
        database.query("DELETE FROM semantic_pending_chunks WHERE note_id = ?").run(note.id);
        database.query("DELETE FROM semantic_index_jobs WHERE note_id = ?").run(note.id);
      })
      .immediate();
    return true;
  } catch (error) {
    throw new SemanticIndexError(note.id, note.revision, error);
  } finally {
    inFlight.delete(note.id);
  }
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
  const shutdown = new AbortController();
  const { signal } = shutdown;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const running = new Set<Promise<void>>();
  const inFlight = new Set<string>();
  let available = activeConfig.concurrency;
  const waiting: Array<() => void> = [];
  let providerRetry: EmbeddingHttpError | undefined;
  const embedParts: EmbedParts = async (parts) => {
    if (available === 0) await new Promise<void>((resolve) => waiting.push(resolve));
    else available--;
    try {
      signal.throwIfAborted();
      if (providerRetry && providerRetry.retryAt > Date.now()) throw providerRetry;
      return await embed(activeConfig, parts, signal);
    } catch (error) {
      if (error instanceof EmbeddingHttpError && error.retryAt > (providerRetry?.retryAt ?? 0))
        providerRetry = error;
      throw error;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else available++;
    }
  };
  let lastProgressAt = 0;
  let reportedIdle = false;
  const run = (delay = 1000) => {
    const task = (async () => {
      const schedule = (wait: number, nextDelay = 1000) => {
        if (signal.aborted) return;
        const timer = setTimeout(
          () => {
            timers.delete(timer);
            run(nextDelay);
          },
          Math.min(wait, 2_147_483_647),
        );
        timers.add(timer);
      };
      try {
        const hasWork = await indexOneSemanticNote(database, activeConfig, inFlight, embedParts);
        if (signal.aborted) return;
        if (hasWork) {
          if (Date.now() - lastProgressAt >= 5000) {
            lastProgressAt = Date.now();
            const progress = semanticIndexProgress(database, activeConfig.hash);
            console.info(
              `[semantic] 索引进度：${progress.ready}/${progress.total} 篇完成，${progress.pending} 篇待处理，${progress.failed} 篇失败`,
            );
          }
          reportedIdle = false;
        } else if (!reportedIdle && inFlight.size === 0) {
          const progress = semanticIndexProgress(database, activeConfig.hash);
          console.info(
            progress.pending === 0 && progress.failed === 0
              ? `[semantic] 索引完成：${progress.ready}/${progress.total} 篇`
              : progress.failed > 0
                ? `[semantic] 索引完成：${progress.ready}/${progress.total} 篇，${progress.failed} 篇失败`
                : `[semantic] 索引等待重试：${progress.ready}/${progress.total} 篇完成，${progress.pending} 篇待处理`,
          );
          reportedIdle = true;
        }
        schedule(hasWork ? 0 : 5000);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof SemanticIndexError) {
          const job = database
            .query<{ attempts: number }, [string, number]>(
              `SELECT j.attempts FROM semantic_index_jobs j JOIN notes n ON n.id = j.note_id
               WHERE j.note_id = ? AND n.semantic_revision = ?`,
            )
            .get(error.noteId, error.revision);
          if (job) {
            const now = Date.now();
            const attempts = job.attempts + 1;
            const failed = error.permanent || attempts >= MAX_SEMANTIC_INDEX_ATTEMPTS;
            database
              .query(
                `
              UPDATE semantic_index_jobs
              SET attempts = ?, last_error = ?, failed_at = ?, available_at = ?
              WHERE note_id = ?
                AND EXISTS (SELECT 1 FROM notes WHERE id = ? AND semantic_revision = ?)
            `,
              )
              .run(
                attempts,
                error.message.slice(0, 500),
                failed ? now : null,
                failed ? 0 : Math.max(now + 2_000, error.retryAt, now + retryDelay(attempts)),
                error.noteId,
                error.noteId,
                error.revision,
              );
            console.warn(
              `[semantic] 笔记索引失败（${error.noteId}，第 ${attempts} 次）：${error.message}，${failed ? "已停止重试" : "将稍后重试"}`,
            );
          }
        } else {
          console.error("[semantic] 索引处理失败，将稍后重试", error);
        }
        const nextDelay = Math.min(delay * 2, 60_000);
        schedule(Math.max(nextDelay, (providerRetry?.retryAt ?? 0) - Date.now()), nextDelay);
      }
    })();
    running.add(task);
    void task.finally(() => running.delete(task));
  };
  prepareSemanticJobs(database, activeConfig.hash);
  resetFailedSemanticJobs(database);
  const initial = semanticIndexProgress(database, activeConfig.hash);
  console.info(
    `[semantic] 索引服务已启动：${initial.ready}/${initial.total} 篇完成，${initial.pending} 篇待处理，${initial.failed} 篇失败`,
  );
  for (let i = 0; i < activeConfig.concurrency; i++) run();
  return async () => {
    shutdown.abort();
    for (const timer of timers) clearTimeout(timer);
    await Promise.all(running);
  };
}

export async function semanticSearch(
  database: SqliteDatabase,
  env: Environment,
  userId: string,
  input: {
    query: string;
    view?: string;
    notebookId?: string;
    limit?: number;
    signal?: AbortSignal;
  },
) {
  const startedAt = performance.now();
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
  if (input.signal?.aborted)
    return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
  const beforeRequest =
    queuedConfiguration(database) === config.hash ? indexedVectorSize(database) : undefined;
  let vector: Float32Array;
  try {
    [vector] = await embed(config, config.queryPrefix + query, input.signal);
  } catch {
    return { error: { code: "SEMANTIC_PROVIDER_ERROR", message: "嵌入服务不可用，请稍后重试" } };
  }
  const queued = queuedConfiguration(database);
  if (queued === undefined) prepareSemanticJobs(database, config.hash);
  if (queued === undefined || queued === config.hash) {
    acceptVectorSize(database, config.hash, beforeRequest, vector.byteLength);
  }
  const queryNorm = squaredNorm(vector);
  const scanStartedAt = performance.now();
  const scope = input.notebookId ? " AND n.notebook_id = ?" : "";
  const view = input.view === "favorites" ? " AND n.is_favorite = 1" : "";
  const inbox =
    input.view === "inbox" ? " JOIN notebooks b ON b.id = n.notebook_id AND b.is_system = 1" : "";
  const readCandidates = database.query<{ id: string; revision: number }, string[]>(
    `SELECT n.id, n.semantic_revision AS revision
    FROM notes n
    JOIN semantic_note_index i ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?${inbox}
    WHERE n.user_id = ? AND n.deleted_at IS NULL${scope}${view}`,
  );
  const scopeParams = [config.hash, userId, ...(input.notebookId ? [input.notebookId] : [])];
  const candidates = readCandidates.all(...scopeParams);
  const readPage = database.query<
    { embedding: Uint8Array; ordinal: number },
    [string, number, string, number, number]
  >(`SELECT c.embedding, c.ordinal FROM semantic_note_chunks c
    JOIN semantic_note_index i ON i.note_id = c.note_id
    WHERE c.note_id = ? AND i.version = ? AND i.config_hash = ? AND c.ordinal > ?
    ORDER BY c.ordinal LIMIT ?`);
  const pageSize = Math.max(1, Math.min(64, Math.floor(32_768 / vector.length)));
  const scores = new Map<string, { score: number; ordinal: number; revision: number }>();
  let scanned = 0;
  let truncated = false;
  let yielded = false;
  let sliceStartedAt = performance.now();
  for (const { id, revision } of candidates) {
    let ordinal = -1;
    let hasMore = true;
    let best: { score: number; ordinal: number; revision: number } | undefined;
    while (hasMore) {
      if (scanned >= config.maxScanChunks) {
        truncated = true;
        break;
      }
      const page = readPage.all(id, revision, config.hash, ordinal, pageSize);
      hasMore = page.length === pageSize;
      scanned += page.length;
      for (const row of page) {
        ordinal = row.ordinal;
        const bytes = row.embedding;
        if (bytes.byteLength !== vector.byteLength) continue;
        const values =
          bytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
            ? new Float32Array(bytes.buffer, bytes.byteOffset, vector.length)
            : new Float32Array(bytes.slice().buffer);
        const score = cosineSimilarity(vector, values, queryNorm);
        if (!Number.isFinite(score))
          return { error: { code: "SEMANTIC_INDEX_INVALID", message: "语义索引数据无效" } };
        if (!best || score > best.score) best = { score, ordinal, revision };
      }
      if (performance.now() - sliceStartedAt >= 8) {
        // Each page releases its SQLite statement before other requests can write.
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (input.signal?.aborted)
          return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
        yielded = true;
        sliceStartedAt = performance.now();
      }
    }
    if (best) scores.set(id, best);
    if (truncated) break;
  }
  if (yielded) {
    // A write may invalidate an already scored note while the scan is suspended.
    const current = new Map(
      readCandidates.all(...scopeParams).map(({ id, revision }) => [id, revision]),
    );
    for (const [id, match] of scores) if (current.get(id) !== match.revision) scores.delete(id);
  }

  const requestedLimit = Number.isSafeInteger(input.limit) ? input.limit : undefined;
  const limit = Math.max(
    1,
    Math.min(requestedLimit ?? SEMANTIC_SEARCH_LIMIT, SEMANTIC_SEARCH_LIMIT),
  );
  const ranked: { id: string; score: number; ordinal: number }[] = [];
  let matching = 0;
  for (const [id, match] of scores) {
    if (match.score >= config.minScore) matching++;
    const last = ranked.at(-1);
    if (
      ranked.length === SEMANTIC_SEARCH_LIMIT &&
      last &&
      (match.score < last.score || (match.score === last.score && id.localeCompare(last.id) >= 0))
    ) {
      continue;
    }
    ranked.push({ id, ...match });
    ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (ranked.length > SEMANTIC_SEARCH_LIMIT) ranked.pop();
  }
  const readStartedAt = performance.now();
  const read = database.query<NoteRow & { tags_json: string }, [string, string]>(
    `SELECT ${NOTE_LIST_SELECT} FROM ${NOTE_FROM} WHERE n.id = ? AND n.user_id = ? AND n.deleted_at IS NULL`,
  );
  const readMatch = database.query<{ text: string; last_ordinal: number }, [string, number]>(
    `SELECT text,
      (SELECT max(ordinal) FROM semantic_note_chunks WHERE note_id = c.note_id) AS last_ordinal
    FROM semantic_note_chunks c WHERE note_id = ? AND ordinal = ?`,
  );
  const notes = ranked
    .filter((match) => match.score >= config.minScore)
    .slice(0, limit)
    .flatMap((match) => {
      const row = read.get(match.id, userId);
      const chunk = readMatch.get(match.id, match.ordinal);
      if (!row || !chunk) return [];
      const chunkCharacters = textCharacters(chunk.text);
      const prefixLength = textCharacters(chunkPrefix(row.title, config)).length;
      return [
        {
          ...toNote(row, parseIndexedTags(row.tags_json)),
          semanticScore: match.score,
          semanticPosition: match.ordinal / (chunk.last_ordinal + 1),
          semanticSnippet: chunkCharacters.slice(prefixLength, prefixLength + 180).join(""),
        },
      ];
    });
  const activeConfig = queuedConfiguration(database) === config.hash;
  const jobCounts = activeConfig
    ? (database
        .query<{ pending: number; failed: number }, [string]>(
          `
        SELECT count(CASE WHEN j.failed_at IS NULL THEN 1 END) AS pending,
          count(CASE WHEN j.failed_at IS NOT NULL THEN 1 END) AS failed
        FROM semantic_index_jobs j JOIN notes n ON n.id = j.note_id
        WHERE n.user_id = ?
      `,
        )
        .get(userId) ?? { pending: 0, failed: 0 })
    : {
        pending:
          database
            .query<{ count: number }, [string, string]>(
              `
        SELECT count(*) AS count FROM notes n LEFT JOIN semantic_note_index i ON i.note_id = n.id
        WHERE n.user_id = ? AND n.deleted_at IS NULL
          AND (i.note_id IS NULL OR i.version != n.semantic_revision OR i.config_hash != ?)
      `,
            )
            .get(userId, config.hash)?.count ?? 0,
        failed: 0,
      };
  const { pending, failed } = jobCounts;
  console.info(
    `[semantic] 搜索：阈值 ${config.minScore}，扫描 ${scanned} 片段${truncated ? "（已截断）" : ""}，候选 ${scores.size} 篇，达标 ${matching} 篇，返回 ${notes.length} 篇，最高分 ${
      ranked.map((match) => match.score.toFixed(3)).join(", ") || "无"
    }，嵌入 ${Math.round(scanStartedAt - startedAt)}ms，扫描与排序 ${Math.round(readStartedAt - scanStartedAt)}ms，读取 ${Math.round(performance.now() - readStartedAt)}ms`,
  );
  const dimensionsChanged = activeConfig && indexedVectorSize(database) !== vector.byteLength;
  return {
    notes,
    total: matching,
    incomplete: pending > 0 || failed > 0 || dimensionsChanged || truncated,
    pending,
    failed,
    truncated,
  };
}
