import type { SqliteDatabase } from "./core";
import {
  LEGACY_STORAGE,
  SEMANTIC_INDEX_CONFIG_KEY,
  SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
  SEMANTIC_INDEX_VECTOR_SIZE_KEY,
  type SemanticConfig,
  type SemanticStorage,
  STRUCTURED_ACTIVE_KEY,
  STRUCTURED_STORAGE,
  useStructured,
} from "./semantic-config";
import { clearQueryCache, clearSemanticCaches, clearVectorRowsForNote } from "./semantic-cache";

export function clearStructuredSemanticIndex(database: SqliteDatabase) {
  database
    .transaction(() => {
      database.exec(
        "DELETE FROM semantic_structured_pending; DELETE FROM semantic_structured_index; DELETE FROM semantic_structured_jobs;",
      );
      database
        .query("DELETE FROM app_metadata WHERE key IN (?, ?, ?, ?)")
        .run(
          STRUCTURED_ACTIVE_KEY,
          STRUCTURED_STORAGE.configKey,
          STRUCTURED_STORAGE.vectorKey,
          STRUCTURED_STORAGE.vectorCandidateKey,
        );
    })
    .immediate();
  clearSemanticCaches();
}

export function clearLegacySemanticIndex(database: SqliteDatabase) {
  const cleared = database
    .transaction(() => {
      const hasRows = Boolean(
        database.query("SELECT 1 FROM semantic_note_chunks LIMIT 1").get() ||
        database.query("SELECT 1 FROM semantic_note_index LIMIT 1").get() ||
        database.query("SELECT 1 FROM semantic_pending_chunks LIMIT 1").get() ||
        database.query("SELECT 1 FROM semantic_index_jobs LIMIT 1").get() ||
        database
          .query("SELECT 1 FROM app_metadata WHERE key IN (?, ?, ?) LIMIT 1")
          .get(
            SEMANTIC_INDEX_CONFIG_KEY,
            SEMANTIC_INDEX_VECTOR_SIZE_KEY,
            SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
          ),
      );
      if (!hasRows) return false;
      database.exec(`
        DELETE FROM semantic_note_chunks;
        DELETE FROM semantic_note_index;
        DELETE FROM semantic_pending_chunks;
        DELETE FROM semantic_index_jobs;
      `);
      database
        .query("DELETE FROM app_metadata WHERE key IN (?, ?, ?)")
        .run(
          SEMANTIC_INDEX_CONFIG_KEY,
          SEMANTIC_INDEX_VECTOR_SIZE_KEY,
          SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
        );
      return true;
    })
    .immediate();
  if (cleared) {
    clearSemanticCaches();
    console.info("[semantic] 已删除旧索引，后续只维护结构化索引");
  }
}

export function activeStructuredHash(database: SqliteDatabase) {
  return database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(STRUCTURED_ACTIVE_KEY)?.value;
}

export function activateStructuredIndex(database: SqliteDatabase, config: SemanticConfig) {
  if (!useStructured(config) || activeStructuredHash(database) === config.hash) return false;
  return database
    .transaction(() => {
      if (
        queuedConfiguration(database, config.storage) !== config.hash ||
        database.query("SELECT 1 FROM semantic_structured_jobs LIMIT 1").get() ||
        !indexedVectorSize(database, config.storage)
      )
        return false;
      const progress = semanticIndexProgress(database, config.hash, config.storage);
      if (progress.ready !== progress.total || progress.failed) return false;
      database
        .query("INSERT OR REPLACE INTO app_metadata(key, value) VALUES (?, ?)")
        .run(STRUCTURED_ACTIVE_KEY, config.hash);
      return true;
    })
    .immediate();
}

export {
  noteVectorCacheKey,
  readNoteVectors,
  readCandidateVectorBatch,
} from "./semantic-vector-read";

export function semanticIndexProgress(
  database: SqliteDatabase,
  configHash: string,
  storage = LEGACY_STORAGE,
) {
  const row = database
    .query<{ total: number; ready: number }, [string]>(
      `
    SELECT count(*) AS total,
      count(CASE WHEN i.version = n.semantic_revision AND i.config_hash = ? THEN 1 END) AS ready
    FROM notes n LEFT JOIN ${storage.index} i ON i.note_id = n.id
    WHERE n.deleted_at IS NULL
  `,
    )
    .get(configHash)!;
  const failed =
    database
      .query<{ count: number }, []>(
        `SELECT count(*) AS count FROM ${storage.jobs} WHERE failed_at IS NOT NULL`,
      )
      .get()?.count ?? 0;
  return {
    total: row.total,
    ready: row.ready,
    pending: Math.max(0, row.total - row.ready - failed),
    failed,
  };
}

export function queuedConfiguration(database: SqliteDatabase, storage: SemanticStorage) {
  return database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(storage.configKey)?.value;
}

export function indexedVectorSize(database: SqliteDatabase, storage: SemanticStorage) {
  const row = database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(storage.vectorKey);
  if (!row) return undefined;
  const size = Number(row.value);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

function vectorSizeCandidate(database: SqliteDatabase, storage: SemanticStorage) {
  const value = database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(storage.vectorCandidateKey)?.value;
  if (!value) return undefined;
  const [sizeText, countText] = value.split(":");
  const size = Number(sizeText);
  const count = Number(countText);
  if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(count) || count <= 0)
    return undefined;
  return { size, count };
}

function clearVectorSizeCandidate(database: SqliteDatabase, storage: SemanticStorage) {
  database.query("DELETE FROM app_metadata WHERE key = ?").run(storage.vectorCandidateKey);
}

export function acceptVectorSize(
  database: SqliteDatabase,
  configHash: string,
  beforeRequest: number | undefined,
  size: number,
  storage: SemanticStorage,
  quantized = false,
) {
  if (!Number.isSafeInteger(size) || size <= 0) return false;
  const current = indexedVectorSize(database, storage);
  if (current === size) {
    clearVectorSizeCandidate(database, storage);
    return true;
  }
  // Another response may have changed dimensions while this request was in flight.
  if (current !== beforeRequest) return false;
  if (current !== undefined) {
    const candidate = vectorSizeCandidate(database, storage);
    const count = candidate?.size === size ? candidate.count + 1 : 1;
    if (count < 2) {
      database
        .query("INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)")
        .run(storage.vectorCandidateKey, `${size}:${count}`);
      return false;
    }
  }
  let removed: Array<{ note_id: string }> = [];
  database
    .transaction(() => {
      const invalidChunk = quantized
        ? "(embedding_q8 IS NULL OR length(embedding_q8) * 4 != ?) AND length(embedding) != ?"
        : "length(embedding) != ?";
      removed = database
        .query<{ note_id: string }, Array<string | number>>(
          `DELETE FROM ${storage.index}
           WHERE config_hash = ? AND note_id IN (
             SELECT note_id FROM ${storage.chunks} WHERE ${invalidChunk}
           )
           RETURNING note_id`,
        )
        .all(configHash, ...(quantized ? [size, size] : [size]));
      const requeue = database.query(`
        INSERT INTO ${storage.jobs} (note_id)
        SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL
        ON CONFLICT(note_id) DO UPDATE SET
          available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL
      `);
      for (const { note_id } of removed) requeue.run(note_id);
      database
        .query(`DELETE FROM ${storage.pending} WHERE config_hash = ? AND length(embedding) != ?`)
        .run(configHash, size);
      database
        .query("INSERT OR REPLACE INTO app_metadata (key, value) VALUES (?, ?)")
        .run(storage.vectorKey, String(size));
      database.query("DELETE FROM app_metadata WHERE key = ?").run(storage.vectorCandidateKey);
    })
    .immediate();
  for (const note of removed) clearVectorRowsForNote(note.note_id);
  // 新维度已生效：旧代际的查询缓存和合并请求作废，后续查询必须重新向供应商取向量。
  clearQueryCache();
  return true;
}

export function prepareSemanticJobs(
  database: SqliteDatabase,
  configHash: string,
  storage: SemanticStorage,
) {
  if (queuedConfiguration(database, storage) === configHash) return;
  database
    .transaction(() => {
      database.exec(`DELETE FROM ${storage.jobs}`);
      database
        .query("DELETE FROM app_metadata WHERE key IN (?, ?)")
        .run(storage.vectorKey, storage.vectorCandidateKey);
      // Content changes enqueue at zero so live edits precede historical backfill.
      database
        .query(
          `
      INSERT INTO ${storage.jobs} (note_id, available_at)
      SELECT n.id, 1 FROM notes n LEFT JOIN ${storage.index} i ON i.note_id = n.id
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
        .run(storage.configKey, configHash);
    })
    .immediate();
}

export function resetFailedSemanticJobs(database: SqliteDatabase, storage: SemanticStorage) {
  database
    .query(
      `UPDATE ${storage.jobs}
       SET available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL
       WHERE failed_at IS NOT NULL`,
    )
    .run();
}
