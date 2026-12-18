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
import {
  type CachedVectorRow,
  cachedVectorRows,
  clearQueryCache,
  clearSemanticCaches,
  clearVectorRowsForNote,
  storeVectorRows,
} from "./semantic-cache";
import { float32InvNorm, toFloat32 } from "./semantic-vector";

const SEMANTIC_VECTOR_BATCH_BYTES = 512 * 1024;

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

type VectorCandidate = { id: string; revision: number };

export function noteVectorCacheKey(
  config: SemanticConfig,
  noteId: string,
  revision: number,
  dimensions: number,
) {
  return `${config.hash}:${config.encoding}:${noteId}:${revision}:${dimensions}`;
}

function decodeLegacyVectorRows(
  rows: Array<{ ordinal: number; embedding: Uint8Array }>,
  dimensions: number,
) {
  const result: CachedVectorRow[] = [];
  for (const { ordinal, embedding } of rows) {
    if (embedding.byteLength !== dimensions * Float32Array.BYTES_PER_ELEMENT) continue;
    const values = toFloat32(embedding);
    result.push({ ordinal, values, invNorm: float32InvNorm(values) });
  }
  return result;
}

function decodeStructuredVectorRows(
  rows: Array<{
    ordinal: number;
    embedding: Uint8Array;
    embedding_q8: Uint8Array | null;
    embedding_inv_norm: number | null;
  }>,
  config: SemanticConfig,
  dimensions: number,
) {
  const result: CachedVectorRow[] = [];
  for (const row of rows) {
    if (
      config.encoding === "int8" &&
      row.embedding_q8 &&
      row.embedding_q8.byteLength === dimensions &&
      row.embedding_inv_norm !== null &&
      Number.isFinite(row.embedding_inv_norm)
    ) {
      result.push({
        ordinal: row.ordinal,
        values: new Int8Array(
          row.embedding_q8.buffer,
          row.embedding_q8.byteOffset,
          row.embedding_q8.byteLength,
        ),
        invNorm: row.embedding_inv_norm,
      });
      continue;
    }
    if (row.embedding.byteLength !== dimensions * Float32Array.BYTES_PER_ELEMENT) continue;
    const values = toFloat32(row.embedding);
    result.push({ ordinal: row.ordinal, values, invNorm: float32InvNorm(values) });
  }
  return result;
}

export function readNoteVectors(
  database: SqliteDatabase,
  config: SemanticConfig,
  noteId: string,
  revision: number,
  dimensions: number,
): CachedVectorRow[] {
  const key = noteVectorCacheKey(config, noteId, revision, dimensions);
  const cached = cachedVectorRows(key, config.vectorCacheBytes);
  if (cached) return cached;
  const { storage } = config;
  if (!useStructured(config)) {
    const rows = database
      .query<{ ordinal: number; embedding: Uint8Array }, [string, number, string]>(
        `SELECT c.ordinal, c.embedding FROM ${storage.chunks} c
         JOIN ${storage.index} i ON i.note_id = c.note_id
         WHERE c.note_id = ? AND i.version = ? AND i.config_hash = ?
         ORDER BY c.ordinal`,
      )
      .all(noteId, revision, config.hash);
    const result = decodeLegacyVectorRows(rows, dimensions);
    storeVectorRows(key, result, config.vectorCacheBytes);
    return result;
  }
  const rows = database
    .query<
      {
        ordinal: number;
        embedding: Uint8Array;
        embedding_q8: Uint8Array | null;
        embedding_inv_norm: number | null;
      },
      [string, number, string]
    >(
      `SELECT c.ordinal, c.embedding, c.embedding_q8, c.embedding_inv_norm
       FROM ${storage.chunks} c
       JOIN ${storage.index} i ON i.note_id = c.note_id
       WHERE c.note_id = ? AND i.version = ? AND i.config_hash = ?
       ORDER BY c.ordinal`,
    )
    .all(noteId, revision, config.hash);
  const result = decodeStructuredVectorRows(rows, config, dimensions);
  storeVectorRows(key, result, config.vectorCacheBytes);
  return result;
}

function candidateVectorSizes(
  database: SqliteDatabase,
  config: SemanticConfig,
  candidates: readonly VectorCandidate[],
  dimensions: number,
) {
  const sizes = new Map<string, { bytes: number; chunks: number }>();
  if (!candidates.length) return sizes;
  const placeholders = candidates.map(() => "?").join(", ");
  const ids = candidates.map((candidate) => candidate.id);
  const { storage } = config;
  const rows = useStructured(config)
    ? (database
        .query(
          `SELECT c.note_id, count(*) AS chunks, coalesce(sum(CASE
             WHEN ? = 'int8' AND c.embedding_q8 IS NOT NULL
               AND length(c.embedding_q8) = ? AND c.embedding_inv_norm IS NOT NULL
             THEN length(c.embedding_q8) ELSE length(c.embedding) END), 0) AS bytes
           FROM ${storage.chunks} c
           JOIN ${storage.index} i ON i.note_id = c.note_id
           WHERE c.note_id IN (${placeholders}) AND i.config_hash = ?
           GROUP BY c.note_id`,
        )
        .all(config.encoding, dimensions, ...ids, config.hash) as Array<{
        note_id: string;
        bytes: number;
        chunks: number;
      }>)
    : (database
        .query(
          `SELECT c.note_id, count(*) AS chunks, coalesce(sum(length(c.embedding)), 0) AS bytes
           FROM ${storage.chunks} c
           JOIN ${storage.index} i ON i.note_id = c.note_id
           WHERE c.note_id IN (${placeholders}) AND i.config_hash = ?
           GROUP BY c.note_id`,
        )
        .all(...ids, config.hash) as Array<{ note_id: string; bytes: number; chunks: number }>);
  for (const row of rows)
    sizes.set(row.note_id, { bytes: Number(row.bytes), chunks: Number(row.chunks) });
  return sizes;
}

export function readCandidateVectorBatch(
  database: SqliteDatabase,
  config: SemanticConfig,
  candidates: readonly VectorCandidate[],
  dimensions: number,
  remainingChunks: number,
  sizes: Map<string, { bytes: number; chunks: number }>,
) {
  const loaded = new Map<string, CachedVectorRow[]>();
  const completeNotes = new Set<string>();
  if (!candidates.length) return { candidates: [], loaded, completeNotes, partialNote: undefined };
  const unmeasured: VectorCandidate[] = [];
  for (const candidate of candidates) {
    const cached = cachedVectorRows(
      noteVectorCacheKey(config, candidate.id, candidate.revision, dimensions),
      config.vectorCacheBytes,
    );
    if (cached) loaded.set(candidate.id, cached);
    else if (!sizes.has(candidate.id)) unmeasured.push(candidate);
  }
  const measured = candidateVectorSizes(database, config, unmeasured, dimensions);
  for (const { id } of unmeasured) sizes.set(id, measured.get(id) ?? { bytes: 0, chunks: 0 });
  const selected: VectorCandidate[] = [];
  let plannedBytes = 0;
  let plannedChunks = 0;
  let consumed = 0;
  for (const candidate of candidates) {
    if (loaded.has(candidate.id)) {
      consumed += 1;
      continue;
    }
    const size = sizes.get(candidate.id) ?? { bytes: 0, chunks: 0 };
    // Oversized notes still run alone. The query limit may return only the
    // chunks allowed by the remaining scan budget, so partial notes stay uncached.
    if (
      selected.length &&
      (plannedBytes + size.bytes > SEMANTIC_VECTOR_BATCH_BYTES ||
        plannedChunks + size.chunks > remainingChunks)
    )
      break;
    selected.push(candidate);
    plannedBytes += size.bytes;
    plannedChunks += size.chunks;
    consumed += 1;
  }
  if (!selected.length)
    return {
      candidates: candidates.slice(0, consumed),
      loaded,
      completeNotes,
      partialNote: undefined,
    };
  const partialNote = plannedChunks > remainingChunks ? selected[0]?.id : undefined;

  for (const candidate of selected) loaded.set(candidate.id, []);
  const selectedIds = selected.map((candidate) => candidate.id);
  const placeholders = selectedIds.map(() => "?").join(", ");
  const revisionByNote = new Map(selected.map((candidate) => [candidate.id, candidate.revision]));
  const { storage } = config;
  if (useStructured(config)) {
    const rows = database
      .query(
        `SELECT c.note_id, i.version AS revision, c.ordinal, c.embedding,
           c.embedding_q8, c.embedding_inv_norm
         FROM ${storage.chunks} c
         JOIN ${storage.index} i ON i.note_id = c.note_id
         WHERE c.note_id IN (${placeholders}) AND i.config_hash = ?
         ORDER BY c.note_id, c.ordinal
         LIMIT ?`,
      )
      .all(...selectedIds, config.hash, Math.max(1, remainingChunks)) as Array<{
      note_id: string;
      revision: number;
      ordinal: number;
      embedding: Uint8Array;
      embedding_q8: Uint8Array | null;
      embedding_inv_norm: number | null;
    }>;
    const grouped = new Map<
      string,
      Array<{
        ordinal: number;
        embedding: Uint8Array;
        embedding_q8: Uint8Array | null;
        embedding_inv_norm: number | null;
      }>
    >();
    for (const row of rows) {
      if (row.revision !== revisionByNote.get(row.note_id)) continue;
      const group = grouped.get(row.note_id);
      if (group) group.push(row);
      else grouped.set(row.note_id, [row]);
    }
    for (const [noteId, noteRows] of grouped) {
      loaded.set(noteId, decodeStructuredVectorRows(noteRows, config, dimensions));
      if (noteRows.length === sizes.get(noteId)?.chunks) completeNotes.add(noteId);
    }
    return { candidates: candidates.slice(0, consumed), loaded, completeNotes, partialNote };
  }

  const rows = database
    .query(
      `SELECT c.note_id, i.version AS revision, c.ordinal, c.embedding
       FROM ${storage.chunks} c
       JOIN ${storage.index} i ON i.note_id = c.note_id
       WHERE c.note_id IN (${placeholders}) AND i.config_hash = ?
       ORDER BY c.note_id, c.ordinal
       LIMIT ?`,
    )
    .all(...selectedIds, config.hash, Math.max(1, remainingChunks)) as Array<{
    note_id: string;
    revision: number;
    ordinal: number;
    embedding: Uint8Array;
  }>;
  const grouped = new Map<string, Array<{ ordinal: number; embedding: Uint8Array }>>();
  for (const row of rows) {
    if (row.revision !== revisionByNote.get(row.note_id)) continue;
    const group = grouped.get(row.note_id);
    if (group) group.push(row);
    else grouped.set(row.note_id, [row]);
  }
  for (const [noteId, noteRows] of grouped) {
    loaded.set(noteId, decodeLegacyVectorRows(noteRows, dimensions));
    if (noteRows.length === sizes.get(noteId)?.chunks) completeNotes.add(noteId);
  }
  return { candidates: candidates.slice(0, consumed), loaded, completeNotes, partialNote };
}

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
