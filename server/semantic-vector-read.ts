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

type VectorRow = {
  ordinal: number;
  embedding: Uint8Array;
  embedding_q8?: Uint8Array | null;
  embedding_inv_norm?: number | null;
};

function vectorColumns(config: SemanticConfig) {
  return useStructured(config) && config.encoding === "int8"
    ? "c.embedding, c.embedding_q8, c.embedding_inv_norm"
    : "c.embedding";
}

function decodeVector(row: VectorRow, dimensions: number): CachedVectorRow | undefined {
  const { ordinal, embedding, embedding_q8: q8, embedding_inv_norm: invNorm } = row;
  if (q8?.byteLength === dimensions && invNorm != null && Number.isFinite(invNorm))
    return { ordinal, values: new Int8Array(q8.buffer, q8.byteOffset, q8.byteLength), invNorm };
  if (embedding.byteLength !== dimensions * Float32Array.BYTES_PER_ELEMENT) return;
  const values = toFloat32(embedding);
  return { ordinal, values, invNorm: float32InvNorm(values) };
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
  const rows = database
    .query<VectorRow, (string | number)[]>(
      `SELECT c.ordinal, ${vectorColumns(config)}
       FROM ${storage.chunks} c
       JOIN ${storage.index} i ON i.note_id = c.note_id
       WHERE c.note_id = ? AND i.version = ? AND i.config_hash = ?
       ORDER BY c.ordinal`,
    )
    .all(noteId, revision, config.hash);
  const result: CachedVectorRow[] = [];
  for (const row of rows) {
    const vector = decodeVector(row, dimensions);
    if (vector) result.push(vector);
  }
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
  const quantized = useStructured(config) && config.encoding === "int8";
  const bytes = quantized
    ? `CASE WHEN length(c.embedding_q8) = ? AND c.embedding_inv_norm IS NOT NULL THEN length(c.embedding_q8) ELSE length(c.embedding) END`
    : "length(c.embedding)";
  const rows = database
    .query<{ note_id: string; bytes: number; chunks: number }, (string | number)[]>(
      `SELECT c.note_id, count(*) AS chunks, sum(${bytes}) AS bytes
           FROM ${storage.chunks} c
           JOIN ${storage.index} i ON i.note_id = c.note_id
           WHERE c.note_id IN (${placeholders}) AND i.config_hash = ?
           GROUP BY c.note_id`,
    )
    .all(...(quantized ? [dimensions] : []), ...ids, config.hash);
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
  const rows = database
    .query<VectorRow & { note_id: string; revision: number }, (string | number)[]>(
      `SELECT c.note_id, i.version AS revision, c.ordinal, ${vectorColumns(config)}
       FROM ${storage.chunks} c
       JOIN ${storage.index} i ON i.note_id = c.note_id
       WHERE c.note_id IN (${placeholders}) AND i.config_hash = ?
       ORDER BY c.note_id, c.ordinal
       LIMIT ?`,
    )
    .all(...selectedIds, config.hash, Math.max(1, remainingChunks));
  for (const row of rows) {
    if (row.revision !== revisionByNote.get(row.note_id)) continue;
    const vector = decodeVector(row, dimensions);
    if (vector) loaded.get(row.note_id)!.push(vector);
  }
  for (const id of selectedIds) {
    const count = loaded.get(id)!.length;
    if (count && count === sizes.get(id)?.chunks) completeNotes.add(id);
  }
  return { candidates: candidates.slice(0, consumed), loaded, completeNotes, partialNote };
}
