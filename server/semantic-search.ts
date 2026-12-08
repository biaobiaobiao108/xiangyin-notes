import { z } from "zod";
import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  parseIndexedTags,
  toNote,
  type NoteRow,
  type SqliteDatabase,
} from "./core";
import {
  projectSemanticSource,
  semanticChunks,
  structuredSemanticChunks,
  textCharacters,
  type WikiLinkText,
} from "./semantic-chunks";
import {
  isAnswerQuery,
  isDefinitionQuery,
  isExplicitWindowQuery,
  isOperationQuery,
  procedureEvidenceAnswers,
  queryWindowActionMatchers,
  queryTerms,
  SEMANTIC_EVIDENCE_CANDIDATES,
  SEMANTIC_EVIDENCE_SCORE_GAP,
  semanticEvidenceTypeFor,
  selectSemanticEvidence,
  selectHeadingEvidence,
} from "./semantic-evidence";
import { selectContrastEvidence, selectRareTermEvidence } from "./semantic-evidence-policy";
import { evidenceMatchesTargets, subjectTargets, subjectTokens } from "./semantic-subjects";
import {
  cachedRerankPassages,
  fusePassages,
  passageTerms,
  removeQueryEcho,
  SEMANTIC_PASSAGE_POOL,
  structuredPassageBody,
} from "./semantic-hybrid";
import {
  cachedQueryVector,
  cachedVectorRows,
  clearSemanticCaches,
  clearVectorRowsForNote,
  semanticVectorRevision,
  storeVectorRows,
  waitForShared,
  type CachedVectorRow,
} from "./semantic-cache";
import { dotFloat32, dotInt8, quantizeVector, toFloat32 } from "./semantic-vector";
import type { NoteSummary } from "../shared/types";
import { normalizeNoteId } from "../shared/note-id";
import { normalizeSearchTitle } from "./search-text";

export const SEMANTIC_SEARCH_LIMIT = 10;
export const SEMANTIC_INDEX_CONFIG_KEY = "semantic-index-config";
export const SEMANTIC_INDEX_VECTOR_SIZE_KEY = "semantic-index-vector-size";
export const SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY = "semantic-index-vector-size-candidate";
const SEMANTIC_INDEX_FORMAT_VERSION = "text-v2-grapheme-v1";
const MAX_SEMANTIC_INDEX_ATTEMPTS = 8;
const DEFAULT_MAX_SCAN_CHUNKS = 250_000;
const SEMANTIC_VECTOR_BATCH_NOTES = 64;
const SEMANTIC_VECTOR_BATCH_BYTES = 512 * 1024;
const STRUCTURED_SCAN_CACHE_LIMIT = 8;
const STRUCTURED_SCAN_CACHE_MAX_NOTES = 4_096;
export const STRUCTURED_ACTIVE_KEY = "semantic-structured-active";

const LEGACY_STORAGE = {
  index: "semantic_note_index",
  chunks: "semantic_note_chunks",
  pending: "semantic_pending_chunks",
  jobs: "semantic_index_jobs",
  configKey: SEMANTIC_INDEX_CONFIG_KEY,
  vectorKey: SEMANTIC_INDEX_VECTOR_SIZE_KEY,
  vectorCandidateKey: SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
};
const STRUCTURED_STORAGE = {
  index: "semantic_structured_index",
  chunks: "semantic_structured_chunks",
  pending: "semantic_structured_pending",
  jobs: "semantic_structured_jobs",
  configKey: "semantic-structured-config",
  vectorKey: "semantic-structured-vector-size",
  vectorCandidateKey: "semantic-structured-vector-size-candidate",
};
type Storage = typeof LEGACY_STORAGE;

type Environment = Record<string, string | undefined>;
export type StructuredSearchTrace = {
  vector: string[];
  lexical: string[];
  rerank: string[];
  topicLocation?: string;
};
type SearchInput = {
  query: string;
  view?: string;
  notebookId?: string;
  limit?: number;
  signal?: AbortSignal;
  observe?: (trace: StructuredSearchTrace) => void;
};
type ScoredChunk = { score: number; ordinal: number };
type ScoredNote = ScoredChunk & { revision: number; shortlist: ScoredChunk[] };

type ScanCache = {
  revision: number;
  dataVersion: number;
  entries: Map<string, Map<string, ScoredNote>>;
};
const structuredScanCaches = new WeakMap<SqliteDatabase, ScanCache>();

function structuredScanCache(database: SqliteDatabase) {
  const revision = semanticVectorRevision();
  const dataVersion = database.query<{ data_version: number }, []>("PRAGMA data_version").get()!
    .data_version;
  const previous = structuredScanCaches.get(database);
  if (previous?.revision === revision && previous.dataVersion === dataVersion)
    return previous.entries;
  const entries = new Map<string, Map<string, ScoredNote>>();
  structuredScanCaches.set(database, { revision, dataVersion, entries });
  return entries;
}

function rankScoredNotes(
  [leftId, left]: [string, ScoredNote],
  [rightId, right]: [string, ScoredNote],
) {
  return right.score - left.score || leftId.localeCompare(rightId);
}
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
  mergeShortChunks: boolean;
  encoding: "f32" | "int8";
  queryCacheSize: number;
  queryTimeoutMs: number;
  vectorCacheBytes: number;
  storage: Storage;
};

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
  const mergeShortChunks = env.XIANGYING_EMBEDDING_MERGE_SHORT_CHUNKS?.trim() || "0";
  if (mergeShortChunks !== "0" && mergeShortChunks !== "1")
    throw new Error("结构化短片段合并必须为 0 或 1");
  const encoding = env.XIANGYING_EMBEDDING_ENCODING?.trim() || "f32";
  if (encoding !== "f32" && encoding !== "int8") throw new Error("语义向量编码必须为 f32 或 int8");
  const queryCacheSize = Number(env.XIANGYING_EMBEDDING_QUERY_CACHE ?? "256");
  if (!Number.isInteger(queryCacheSize) || queryCacheSize < 0 || queryCacheSize > 4096)
    throw new Error("查询向量缓存条目必须为 0 到 4096 的整数");
  const queryTimeoutMs = Number(env.XIANGYING_EMBEDDING_QUERY_TIMEOUT_MS ?? "8000");
  if (!Number.isInteger(queryTimeoutMs) || queryTimeoutMs < 100 || queryTimeoutMs > 30_000)
    throw new Error("查询嵌入超时必须为 100 到 30000 毫秒");
  const vectorCacheMb = Number(env.XIANGYING_SEMANTIC_VECTOR_CACHE_MB ?? "64");
  if (!Number.isInteger(vectorCacheMb) || vectorCacheMb < 0 || vectorCacheMb > 1024)
    throw new Error("语义向量缓存必须为 0 到 1024 MB");
  const rawMinScore = env.XIANGYING_EMBEDDING_MIN_SCORE?.trim();
  const minScore = rawMinScore ? Number(rawMinScore) : 0.5;
  if (!Number.isFinite(minScore) || minScore < -1 || minScore > 1)
    throw new Error("语义搜索最低相似度必须为 -1 到 1 的数字");
  // 保留原查询前缀的位置，使未配置查询前缀的已有索引继续有效。
  const identity = [url, model, chunkSize, documentPrefix, "", 1, SEMANTIC_INDEX_FORMAT_VERSION];
  if (dimensions !== undefined) identity.push(dimensions);
  if (chunkStrategy === "paragraph") identity.push("paragraph-v1");
  if (mergeShortChunks === "1") identity.push("merge-short-v1");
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
    mergeShortChunks: mergeShortChunks === "1",
    encoding,
    queryCacheSize,
    queryTimeoutMs,
    vectorCacheBytes: vectorCacheMb * 1024 * 1024,
    storage: LEGACY_STORAGE,
  };
}

export function structuredSemanticConfig(config: Config): Config {
  return {
    ...config,
    hash: new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify([
          config.url,
          config.model,
          config.chunkSize,
          config.documentPrefix,
          config.dimensions,
          "structure-v1",
          ...(config.mergeShortChunks ? ["merge-short-v1"] : []),
        ]),
      )
      .digest("hex"),
    storage: STRUCTURED_STORAGE,
  };
}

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

function clearLegacySemanticIndex(database: SqliteDatabase) {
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

function useStructured(config: Config) {
  return config.storage === STRUCTURED_STORAGE;
}

function activeStructuredHash(database: SqliteDatabase) {
  return database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(STRUCTURED_ACTIVE_KEY)?.value;
}

export function activateStructuredIndex(database: SqliteDatabase, config: Config) {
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

async function embed(
  config: Config,
  input: string | string[],
  signal?: AbortSignal,
  timeoutMs = 30_000,
) {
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
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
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

function vectorScore(query: Float32Array, row: CachedVectorRow, queryInvNorm: number) {
  const score =
    (row.values instanceof Int8Array ? dotInt8(query, row.values) : dotFloat32(query, row.values)) *
    queryInvNorm *
    (row.invNorm ?? 1);
  return Math.abs(score) >= 1 - 4 * Number.EPSILON ? Math.sign(score) : score;
}

function float32InvNorm(values: Float32Array) {
  let norm = 0;
  for (const value of values) norm += value * value;
  return 1 / Math.sqrt(norm);
}

type VectorCandidate = { id: string; revision: number };

function noteVectorCacheKey(config: Config, noteId: string, revision: number, dimensions: number) {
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
  config: Config,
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

function readNoteVectors(
  database: SqliteDatabase,
  config: Config,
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
  config: Config,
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

function readCandidateVectorBatch(
  database: SqliteDatabase,
  config: Config,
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

type Pending = {
  id: string;
  user_id: string;
  revision: number;
  title: string;
  content_markdown: string;
};

function queuedConfiguration(database: SqliteDatabase, storage: Storage) {
  return database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(storage.configKey)?.value;
}

function indexedVectorSize(database: SqliteDatabase, storage: Storage) {
  const row = database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key = ?")
    .get(storage.vectorKey);
  if (!row) return undefined;
  const size = Number(row.value);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

function vectorSizeCandidate(database: SqliteDatabase, storage: Storage) {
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

function clearVectorSizeCandidate(database: SqliteDatabase, storage: Storage) {
  database.query("DELETE FROM app_metadata WHERE key = ?").run(storage.vectorCandidateKey);
}

function acceptVectorSize(
  database: SqliteDatabase,
  configHash: string,
  beforeRequest: number | undefined,
  size: number,
  storage: Storage,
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
  return true;
}

function prepareSemanticJobs(database: SqliteDatabase, configHash: string, storage: Storage) {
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

function resetFailedSemanticJobs(database: SqliteDatabase, storage: Storage) {
  database
    .query(
      `UPDATE ${storage.jobs}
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
              start_offset, end_offset, heading, terms)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          chunks.forEach((chunk, index) => {
            const vector = prepared[index]!;
            insert.run(
              note.id,
              index,
              chunk.text,
              vector.embedding,
              vector.q8,
              vector.invNorm,
              chunk.start,
              chunk.end,
              JSON.stringify(chunk.heading),
              lexicalTerms[index]!,
            );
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

  const start = (activeConfig: Config, activate: boolean, workers: number) => {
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

export async function semanticSearch(
  database: SqliteDatabase,
  env: Environment,
  userId: string,
  input: SearchInput,
) {
  const startedAt = performance.now();
  let config: Config | null;
  try {
    config = semanticConfig(env);
  } catch {
    return { error: { code: "SEMANTIC_NOT_CONFIGURED", message: "语义搜索配置无效" } };
  }
  if (!config) return { error: { code: "SEMANTIC_NOT_CONFIGURED", message: "语义搜索未配置" } };
  if (env.XIANGYING_SEMANTIC_MODE?.trim() === "hybrid") {
    const structured = structuredSemanticConfig(config);
    if (activeStructuredHash(database) === structured.hash) config = structured;
  }
  if (useStructured(config) && config.encoding === "f32") {
    const quantizedOnly = database
      .query<{ present: number }, []>(
        "SELECT EXISTS(SELECT 1 FROM semantic_structured_chunks WHERE length(embedding) = 0 AND embedding_q8 IS NOT NULL) AS present",
      )
      .get()?.present;
    if (quantizedOnly)
      return {
        error: {
          code: "SEMANTIC_INDEX_INVALID",
          message: "语义索引仅含 Int8 向量，请使用 int8 编码或重建索引",
        },
      };
  }
  const { storage } = config;
  const query = input.query.trim();
  if (!query || query.length > 80)
    return { error: { code: "INVALID_ARGUMENT", message: "查询不能为空且不能超过 80 个字符" } };
  if (input.view && !["all", "inbox", "favorites"].includes(input.view))
    return { error: { code: "INVALID_VIEW", message: "语义搜索不支持此视图" } };
  if (input.signal?.aborted)
    return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
  const beforeRequest =
    queuedConfiguration(database, storage) === config.hash
      ? indexedVectorSize(database, storage)
      : undefined;
  const requestedLimit = Number.isSafeInteger(input.limit) ? input.limit : undefined;
  const limit = Math.max(
    1,
    Math.min(requestedLimit ?? SEMANTIC_SEARCH_LIMIT, SEMANTIC_SEARCH_LIMIT),
  );
  const structured = useStructured(config);
  if (structured && !isAnswerQuery(query) && !isOperationQuery(query) && !FIELD_QUERY.test(query)) {
    const { visible, scopeParams } = structuredSearchScope(userId, input);
    const exact = database
      .query<NoteRow & { tags_json: string }, string[]>(
        `
        SELECT ${NOTE_LIST_SELECT}
        FROM ${NOTE_FROM} WHERE ${visible} AND n.title_normalized = ? LIMIT 2
      `,
      )
      .all(...scopeParams, normalizeSearchTitle(query));
    if (exact.length === 1) {
      const row = exact[0]!;
      return {
        notes: [toNote(row, parseIndexedTags(row.tags_json))],
        total: 1,
        reranked: false,
        rerankStatus: "disabled" as const,
        lexicalStatus: "success" as const,
        degraded: false,
        incomplete: false,
        pending: 0,
        failed: 0,
        truncated: false,
      };
    }
  }
  let vector: Float32Array;
  let lexical: Array<{ id: string; ordinal: number }> = [];
  let lexicalStatus: "success" | "error" = "success";
  try {
    const queryKey = `${config.hash}\0${config.queryPrefix}${query}`;
    const embedding = cachedQueryVector(queryKey, config.queryCacheSize, 3_600_000, async () => {
      const [value] = await embed(
        config,
        config.queryPrefix + query,
        undefined,
        config.queryTimeoutMs,
      );
      return value;
    });
    if (structured) {
      try {
        lexical = structuredLexicalCandidates(database, config, userId, input, query);
      } catch {
        lexical = [];
        lexicalStatus = "error";
      }
    }
    vector = await waitForShared(embedding, input.signal);
  } catch (error) {
    if (input.signal?.aborted)
      return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
    if (structured) {
      const degradedReason =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "embedding_timeout"
          : "embedding_error";
      return structuredSearchResults(
        database,
        config,
        env,
        userId,
        input,
        query,
        new Map(),
        lexical,
        limit,
        false,
        false,
        true,
        degradedReason,
        lexicalStatus,
      );
    }
    return { error: { code: "SEMANTIC_PROVIDER_ERROR", message: "嵌入服务不可用，请稍后重试" } };
  }
  const queryInvNorm = 1 / Math.sqrt(squaredNorm(vector));
  const queued = queuedConfiguration(database, storage);
  if (queued === undefined) prepareSemanticJobs(database, config.hash, storage);
  if (queued === undefined || queued === config.hash) {
    acceptVectorSize(
      database,
      config.hash,
      beforeRequest,
      vector.byteLength,
      storage,
      structured && config.encoding === "int8",
    );
  }
  const scanStartedAt = performance.now();
  const scope = input.notebookId ? " AND n.notebook_id = ?" : "";
  const view = input.view === "favorites" ? " AND n.is_favorite = 1" : "";
  const inbox =
    input.view === "inbox" ? " JOIN notebooks b ON b.id = n.notebook_id AND b.is_system = 1" : "";
  const readCandidates = database.query<{ id: string; revision: number }, string[]>(
    `SELECT n.id, n.semantic_revision AS revision
    FROM notes n
    JOIN ${storage.index} i ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?${inbox}
    WHERE n.user_id = ? AND n.deleted_at IS NULL${scope}${view}`,
  );
  const scopeParams = [config.hash, userId, ...(input.notebookId ? [input.notebookId] : [])];
  const candidates = readCandidates.all(...scopeParams);
  const lexicalNotes = new Set(lexical.map(({ id }) => id));
  const scanCache =
    structured &&
    candidates.length > 0 &&
    candidates.length <= STRUCTURED_SCAN_CACHE_MAX_NOTES &&
    config.queryCacheSize > 0
      ? structuredScanCache(database)
      : undefined;
  const scanKey = scanCache
    ? new Bun.CryptoHasher("sha256")
        .update(
          JSON.stringify([
            scopeParams,
            input.view,
            config.encoding,
            config.maxScanChunks,
            candidates,
            [...lexicalNotes],
          ]),
        )
        .update(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength))
        .digest("hex")
    : undefined;
  const cachedScores = scanKey ? scanCache?.get(scanKey) : undefined;
  const scores = cachedScores ?? new Map<string, ScoredNote>();
  let scanned = 0;
  let truncated = false;
  let yielded = false;
  let sliceStartedAt = performance.now();
  let candidateIndex = cachedScores ? candidates.length : 0;
  let windowEnd = candidateIndex;
  let plannedRevision = semanticVectorRevision();
  const plannedVectorSizes = new Map<string, { bytes: number; chunks: number }>();
  candidateLoop: while (candidateIndex < candidates.length) {
    if (candidateIndex === windowEnd)
      windowEnd = Math.min(candidates.length, candidateIndex + SEMANTIC_VECTOR_BATCH_NOTES);
    const currentRevision = semanticVectorRevision();
    if (currentRevision !== plannedRevision) {
      plannedVectorSizes.clear();
      plannedRevision = currentRevision;
    }
    const batch = readCandidateVectorBatch(
      database,
      config,
      candidates.slice(candidateIndex, windowEnd),
      vector.length,
      config.maxScanChunks - scanned,
      plannedVectorSizes,
    );
    if (!batch.candidates.length) break;
    candidateIndex += batch.candidates.length;
    if (performance.now() - sliceStartedAt >= 8) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (input.signal?.aborted)
        return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
      yielded = true;
      sliceStartedAt = performance.now();
    }
    for (const { id, revision } of batch.candidates) {
      plannedVectorSizes.delete(id);
      let best: ScoredChunk | undefined;
      const shortlist: ScoredChunk[] = [];
      const loadedRows = batch.loaded.get(id);
      if (loadedRows && batch.completeNotes.has(id)) {
        const cacheKey = noteVectorCacheKey(config, id, revision, vector.length);
        storeVectorRows(cacheKey, loadedRows, config.vectorCacheBytes);
      }
      const rows = loadedRows ?? readNoteVectors(database, config, id, revision, vector.length);
      for (const row of rows) {
        if (scanned >= config.maxScanChunks) {
          truncated = true;
          break;
        }
        scanned++;
        const score = vectorScore(vector, row, queryInvNorm);
        if (!Number.isFinite(score))
          return { error: { code: "SEMANTIC_INDEX_INVALID", message: "语义索引数据无效" } };
        if (!best || score > best.score) best = { score, ordinal: row.ordinal };
        // The final best score is unknown until the note is fully scanned.
        const index = shortlist.findIndex((item) => item.score < score);
        if (index === -1) shortlist.push({ score, ordinal: row.ordinal });
        else shortlist.splice(index, 0, { score, ordinal: row.ordinal });
        if (shortlist.length > SEMANTIC_EVIDENCE_CANDIDATES) shortlist.pop();
      }
      if (batch.partialNote === id && !batch.completeNotes.has(id)) truncated = true;
      if (performance.now() - sliceStartedAt >= 8) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (input.signal?.aborted)
          return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
        yielded = true;
        sliceStartedAt = performance.now();
      }
      if (best) {
        const bestScore = best.score;
        scores.set(id, {
          ...best,
          revision,
          shortlist: useStructured(config)
            ? shortlist
            : shortlist.filter(
                (item) =>
                  bestScore >= config.minScore &&
                  bestScore - item.score <= SEMANTIC_EVIDENCE_SCORE_GAP,
              ),
        });
      }
      if (structured && scores.size > SEMANTIC_PASSAGE_POOL * 2 + lexicalNotes.size) {
        for (const [noteId] of [...scores].sort(rankScoredNotes).slice(SEMANTIC_PASSAGE_POOL)) {
          if (!lexicalNotes.has(noteId)) scores.delete(noteId);
        }
      }
      if (truncated) break candidateLoop;
    }
  }
  let sameCandidates = true;
  if (yielded) {
    // A write may invalidate an already scored note while the scan is suspended.
    const current = new Map(
      readCandidates.all(...scopeParams).map(({ id, revision }) => [id, revision]),
    );
    for (const [id, match] of scores) if (current.get(id) !== match.revision) scores.delete(id);
    sameCandidates =
      current.size === candidates.length &&
      candidates.every(({ id, revision }) => current.get(id) === revision);
  }

  if (structured) {
    const dimensionsChanged = indexedVectorSize(database, storage) !== vector.byteLength;
    if (
      scanCache &&
      scanKey &&
      !truncated &&
      !dimensionsChanged &&
      sameCandidates &&
      (cachedScores || structuredScanCache(database) === scanCache)
    ) {
      scanCache.delete(scanKey);
      const oldest = scanCache.keys().next().value;
      if (scanCache.size >= STRUCTURED_SCAN_CACHE_LIMIT && oldest !== undefined)
        scanCache.delete(oldest);
      scanCache.set(scanKey, scores);
    }
    return structuredSearchResults(
      database,
      config,
      env,
      userId,
      input,
      query,
      scores,
      lexical,
      limit,
      truncated,
      dimensionsChanged,
      false,
      undefined,
      lexicalStatus,
    );
  }
  const ranked: (ScoredNote & { id: string })[] = [];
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
  const inboxScope = inbox ? " AND b.is_system = 1" : "";
  const read = database.query<
    NoteRow & { tags_json: string; evidence_markdown: string },
    (string | number)[]
  >(
    `SELECT ${NOTE_LIST_SELECT}, n.content_markdown AS evidence_markdown
    FROM ${NOTE_FROM}
    JOIN ${storage.index} i ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
    WHERE n.id = ? AND n.user_id = ? AND n.semantic_revision = ? AND n.deleted_at IS NULL${scope}${view}${inboxScope}`,
  );
  const readMatches = database.query<
    { ordinal: number; text: string; last_ordinal: number },
    [string, string]
  >(
    `SELECT c.ordinal, c.text,
      (SELECT max(ordinal) FROM ${storage.chunks} WHERE note_id = c.note_id) AS last_ordinal
      FROM ${storage.chunks} c
      WHERE c.note_id = ? AND c.ordinal IN (SELECT value FROM json_each(?))`,
  );
  const wikiLinkText = wikiLinkTextForUser(database, userId);
  let evidenceMs = 0;
  let evidenceCandidates = 0;
  const fallbacks = { unaligned: 0, empty: 0, preview: 0 };
  const notes: NoteSummary[] = [];
  for (const match of ranked.slice(0, limit)) {
    if (match.score < config.minScore) break;
    const row = read.get(
      config.hash,
      match.id,
      userId,
      match.revision,
      ...(input.notebookId ? [input.notebookId] : []),
    );
    if (!row) continue;
    const chunks = readMatches.all(
      match.id,
      JSON.stringify(match.shortlist.map((item) => item.ordinal)),
    );
    const byOrdinal = new Map(chunks.map((chunk) => [chunk.ordinal, chunk]));
    const best = byOrdinal.get(match.ordinal);
    if (!best) continue;
    const evidenceStartedAt = performance.now();
    const shortlist = match.shortlist.flatMap((item) => {
      const chunk = byOrdinal.get(item.ordinal);
      return chunk ? [{ ...item, text: chunk.text }] : [];
    });
    evidenceCandidates += shortlist.length;
    const { ordinal, fallback, ...evidence } =
      shortlist.length === match.shortlist.length
        ? selectSemanticEvidence(
            row.title,
            projectSemanticSource(row.evidence_markdown, wikiLinkText, true),
            config,
            shortlist,
            query,
          )
        : {
            semanticEvidence: { version: 1 as const },
            ordinal: undefined,
            fallback: "unaligned" as const,
          };
    if (fallback) fallbacks[fallback]++;
    evidenceMs += performance.now() - evidenceStartedAt;
    notes.push({
      ...toNote(row, parseIndexedTags(row.tags_json)),
      semanticScore: match.score,
      semanticPosition: (ordinal ?? match.ordinal) / (best.last_ordinal + 1),
      semanticSnippet: evidence.semanticSnippet,
      semanticEvidence: evidence.semanticEvidence,
      semanticEvidenceType: semanticEvidenceTypeFor(evidence),
    });
  }
  const activeConfig = queuedConfiguration(database, storage) === config.hash;
  const jobCounts = activeConfig
    ? (database
        .query<{ pending: number; failed: number }, [string]>(
          `
        SELECT count(CASE WHEN j.failed_at IS NULL THEN 1 END) AS pending,
          count(CASE WHEN j.failed_at IS NOT NULL THEN 1 END) AS failed
        FROM ${storage.jobs} j JOIN notes n ON n.id = j.note_id
        WHERE n.user_id = ?
      `,
        )
        .get(userId) ?? { pending: 0, failed: 0 })
    : {
        pending:
          database
            .query<{ count: number }, [string, string]>(
              `
        SELECT count(*) AS count FROM notes n LEFT JOIN ${storage.index} i ON i.note_id = n.id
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
    }，嵌入 ${Math.round(scanStartedAt - startedAt)}ms，扫描与排序 ${Math.round(readStartedAt - scanStartedAt)}ms，读取 ${Math.round(performance.now() - readStartedAt)}ms（证据 ${Math.round(evidenceMs)}ms，候选片段 ${evidenceCandidates}，未对齐 ${fallbacks.unaligned}，无可摘录内容 ${fallbacks.empty}，仅预览 ${fallbacks.preview}）`,
  );
  const dimensionsChanged =
    activeConfig && indexedVectorSize(database, storage) !== vector.byteLength;
  return {
    notes,
    total: matching,
    incomplete: pending > 0 || failed > 0 || dimensionsChanged || truncated,
    degraded: false,
    pending,
    failed,
    truncated,
  };
}

function rerankBudget(
  env: Environment,
  query: string,
  passages: Array<{ id: string; ordinal: number; fusion: number }>,
  dense: Array<{ id: string; ordinal: number }>,
  lexical: Array<{ id: string; ordinal: number }>,
) {
  const maximum = Number(env.XIANGYING_RERANK_MAX_CANDIDATES ?? "24");
  const confident = Number(env.XIANGYING_RERANK_CONFIDENT_CANDIDATES ?? "24");
  const max = Number.isInteger(maximum) && maximum > 0 ? Math.min(maximum, 24) : 24;
  const short = Number.isInteger(confident) && confident > 0 ? Math.min(confident, max) : 12;
  if (passages.length <= short) return passages.length;
  const top = passages[0];
  const second = passages[1];
  const denseTop = dense[0];
  const lexicalTop = lexical[0];
  const agree =
    denseTop && lexicalTop && denseTop.id === top.id && denseTop.ordinal === top.ordinal;
  const margin = top.fusion - (second?.fusion ?? 0);
  const simple =
    textCharacters(query).length <= 16 && !/[0-9０-９]|不|没|无|除|否|not|no/i.test(query);
  return agree && margin >= 0.005 && simple ? short : max;
}

export function isShortKeywordQuery(query: string) {
  const text = query.trim();
  return (
    textCharacters(text).length <= 8 &&
    /\p{Script=Han}/u.test(text) &&
    !/[?？!！。；;]/u.test(text) &&
    !/怎么|如何|什么|为什么|哪|吗|是否|多少|多久|能不能|可不可以|有没有|没[\p{Script=Han}]|不[\p{Script=Han}]|无法|不能|不会|不要|并非/u.test(
      text,
    )
  );
}

function structuredLexicalCandidates(
  database: SqliteDatabase,
  config: Config,
  userId: string,
  input: SearchInput,
  query: string,
) {
  const { scopeParams, visible } = structuredSearchScope(userId, input);
  const terms = passageTerms(query, true).slice(0, 32);
  if (!terms.length) return [];
  return database
    .query<{ id: string; ordinal: number }, string[]>(
      `
      WITH hits AS MATERIALIZED (
        SELECT c.note_id AS id, c.ordinal, bm25(semantic_structured_fts) AS score
        FROM semantic_structured_fts
        JOIN semantic_structured_chunks c ON c.id = semantic_structured_fts.rowid
        JOIN semantic_structured_index i ON i.note_id = c.note_id AND i.config_hash = ?
        JOIN notes n ON n.id = i.note_id AND n.semantic_revision = i.version
        WHERE semantic_structured_fts MATCH ? AND ${visible}
        ORDER BY score, c.note_id, c.ordinal LIMIT 192
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY score, ordinal) AS position FROM hits
      )
      SELECT id, ordinal FROM ranked WHERE position <= 3
      ORDER BY position, score, id, ordinal LIMIT ${SEMANTIC_PASSAGE_POOL}
    `,
    )
    .all(config.hash, terms.join(" OR "), ...scopeParams);
}

function structuredSearchScope(userId: string, input: SearchInput) {
  const scope = `${input.notebookId ? " AND n.notebook_id = ?" : ""}${input.view === "favorites" ? " AND n.is_favorite = 1" : ""}${input.view === "inbox" ? " AND EXISTS (SELECT 1 FROM notebooks b WHERE b.id = n.notebook_id AND b.is_system = 1)" : ""}`;
  const scopeParams = [userId, ...(input.notebookId ? [input.notebookId] : [])];
  const visible = `n.user_id = ? AND n.deleted_at IS NULL${scope}`;
  return { scopeParams, visible };
}

const FIELD_QUERY =
  /(?:什么|哪个|哪些)[^，。！？!?；;\n]{0,32}字段(?=$|[？?。，,；;\s]|是|为|需要|必须|要|名|用|存|表示|包含|控制|决定|影响)|字段(?:名|是什么)/u;
const FIELD_TOPIC_QUERY = /(?:什么|哪个|哪些)\s*([^，。！？!?；;\n]{0,32}?)\s*字段/u;

function hanLetterShare(text: string) {
  const total = text.match(/\p{L}/gu)?.length ?? 0;
  return total ? (text.match(/\p{Script=Han}/gu)?.length ?? 0) / total : 0;
}
const CROSS_LANGUAGE_TOPIC_INSTRUCTION =
  "Retrieve passages relevant to the topic even when they are written in a different language. Match the concepts in the query against the meaning of the passage.";
const FIELD_KEYWORD = /字段|参数|属性|变量|配置项|\b(?:field|param|property)\b/iu;
const FIELD_IDENTIFIER =
  /\b[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|--[a-z][\w-]*/u;
const FIELD_BOUND_AFTER =
  /^\s*(?:这个|该|此)?(?:字段|参数|属性|变量|配置项|field|param|property)(?![A-Za-z0-9_])/iu;
const FIELD_BOUND_AFTER_IS =
  /^\s*(?:是|为|表示|代表|用于)[^，。；;！？!?\n]{0,6}(?:字段|参数|属性|变量|配置项|field|param|property)(?![A-Za-z0-9_])/iu;
const FIELD_BOUND_BEFORE =
  /(?:字段|参数|属性|变量|配置项|field|param|property)\s*(?:名|名称)?\s*[:：=]?\s*(?:为|是|叫|名为)?\s*$/iu;

function fieldTokens(text: string) {
  const body = text.normalize("NFKC");
  return [...body.matchAll(/`([^`\n]{1,80})`|\b[A-Za-z][A-Za-z0-9_.-]*\b/gu)].map((match) => {
    const token = (match[1] ?? match[0]).trim().replace(/[.,;:]+$/u, "");
    const index = match.index ?? 0;
    return {
      token,
      before: body.slice(Math.max(0, index - 24), index),
      after: body.slice(index + match[0].length, index + match[0].length + 24),
    };
  });
}

function boundFieldToken({ token, before, after }: ReturnType<typeof fieldTokens>[number]) {
  if (!token) return false;
  if (
    FIELD_BOUND_AFTER.test(after) ||
    FIELD_BOUND_AFTER_IS.test(after) ||
    FIELD_BOUND_BEFORE.test(before)
  )
    return true;
  return FIELD_IDENTIFIER.test(token) && /^\s*\|/u.test(after) && /^\s*\|[^\n]*$/mu.test(before);
}

function hasBoundFieldValue(text: string) {
  const body = text.normalize("NFKC");
  if (!FIELD_KEYWORD.test(body)) return false;
  return fieldTokens(body).some(boundFieldToken);
}

function hasFieldValue(text: string) {
  const body = text.normalize("NFKC");
  const fields = fieldTokens(body);
  if (fields.some((field) => Boolean(field.token) && FIELD_IDENTIFIER.test(field.token)))
    return true;
  return FIELD_KEYWORD.test(body) && fields.some(boundFieldToken);
}

function fieldTopic(query: string) {
  const match = FIELD_TOPIC_QUERY.exec(query.normalize("NFKC"));
  if (!match) return;
  const topic = match[1]
    .trim()
    .replace(/^(?:一个|个|种|类|项|的)\s*/u, "")
    .replace(/的$/u, "")
    .replace(/号$/u, "");
  return topic ? topic.toLowerCase() : undefined;
}

function fieldTopicMatches(query: string, text: string) {
  const topic = fieldTopic(query);
  if (!topic) return true;
  return text.normalize("NFKC").toLowerCase().includes(topic);
}

function fieldQueryEcho(query: string, text: string) {
  const compact = (value: string) =>
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");
  const body = compact(text);
  if (!body) return false;
  const forms = new Set([compact(query)]);
  const subjects = subjectTokens(query);
  if (subjects.length) {
    const withoutSubjects = subjects.reduce(
      (value, subject) => value.replaceAll(subject, ""),
      compact(query),
    );
    if (withoutSubjects.length >= 4) forms.add(withoutSubjects);
  }
  return [...forms].some((form) => form.length > 0 && body.includes(form));
}

const NEGATED_CLAUSE = /^(?:不是|不要|别|无需|不必|而非|并非)/u;
const STRUCTURAL_VALUE =
  /(?:[⌘⌥⇧⌃]|\b(?:ctrl|control|cmd|command|alt|option|shift|meta|fn)\b|f(?:[1-9]|1[0-2])\b|--?[a-z]|\b[A-Za-z_][\w.-]*\s*(?:=|:|→)|\b[A-Z][A-Z0-9_]{2,}\b)/iu;
const TABLE_FIELD_TOKEN = /\b[A-Za-z_][A-Za-z0-9_.-]{1,}\b/u;

function queryClauseTerms(query: string) {
  const positive = new Set<string>();
  const excluded = new Set<string>();
  for (const clause of query
    .split(/[，,。！？!?；;\n]+/u)
    .map((part) => part.trim())
    .filter(Boolean)) {
    const target = NEGATED_CLAUSE.test(clause) ? excluded : positive;
    for (const term of queryTerms(clause)) target.add(term);
  }
  return { positive: [...positive], excluded: [...excluded] };
}

function structuralValueBound(text: string, kind: string | undefined) {
  if (kind === "table" || kind === "list")
    return (
      STRUCTURAL_VALUE.test(text) && (structuralParts(text).length >= 2 || /[:：→=]/u.test(text))
    );
  return false;
}

function structuralParts(text: string) {
  return text.includes("|")
    ? text
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
    : text.trim().split(/\s+/u).filter(Boolean);
}

function operationCitationMatches(
  query: string,
  text: string,
  kind: string | undefined,
  heading: string[],
  direct = false,
  codeText?: string,
  codeLanguage?: string,
) {
  const evidence = kind === "code" ? (codeText ?? text) : text;
  const body = evidence.normalize("NFKC").toLowerCase();
  const { positive, excluded } = queryClauseTerms(query);
  if (excluded.some((term) => term.length >= 2 && !positive.includes(term) && body.includes(term)))
    return false;
  if (kind === "prose" && /[:：]\s*$/u.test(evidence)) return false;
  if (kind === "code" || kind === "prose")
    return (
      direct || procedureEvidenceAnswers(query, evidence, { kind, heading, language: codeLanguage })
    );
  if (!structuralValueBound(evidence, kind)) return false;
  const hits = positive.filter((term) => body.includes(term));
  return hits.length >= Math.min(2, positive.length);
}

function fieldCitationMatches(
  query: string,
  text: string,
  kind: string | undefined,
  codeText?: string,
) {
  const evidence = kind === "code" ? (codeText ?? text) : text;
  if (!fieldTopicMatches(query, evidence) || fieldQueryEcho(query, evidence)) return false;
  if (kind === "table")
    return structuralParts(evidence).length >= 2 && TABLE_FIELD_TOKEN.test(evidence);
  return hasFieldValue(evidence) && (kind === "heading" || hasBoundFieldValue(evidence));
}

async function structuredSearchResults(
  database: SqliteDatabase,
  config: Config,
  env: Environment,
  userId: string,
  input: SearchInput,
  query: string,
  scores: Map<string, ScoredNote>,
  lexical: Array<{ id: string; ordinal: number }>,
  limit: number,
  truncated: boolean,
  dimensionsChanged: boolean,
  degraded: boolean,
  degradedReason: string | undefined,
  lexicalStatus: "success" | "error",
) {
  const startedAt = performance.now();
  const { scopeParams, visible } = structuredSearchScope(userId, input);
  const operationQuery = isOperationQuery(query);
  const topicQuery =
    !operationQuery &&
    !isAnswerQuery(query) &&
    !FIELD_QUERY.test(query) &&
    !/[?？]|(?:是否|有没有|能不能|多少|多久)|^(?:can|could|would|does|do|is|are|which|where|when|why|what|how)\s/iu.test(
      query,
    );
  const denseNotes = [...scores].sort(rankScoredNotes).slice(0, SEMANTIC_PASSAGE_POOL);
  const dense = [
    ...denseNotes.map(([id, note]) => ({ id, ordinal: note.ordinal })),
    ...denseNotes.flatMap(([id, note]) =>
      note.shortlist
        .filter(({ ordinal }) => ordinal !== note.ordinal)
        .slice(0, 2)
        .map(({ ordinal }) => ({ id, ordinal })),
    ),
  ];
  const candidates = fusePassages(dense, lexical, operationQuery ? 3 : 2, topicQuery);
  const lexicalNotes = new Set(lexical.map(({ id }) => id));
  const sentOrdinals = new Set(candidates.map(({ id, ordinal }) => `${id}:${ordinal}`));
  const prefersHan = topicQuery && hanLetterShare(query) >= 0.75;
  const latinTopic =
    topicQuery &&
    env.XIANGYING_RERANK_PROTOCOL?.trim() === "jina" &&
    Boolean(env.XIANGYING_RERANK_URL?.trim()) &&
    /\p{Script=Latin}/u.test(query) &&
    /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]+$/u.test(query);
  const lexicalOrdinals = latinTopic
    ? new Set(lexical.map(({ id, ordinal }) => `${id}:${ordinal}`))
    : undefined;
  const readPassage = database.query<
    {
      version: number;
      text: string;
      start_offset: number;
      end_offset: number;
      heading: string;
      last_ordinal: number;
    },
    (string | number)[]
  >(`
    SELECT i.version, c.text, c.start_offset, c.end_offset, c.heading,
      (SELECT max(c2.ordinal) FROM semantic_structured_chunks c2 WHERE c2.note_id = n.id) AS last_ordinal
    FROM semantic_structured_chunks c
    JOIN semantic_structured_index i ON i.note_id = c.note_id AND i.config_hash = ?
    JOIN notes n ON n.id = i.note_id AND n.semantic_revision = i.version
    WHERE c.note_id = ? AND c.ordinal = ? AND ${visible}
  `);
  const withoutEcho = removeQueryEcho(query);
  const passages = candidates.flatMap((candidate) => {
    let ordinal = candidate.ordinal;
    let row = readPassage.get(config.hash, candidate.id, ordinal, ...scopeParams);
    let crossLanguageBody: string | undefined;
    const note = scores.get(candidate.id);
    const next = note?.shortlist[1];
    if (
      prefersHan &&
      row &&
      note?.ordinal === ordinal &&
      next &&
      note.score - next.score <= 0.015 &&
      !lexicalNotes.has(candidate.id) &&
      !sentOrdinals.has(`${candidate.id}:${next.ordinal}`) &&
      hanLetterShare(structuredPassageBody(row.text, row.start_offset, row.end_offset)) < 0.5
    ) {
      const alternate = readPassage.get(config.hash, candidate.id, next.ordinal, ...scopeParams);
      if (
        alternate &&
        alternate.text.length <= row.text.length &&
        hanLetterShare(
          structuredPassageBody(alternate.text, alternate.start_offset, alternate.end_offset),
        ) >= 0.7
      ) {
        row = alternate;
        ordinal = next.ordinal;
      }
    }
    if (
      lexicalOrdinals &&
      row &&
      note?.ordinal === ordinal &&
      !lexicalOrdinals.has(`${candidate.id}:${ordinal}`)
    ) {
      const originalBody = structuredPassageBody(row.text, row.start_offset, row.end_offset);
      const hanShare = hanLetterShare(originalBody);
      if (hanShare > 0 && hanShare < 0.7) {
        // A short bilingual aside can score close to the main text via its shared script.
        for (const other of note.shortlist.slice(1, 4)) {
          if (note.score - other.score > 0.015) break;
          if (sentOrdinals.has(`${candidate.id}:${other.ordinal}`)) continue;
          const alternate = readPassage.get(
            config.hash,
            candidate.id,
            other.ordinal,
            ...scopeParams,
          );
          if (!alternate) continue;
          const body = structuredPassageBody(
            alternate.text,
            alternate.start_offset,
            alternate.end_offset,
          );
          if (
            body.length > row.text.length - config.documentPrefix.length ||
            hanLetterShare(body) < 0.7
          )
            continue;
          row = alternate;
          ordinal = other.ordinal;
          crossLanguageBody = body;
          break;
        }
      }
    }
    return row
      ? [
          {
            ...candidate,
            ordinal,
            ...row,
            crossLanguage: crossLanguageBody !== undefined,
            rerankText: withoutEcho(
              crossLanguageBody ?? row.text.slice(config.documentPrefix.length),
            ),
          },
        ]
      : [];
  });
  const budget = rerankBudget(env, query, passages, dense, lexical);
  const modelCandidates = passages.filter(({ rerankText }) => rerankText).slice(0, budget);
  const rankEnv =
    latinTopic &&
    !env.XIANGYING_RERANK_INSTRUCTION?.trim() &&
    modelCandidates.some(({ crossLanguage }) => crossLanguage)
      ? { ...env, XIANGYING_RERANK_INSTRUCTION: CROSS_LANGUAGE_TOPIC_INSTRUCTION }
      : env;
  const rerank = await cachedRerankPassages(
    database,
    rankEnv,
    userId,
    query,
    modelCandidates.map(({ rerankText }) => rerankText),
    input.signal,
  ).catch((error: unknown) => {
    if (input.signal?.aborted) return { status: "invalid" as const, scores: undefined };
    throw error;
  });
  if (input.signal?.aborted)
    return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
  const reranked = rerank.scores;
  const relevanceByPassage = new Map(
    modelCandidates.map((passage, index) => [passage, reranked?.get(index)]),
  );
  const ordered = passages.map((passage) => ({
    ...passage,
    relevance: relevanceByPassage.get(passage),
  }));
  if (reranked)
    ordered.sort(
      (left, right) => (right.relevance ?? 0) - (left.relevance ?? 0) || right.fusion - left.fusion,
    );
  const minimum = z.coerce
    .number()
    .min(0)
    .max(1)
    .safeParse(env.XIANGYING_RERANK_MIN_SCORE?.trim() || "0.5");
  const baseMinimumScore = minimum.success ? minimum.data : 0.5;
  const minimumScore = baseMinimumScore * (isShortKeywordQuery(query) ? 0.75 : 1);
  const noAnswerMargin = z.coerce
    .number()
    .min(0)
    .max(1)
    .safeParse(env.XIANGYING_RERANK_NO_ANSWER_MARGIN?.trim() || "0");
  const margin = noAnswerMargin.success ? noAnswerMargin.data : 0;
  const topRelevance = ordered[0]?.relevance;
  const secondRelevance = ordered[1]?.relevance ?? 0;
  const noAnswer =
    topRelevance === undefined ||
    topRelevance < minimumScore ||
    (margin > 0 && topRelevance < 0.85 && topRelevance - secondRelevance < margin);
  const top = ordered[0];
  const topicMinimum = z.coerce
    .number()
    .min(0)
    .max(1)
    .safeParse(env.XIANGYING_RERANK_TOPIC_MIN_SCORE?.trim() || "0.1");
  const topicFloor = topicMinimum.success ? topicMinimum.data : 0.1;
  const rankedNotes = new Set(modelCandidates.map(({ id }) => id));
  const runnerUp = ordered.find(({ id }) => id !== top?.id)?.relevance ?? 0;
  const topicLocation =
    topicQuery &&
    noAnswer &&
    !degraded &&
    !truncated &&
    lexicalStatus === "success" &&
    rankedNotes.size >= 4 &&
    top?.heading !== "[]" &&
    topRelevance !== undefined &&
    topRelevance >= topicFloor &&
    topRelevance < minimumScore &&
    topRelevance >= runnerUp * 2 &&
    topRelevance - runnerUp >= 0.05
      ? top?.id
      : undefined;
  input.observe?.({
    vector: denseNotes.map(([id]) => id),
    lexical: [...lexicalNotes],
    rerank: [...rankedNotes],
    topicLocation,
  });
  const windowQuery = isExplicitWindowQuery(query);
  const citationOperationQuery = operationQuery && !isDefinitionQuery(query);
  const fieldQuery = !windowQuery && FIELD_QUERY.test(query);
  const actionMatchers = windowQuery ? (queryWindowActionMatchers(query) ?? []) : [];
  const candidateIds =
    reranked && (!noAnswer || windowQuery) ? [...new Set(ordered.map(({ id }) => id))] : [];
  const candidateTitles = candidateIds.length
    ? database
        .query<{ id: string; title: string }, string[]>(
          `SELECT n.id, n.title FROM notes n
           WHERE n.id IN (${candidateIds.map(() => "?").join(", ")}) AND ${visible}`,
        )
        .all(...candidateIds, ...scopeParams)
    : [];
  const titleById = new Map(candidateTitles.map(({ id, title }) => [id, title]));
  const targets = subjectTargets(query, candidateTitles);
  const byNote = new Map<string, typeof ordered>();
  for (const passage of ordered) {
    const matches = byNote.get(passage.id);
    const title = titleById.get(passage.id);
    if (matches) matches.push(passage);
    else if (
      reranked
        ? (!noAnswer && passage.relevance !== undefined && passage.relevance >= minimumScore) ||
          passage.id === topicLocation ||
          (windowQuery &&
            targets.size > 0 &&
            title &&
            passage.heading !== "[]" &&
            evidenceMatchesTargets(title, passage.heading, targets))
        : lexicalNotes.has(passage.id) ||
          (scores.get(passage.id)?.score ?? -Infinity) >= config.minScore
    ) {
      byNote.set(passage.id, [passage]);
    }
  }
  const read = database.query<
    NoteRow & { tags_json: string; evidence_markdown: string | null },
    (string | number)[]
  >(`
    SELECT ${NOTE_LIST_SELECT}, CASE WHEN ? THEN n.content_markdown END AS evidence_markdown
    FROM ${NOTE_FROM}
    JOIN semantic_structured_index i ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
    WHERE n.id = ? AND n.semantic_revision = ? AND ${visible}
  `);
  let wikiText: WikiLinkText | undefined;
  const notes: NoteSummary[] = [];
  const evidencePool = Math.min(byNote.size, SEMANTIC_SEARCH_LIMIT);
  for (const [id, matches] of byNote) {
    if (notes.length === evidencePool) break;
    const primary = matches[0];
    const needsEvidence =
      !noAnswer && primary.relevance !== undefined && primary.relevance >= minimumScore;
    const row = read.get(Number(needsEvidence), config.hash, id, primary.version, ...scopeParams);
    if (!row) continue;
    const vectorMatch = scores.get(id);
    const summary = {
      ...toNote(row, parseIndexedTags(row.tags_json)),
      semanticScore: vectorMatch?.revision === primary.version ? vectorMatch.score : undefined,
      semanticPosition: primary.ordinal / (primary.last_ordinal + 1),
    };
    if (row.evidence_markdown === null) {
      const heading: string[] = JSON.parse(primary.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    wikiText ??= wikiLinkTextForUser(database, userId);
    const source = projectSemanticSource(row.evidence_markdown, wikiText, true);
    type EvidencePassage = {
      ordinal: number;
      text: string;
      start_offset: number;
      end_offset: number;
      heading: string;
      relevance?: number;
      fusion?: number;
      score?: number;
      expanded?: boolean;
    };
    const extract = (passage: EvidencePassage) =>
      selectSemanticEvidence(
        row.title,
        source,
        config,
        [
          {
            ordinal: passage.ordinal,
            text: passage.text,
            score: passage.relevance ?? passage.fusion ?? passage.score ?? 0,
            range: { start: passage.start_offset, end: passage.end_offset },
          },
        ],
        query,
      );
    let chosenPassage: EvidencePassage = primary;
    let chosenEvidence = extract(primary);
    if (!windowQuery) {
      const evidencePassages = new Map<number, EvidencePassage>();
      for (const passage of matches) {
        if (evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES) break;
        evidencePassages.set(passage.ordinal, passage);
      }
      for (const chunk of scores.get(id)?.shortlist ?? []) {
        if (evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES) break;
        if (evidencePassages.has(chunk.ordinal)) continue;
        const evidenceRow = readPassage.get(config.hash, id, chunk.ordinal, ...scopeParams);
        if (!evidenceRow) continue;
        evidencePassages.set(chunk.ordinal, {
          ordinal: chunk.ordinal,
          text: evidenceRow.text,
          start_offset: evidenceRow.start_offset,
          end_offset: evidenceRow.end_offset,
          heading: evidenceRow.heading,
          score: chunk.score,
        });
      }
      const anchors = [...evidencePassages.values()]
        .sort(
          (left, right) =>
            (right.relevance ?? right.fusion ?? right.score ?? 0) -
              (left.relevance ?? left.fusion ?? left.score ?? 0) || left.ordinal - right.ordinal,
        )
        .slice(0, 2);
      let supplemented = 0;
      for (const anchor of anchors) {
        for (const ordinal of [anchor.ordinal - 1, anchor.ordinal + 1]) {
          if (supplemented >= 2 || evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES + 2) break;
          if (ordinal < 0 || evidencePassages.has(ordinal)) continue;
          const evidenceRow = readPassage.get(config.hash, id, ordinal, ...scopeParams);
          if (!evidenceRow || evidenceRow.heading !== anchor.heading) continue;
          evidencePassages.set(ordinal, {
            ordinal,
            text: evidenceRow.text,
            start_offset: evidenceRow.start_offset,
            end_offset: evidenceRow.end_offset,
            heading: evidenceRow.heading,
            score: anchor.score,
          });
          supplemented++;
        }
      }
      const choosePolicyEvidence = () => {
        const policyItems = [...evidencePassages.values()].map((passage) => ({
          passage,
          evidence: extract(passage),
        }));
        const accepted = policyItems
          .filter(({ passage, evidence }) => {
            const snippet = evidence.semanticSnippet;
            if (fieldQuery)
              return (
                snippet !== undefined &&
                fieldCitationMatches(query, snippet, evidence.kind, evidence.codeText)
              );
            if (citationOperationQuery)
              return (
                snippet !== undefined &&
                operationCitationMatches(
                  query,
                  snippet,
                  evidence.kind,
                  JSON.parse(passage.heading),
                  evidence.direct,
                  evidence.codeText,
                  evidence.codeLanguage,
                )
              );
            return false;
          })
          .sort((left, right) => {
            const leftScore = left.passage.relevance ?? left.passage.score ?? 0;
            const rightScore = right.passage.relevance ?? right.passage.score ?? 0;
            return rightScore - leftScore || left.passage.ordinal - right.passage.ordinal;
          })[0];
        const policyEvidence = policyItems.map(({ passage, evidence }) => ({
          heading: passage.heading,
          kind: evidence.kind,
          ordinal: passage.ordinal,
          score: passage.relevance ?? passage.fusion ?? passage.score ?? 0,
          snippet: evidence.semanticSnippet,
          direct: evidence.direct,
          expanded: passage.expanded,
        }));
        const contrast = accepted ? undefined : selectContrastEvidence(policyEvidence, query);
        const rare =
          accepted || contrast
            ? undefined
            : selectRareTermEvidence(
                policyEvidence.filter(({ expanded }) => !expanded),
                query,
              );
        return (
          accepted ??
          policyItems.find(({ passage }) => passage.ordinal === contrast?.ordinal) ??
          policyItems.find(({ passage }) => passage.ordinal === rare?.ordinal)
        );
      };
      let selected = choosePolicyEvidence();
      if (!selected) {
        const sectionTerms = [...queryTerms(query)].map((term) => term.toLowerCase());
        const sectionCandidates: EvidencePassage[] = [];
        let ordinal = 0;
        let scanned = 0;
        let scannedCharacters = 0;
        for (const chunk of structuredSemanticChunks(row.title, source, config)) {
          if (ordinal >= 400 || input.signal?.aborted) break;
          const current = ordinal++;
          if (scanned >= 400 || scannedCharacters >= 100_000) break;
          if (evidencePassages.has(current)) continue;
          const heading = chunk.heading.join(" ").normalize("NFKC").toLowerCase();
          const headingHits = sectionTerms.filter((term) => heading.includes(term)).length;
          if (!headingHits) continue;
          const body = ("body" in chunk ? chunk.body : chunk.text).normalize("NFKC").toLowerCase();
          const bodyHits = sectionTerms.filter((term) => body.includes(term)).length;
          scanned++;
          scannedCharacters += chunk.text.length;
          sectionCandidates.push({
            ordinal: current,
            text: chunk.text,
            start_offset: chunk.start,
            end_offset: chunk.end,
            heading: JSON.stringify(chunk.heading),
            score: headingHits * 10 + bodyHits,
          });
        }
        sectionCandidates.sort(
          (left, right) => (right.score ?? 0) - (left.score ?? 0) || left.ordinal - right.ordinal,
        );
        for (const candidate of sectionCandidates.slice(0, 4)) {
          if (evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES + 6) break;
          evidencePassages.set(candidate.ordinal, { ...candidate, score: 0, expanded: true });
        }
        if (sectionCandidates.length) selected = choosePolicyEvidence();
      }
      if (selected) {
        chosenPassage = selected.passage;
        chosenEvidence = selected.evidence;
      }
    }
    const actionEvidence: Array<{
      passage: EvidencePassage;
      evidence: ReturnType<typeof extract>;
    }> = [];
    if (windowQuery) {
      type ReviewedEvidence = {
        passage: EvidencePassage;
        evidence: ReturnType<typeof extract>;
        sameHeading: boolean;
        relevance: number;
      };
      const reviewed: ReviewedEvidence[] = [];
      const evaluated = new Set<number>();
      let fallbackHeading: string | undefined;
      const owned = (heading: string) => evidenceMatchesTargets(row.title, heading, targets);
      const review = (passage: EvidencePassage, sameHeading: boolean, relevance: number) => {
        if (evaluated.has(passage.ordinal)) return;
        evaluated.add(passage.ordinal);
        if (!owned(passage.heading)) return;
        fallbackHeading ??= passage.heading;
        const evidence = passage === primary ? chosenEvidence : extract(passage);
        if (!evidence.semanticSnippet || !evidence.semanticEvidence.anchor) return;
        reviewed.push({ passage, evidence, sameHeading, relevance });
      };
      const primaryOwned = owned(primary.heading);
      review(primary, primaryOwned, primary.relevance ?? 0);
      for (const passage of matches.slice(1)) {
        if (passage.relevance !== undefined && passage.relevance < minimumScore) continue;
        review(
          passage,
          passage.heading === primary.heading && primaryOwned,
          passage.relevance ?? 0,
        );
      }
      const covered = () =>
        actionMatchers.every((matchesAction) =>
          reviewed.some(({ evidence }) => matchesAction(evidence.semanticSnippet ?? "")),
        );
      let scanned = 0;
      let scannedCharacters = 0;
      let iterated = 0;
      if (actionMatchers.length && !covered()) {
        let ordinal = 0;
        for (const chunk of structuredSemanticChunks(row.title, source, config)) {
          if (
            iterated++ >= 2000 ||
            scanned >= 200 ||
            scannedCharacters >= 120_000 ||
            input.signal?.aborted
          )
            break;
          const current = ordinal++;
          if (evaluated.has(current)) continue;
          const heading = JSON.stringify(chunk.heading);
          if (!owned(heading)) continue;
          scanned++;
          scannedCharacters += chunk.text.length;
          review(
            {
              ordinal: current,
              text: chunk.text,
              start_offset: chunk.start,
              end_offset: chunk.end,
              heading,
              relevance: 0,
            },
            heading === primary.heading && primaryOwned,
            0,
          );
          if (covered()) break;
        }
      }
      if (!fallbackHeading) {
        let ordinal = 0;
        for (const chunk of structuredSemanticChunks(row.title, source, config)) {
          if (ordinal++ >= 200) break;
          const heading = JSON.stringify(chunk.heading);
          if (owned(heading)) {
            fallbackHeading = heading;
            break;
          }
        }
        fallbackHeading ??= JSON.stringify([row.title]);
      }
      const best = actionMatchers.map((matchesAction) => {
        const candidates = reviewed.filter(({ evidence }) =>
          matchesAction(evidence.semanticSnippet ?? ""),
        );
        candidates.sort(
          (left, right) =>
            Number(right.sameHeading) - Number(left.sameHeading) ||
            right.relevance - left.relevance ||
            left.passage.ordinal - right.passage.ordinal,
        );
        return candidates[0];
      });
      if (best.length && best.every((entry) => entry !== undefined)) {
        chosenPassage = best[0]!.passage;
        chosenEvidence = { ...best[0]!.evidence, direct: true };
        const seen = new Set([chosenPassage.ordinal]);
        for (const entry of best.slice(1)) {
          if (!entry || seen.has(entry.passage.ordinal)) continue;
          seen.add(entry.passage.ordinal);
          actionEvidence.push({ passage: entry.passage, evidence: entry.evidence });
        }
      } else {
        chosenEvidence = { semanticEvidence: { version: 1 }, direct: false };
        if (fallbackHeading) chosenPassage = { ...primary, heading: fallbackHeading };
      }
    }
    if (windowQuery && chosenEvidence.direct !== true) {
      const heading: string[] = JSON.parse(chosenPassage.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    if (
      !windowQuery &&
      operationQuery &&
      targets.size &&
      !evidenceMatchesTargets(row.title, chosenPassage.heading, targets)
    ) {
      const heading: string[] = JSON.parse(chosenPassage.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    if (
      !windowQuery &&
      citationOperationQuery &&
      (!chosenEvidence.semanticSnippet ||
        !operationCitationMatches(
          query,
          chosenEvidence.semanticSnippet,
          chosenEvidence.kind,
          JSON.parse(chosenPassage.heading),
          chosenEvidence.direct,
          chosenEvidence.codeText,
          chosenEvidence.codeLanguage,
        ))
    ) {
      const heading: string[] = JSON.parse(chosenPassage.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    if (fieldQuery) {
      const snippet = chosenEvidence.semanticSnippet;
      const directAnswer =
        snippet !== undefined &&
        fieldCitationMatches(query, snippet, chosenEvidence.kind, chosenEvidence.codeText);
      if (!directAnswer) {
        const headingPath: string[] = JSON.parse(chosenPassage.heading);
        const headingEvidence = selectHeadingEvidence(
          row.title,
          source,
          config,
          headingPath,
          query,
          chosenPassage.start_offset,
        );
        const headingSnippet = headingEvidence?.semanticSnippet;
        if (
          headingEvidence &&
          headingSnippet &&
          fieldCitationMatches(query, headingSnippet, headingEvidence.kind)
        ) {
          chosenEvidence = headingEvidence;
        } else {
          notes.push({
            ...summary,
            semanticEvidence: { version: 1, heading: headingPath.length ? headingPath : undefined },
            semanticEvidenceType: headingPath.length ? "heading" : undefined,
          });
          continue;
        }
      }
    }
    const { semanticEvidence, semanticSnippet } = chosenEvidence;
    const related: NonNullable<NoteSummary["semanticRelatedEvidence"]> = [];
    if (semanticSnippet && semanticEvidence.anchor) {
      const quoted = new Set([semanticSnippet]);
      for (const entry of actionEvidence) {
        if (!entry.evidence.semanticSnippet || !entry.evidence.semanticEvidence.anchor) continue;
        if (quoted.has(entry.evidence.semanticSnippet)) continue;
        quoted.add(entry.evidence.semanticSnippet);
        related.push({
          snippet: entry.evidence.semanticSnippet,
          evidence: entry.evidence.semanticEvidence,
        });
      }
    }
    notes.push({
      ...summary,
      semanticPosition: chosenPassage.ordinal / (primary.last_ordinal + 1),
      semanticSnippet,
      semanticEvidence,
      semanticEvidenceType: semanticEvidenceTypeFor(chosenEvidence),
      semanticRelatedEvidence: related.length ? related : undefined,
    });
  }
  if (operationQuery)
    notes.sort(
      (left, right) =>
        Number(Boolean(right.semanticSnippet)) - Number(Boolean(left.semanticSnippet)),
    );
  const returned = notes.slice(0, limit);
  const progress = database
    .query<{ pending: number; failed: number }, string[]>(
      `
    SELECT count(CASE WHEN j.failed_at IS NULL THEN 1 END) AS pending,
      count(CASE WHEN j.failed_at IS NOT NULL THEN 1 END) AS failed
    FROM semantic_structured_jobs j JOIN notes n ON n.id = j.note_id WHERE ${visible}
  `,
    )
    .get(...scopeParams);
  const pending = progress?.pending ?? 0;
  const failed = progress?.failed ?? 0;
  const rerankDegraded = modelCandidates.length > 0 && !reranked && rerank.status !== "disabled";
  const finalDegraded = degraded || rerankDegraded;
  const finalReason =
    degradedReason ?? (rerankDegraded ? (`rerank_${rerank.status}` as const) : undefined);
  console.info(
    `[semantic] 混合召回：向量 ${dense.length} 段，全文 ${lexical.length} 段（${lexicalStatus}），候选 ${passages.length} 段，重排 ${reranked ? `成功（${modelCandidates.length} 段）` : rerank.status}，拒答 ${noAnswer ? "是" : "否"}，用时 ${Math.round(performance.now() - startedAt)}ms`,
  );
  return {
    notes: returned,
    total: byNote.size,
    reranked: Boolean(reranked),
    rerankStatus: rerank.status,
    lexicalStatus,
    degraded: finalDegraded,
    degradedReason: finalReason,
    incomplete:
      pending > 0 ||
      failed > 0 ||
      truncated ||
      dimensionsChanged ||
      finalDegraded ||
      lexicalStatus === "error",
    pending,
    failed,
    truncated,
  };
}
