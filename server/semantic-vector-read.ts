import type { SqliteDatabase } from "./core";
import { useStructured, type SemanticConfig } from "./semantic-config";
import { type CachedVectorRow, cachedVectorRows, storeVectorRows } from "./semantic-cache";
import { float32InvNorm, toFloat32 } from "./semantic-vector";

// Batch reads are planned against this byte budget so a search over a very
// large index cannot materialise every candidate vector at once.
const SEMANTIC_VECTOR_BATCH_BYTES = 512 * 1024;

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
