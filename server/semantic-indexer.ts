import { embed, EmbeddingHttpError } from "./semantic-embedding";
import type { SqliteDatabase } from "./core";
import {
  semanticConfig,
  type SemanticConfig,
  type SemanticEnvironment,
  structuredSemanticConfig,
  useStructured,
} from "./semantic-config";
import {
  acceptVectorSize,
  activateStructuredIndex,
  activeStructuredHash,
  clearLegacySemanticIndex,
  indexedVectorSize,
  prepareSemanticJobs,
  resetFailedSemanticJobs,
  semanticIndexProgress,
} from "./semantic-index-store";
import {
  projectSemanticSource,
  semanticChunks,
  structuredSemanticChunks,
  wikiLinkTextForUser,
} from "./semantic-chunks";
import { quantizeVector, toFloat32 } from "./semantic-vector";
import { passageTerms, structuredPassageBody } from "./semantic-hybrid";
import { clearVectorRowsForNote } from "./semantic-cache";

const MAX_SEMANTIC_INDEX_ATTEMPTS = 8;

type StoredVector =
  { kind: "f32"; data: Uint8Array } | { kind: "int8"; data: Uint8Array; invNorm: number };

type SavedVectorRow = {
  text: string;
  embedding: Uint8Array;
  embedding_q8: Uint8Array | null;
  embedding_inv_norm: number | null;
};

function storedVectorSize(vector: StoredVector) {
  return vector.kind === "int8" ? vector.data.byteLength * 4 : vector.data.byteLength;
}

type Pending = {
  id: string;
  user_id: string;
  revision: number;
  title: string;
  content_markdown: string;
};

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

export async function indexOneSemanticNote(
  database: SqliteDatabase,
  config: SemanticConfig,
  inFlight: Set<string> = new Set(),
  embedParts: EmbedParts = (input) => embed(config, input),
): Promise<boolean> {
  const { storage } = config;
  prepareSemanticJobs(database, config.hash, storage);
  const candidates = database
    .query<{ note_id: string }, [number, number]>(
      `
    SELECT j.note_id FROM ${storage.jobs} j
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
    const structured = useStructured(config);
    const source = projectSemanticSource(
      note.content_markdown,
      wikiLinkTextForUser(database, note.user_id),
      structured,
    );
    const chunks = structured
      ? [...structuredSemanticChunks(note.title, source, config)]
      : Array.from(semanticChunks(note.title, source.text, config), (chunk) => ({
          ...chunk,
          heading: [],
        }));
    const parts = chunks.map(({ text }) => text);
    database
      .query(`DELETE FROM ${storage.pending} WHERE note_id = ? AND config_hash != ?`)
      .run(note.id, config.hash);
    const currentParts = new Set(parts);
    const pendingParts = database
      .query<{ text: string }, [string]>(`SELECT text FROM ${storage.pending} WHERE note_id = ?`)
      .all(note.id);
    const removePending = database.query(
      `DELETE FROM ${storage.pending} WHERE note_id = ? AND text = ?`,
    );
    for (const pendingPart of pendingParts) {
      if (!currentParts.has(pendingPart.text)) removePending.run(note.id, pendingPart.text);
    }
    const saved: SavedVectorRow[] = structured
      ? database
          .query<SavedVectorRow, [string, string]>(
            `SELECT c.text, c.embedding, c.embedding_q8, c.embedding_inv_norm
             FROM ${storage.chunks} c
             JOIN ${storage.index} i ON i.note_id = c.note_id
             WHERE c.note_id = ? AND i.config_hash = ?
             UNION ALL
             SELECT text, embedding, NULL, NULL FROM ${storage.pending}
             WHERE note_id = ?1 AND config_hash = ?2`,
          )
          .all(note.id, config.hash)
      : database
          .query<SavedVectorRow, [string, string]>(
            `SELECT c.text, c.embedding, NULL AS embedding_q8, NULL AS embedding_inv_norm
             FROM ${storage.chunks} c
             JOIN ${storage.index} i ON i.note_id = c.note_id
             WHERE c.note_id = ? AND i.config_hash = ?
             UNION ALL
             SELECT text, embedding, NULL, NULL FROM ${storage.pending}
             WHERE note_id = ?1 AND config_hash = ?2`,
          )
          .all(note.id, config.hash);
    const cachedSize =
      indexedVectorSize(database, storage) ??
      saved
        .map((row) =>
          row.embedding_q8 ? row.embedding_q8.byteLength * 4 : row.embedding.byteLength,
        )
        .find((value) => value > 0);
    const cache = new Map<string, StoredVector>();
    if (cachedSize !== undefined) {
      for (const row of saved) {
        if (
          structured &&
          config.encoding === "int8" &&
          row.embedding_q8 &&
          row.embedding_inv_norm !== null &&
          row.embedding_q8.byteLength * 4 === cachedSize
        ) {
          cache.set(row.text, {
            kind: "int8",
            data: row.embedding_q8,
            invNorm: row.embedding_inv_norm,
          });
        } else if (row.embedding.byteLength === cachedSize) {
          cache.set(row.text, { kind: "f32", data: row.embedding });
        }
      }
    }
    const missing = [...new Set(parts.filter((part) => !cache.has(part)))];
    const saveParts = database.transaction((batch: string[], vectors: Float32Array[]) => {
      const save = database.query(`
        INSERT OR REPLACE INTO ${storage.pending} (note_id, config_hash, text, embedding)
        SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM notes WHERE id = ? AND deleted_at IS NULL)
      `);
      for (const [index, part] of batch.entries()) {
        const bytes = new Uint8Array(vectors[index].buffer);
        save.run(note.id, config.hash, part, bytes, note.id);
        cache.set(part, { kind: "f32", data: bytes });
      }
    });
    let next = 0;
    let retry = false;
    const work = async () => {
      while (!retry && next < missing.length) {
        const batch = missing.slice(next, next + config.batchSize);
        next += config.batchSize;
        const beforeRequest = indexedVectorSize(database, storage);
        const vectors = await embedParts(batch.length === 1 ? batch[0] : batch);
        const size = vectors[0].byteLength;
        if (vectors.some((vector) => vector.byteLength !== size)) throw new Error("向量维度不一致");
        if (
          !acceptVectorSize(
            database,
            config.hash,
            beforeRequest,
            size,
            storage,
            structured && config.encoding === "int8",
          )
        ) {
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
    const size = indexedVectorSize(database, storage) ?? cachedSize;
    if (retry) return true;
    const vectors: StoredVector[] = [];
    for (const part of parts) {
      const vector = cache.get(part);
      if (!vector || storedVectorSize(vector) !== size) return true;
      vectors.push(vector);
    }
    const prepared = vectors.map((vector) => {
      if (!structured || config.encoding === "f32")
        return vector.kind === "f32" ? { embedding: vector.data, q8: null, invNorm: null } : null;
      const quantized = vector.kind === "int8" ? vector : quantizeVector(toFloat32(vector.data));
      return {
        embedding: new Uint8Array(0),
        q8: quantized.data,
        invNorm: quantized.invNorm,
      };
    });
    if (prepared.some((vector) => !vector)) return true;
    const lexicalTerms = structured
      ? chunks.map(({ text, start, end }) =>
          passageTerms(structuredPassageBody(text, start, end)).join(" "),
        )
      : [];
    database
      .transaction(() => {
        const current = database
          .query<{ revision: number; deleted_at: number | null }, [string]>(
            "SELECT semantic_revision AS revision, deleted_at FROM notes WHERE id = ?",
          )
          .get(note.id);
        if (!current || current.revision !== note.revision || current.deleted_at !== null) return;
        database.query(`DELETE FROM ${storage.index} WHERE note_id = ?`).run(note.id);
        database
          .query(`INSERT INTO ${storage.index} (note_id, version, config_hash) VALUES (?, ?, ?)`)
          .run(note.id, note.revision, config.hash);
        if (structured) {
          const insert = database.query(`INSERT INTO semantic_structured_chunks
            (note_id, ordinal, text, embedding, embedding_q8, embedding_inv_norm,
              start_offset, end_offset, heading)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          const insertFts = database.query(
            "INSERT INTO semantic_structured_fts(rowid, terms) VALUES (?, ?)",
          );
          chunks.forEach((chunk, index) => {
            const vector = prepared[index]!;
            const inserted = insert.run(
              note.id,
              index,
              chunk.text,
              vector.embedding,
              vector.q8,
              vector.invNorm,
              chunk.start,
              chunk.end,
              JSON.stringify(chunk.heading),
            );
            insertFts.run(inserted.lastInsertRowid, lexicalTerms[index]!);
          });
        } else {
          const insert = database.query(
            `INSERT INTO ${storage.chunks} (note_id, ordinal, text, embedding) VALUES (?, ?, ?, ?)`,
          );
          parts.forEach((part, index) =>
            insert.run(note.id, index, part, prepared[index]!.embedding),
          );
        }
        database.query(`DELETE FROM ${storage.pending} WHERE note_id = ?`).run(note.id);
        database.query(`DELETE FROM ${storage.jobs} WHERE note_id = ?`).run(note.id);
      })
      .immediate();
    clearVectorRowsForNote(note.id);
    return true;
  } catch (error) {
    throw new SemanticIndexError(note.id, note.revision, error);
  } finally {
    inFlight.delete(note.id);
  }
}

export function startSemanticIndexer(database: SqliteDatabase, env: SemanticEnvironment) {
  let config: SemanticConfig | null;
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
  const legacy = config;
  const structured = structuredSemanticConfig(legacy);
  const mode = env.XIANGYING_SEMANTIC_MODE?.trim();
  const shutdown = new AbortController();
  const { signal } = shutdown;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const running = new Set<Promise<void>>();
  let available = legacy.concurrency;
  const waiting: Array<() => void> = [];
  let providerRetry: EmbeddingHttpError | undefined;
  const embedParts: EmbedParts = async (parts) => {
    if (available === 0) await new Promise<void>((resolve) => waiting.push(resolve));
    else available--;
    try {
      signal.throwIfAborted();
      if (providerRetry && providerRetry.retryAt > Date.now()) throw providerRetry;
      return await embed(legacy, parts, signal);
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

  const start = (activeConfig: SemanticConfig, activate: boolean, workers: number) => {
    const { storage } = activeConfig;
    const label = useStructured(activeConfig) ? "结构化索引" : "旧索引";
    const inFlight = new Set<string>();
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
              const progress = semanticIndexProgress(database, activeConfig.hash, storage);
              console.info(
                `[semantic] ${label}进度：${progress.ready}/${progress.total} 篇完成，${progress.pending} 篇待处理，${progress.failed} 篇失败`,
              );
            }
            reportedIdle = false;
          } else if (!reportedIdle && inFlight.size === 0) {
            const progress = semanticIndexProgress(database, activeConfig.hash, storage);
            console.info(
              progress.pending === 0 && progress.failed === 0
                ? `[semantic] ${label}已就绪：${progress.ready}/${progress.total} 篇`
                : progress.failed > 0
                  ? `[semantic] ${label}已就绪：${progress.ready}/${progress.total} 篇，${progress.failed} 篇失败`
                  : `[semantic] ${label}等待重试：${progress.ready}/${progress.total} 篇完成，${progress.pending} 篇待处理`,
            );
            reportedIdle = true;
          }
          if (activate && inFlight.size === 0 && activateStructuredIndex(database, activeConfig)) {
            console.info("[semantic] 结构化索引已启用");
            if (mode === "hybrid") clearLegacySemanticIndex(database);
          }
          schedule(hasWork ? 0 : 5000);
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof SemanticIndexError) {
            const job = database
              .query<{ attempts: number }, [string, number]>(
                `SELECT j.attempts FROM ${storage.jobs} j JOIN notes n ON n.id = j.note_id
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
              UPDATE ${storage.jobs}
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
                `[semantic] ${label}笔记处理失败（${error.noteId}，第 ${attempts} 次）：${error.message}，${failed ? "已停止重试" : "将稍后重试"}`,
              );
            }
          } else {
            console.error(`[semantic] ${label}处理失败，将稍后重试`, error);
          }
          const nextDelay = Math.min(delay * 2, 60_000);
          schedule(Math.max(nextDelay, (providerRetry?.retryAt ?? 0) - Date.now()), nextDelay);
        }
      })();
      running.add(task);
      void task.finally(() => running.delete(task));
    };
    prepareSemanticJobs(database, activeConfig.hash, storage);
    resetFailedSemanticJobs(database, storage);
    const initial = semanticIndexProgress(database, activeConfig.hash, storage);
    console.info(
      `[semantic] ${label}已启动：${initial.ready}/${initial.total} 篇完成，${initial.pending} 篇待处理，${initial.failed} 篇失败`,
    );
    for (let i = 0; i < workers; i++) run();
  };
  if (mode === "prepare") {
    start(legacy, false, legacy.concurrency);
    start(structured, true, 1);
  } else if (mode === "hybrid") {
    start(structured, true, 1);
    if (activeStructuredHash(database) === structured.hash) clearLegacySemanticIndex(database);
  } else {
    start(legacy, false, legacy.concurrency);
  }
  return async () => {
    shutdown.abort();
    for (const timer of timers) clearTimeout(timer);
    await Promise.all(running);
  };
}
