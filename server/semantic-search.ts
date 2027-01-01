import { parseIndexedTags, toNote, type SqliteDatabase } from "./core";
import {
  cachedQueryVector,
  type CachedVectorRow,
  semanticQueryGeneration,
  semanticVectorRevision,
  storeVectorRows,
  waitForShared,
} from "./semantic-cache";
import { dotFloat32, dotInt8, squaredNorm } from "./semantic-vector";
import {
  SEMANTIC_SEARCH_LIMIT,
  semanticConfig,
  type SemanticConfig,
  type SemanticEnvironment,
  structuredSemanticConfig,
  useStructured,
} from "./semantic-config";
import {
  acceptVectorSize,
  activeStructuredHash,
  indexedVectorSize,
  noteVectorCacheKey,
  prepareSemanticJobs,
  queuedConfiguration,
  readCandidateVectorBatch,
  readNoteVectors,
} from "./semantic-index-store";
import { SEMANTIC_EVIDENCE_CANDIDATES, SEMANTIC_EVIDENCE_SCORE_GAP } from "./semantic-evidence";

import {
  exactTitleRow,
  rankScoredNotes,
  structuredSearchProgress,
  structuredSearchScope,
  structuredSearchResults,
} from "./semantic-search-structured";

import { embed } from "./semantic-embedding";
import { structuredLexicalCandidates } from "./semantic-lexical-candidates";
import { SEMANTIC_PASSAGE_POOL } from "./semantic-hybrid";
import { legacySearchResults } from "./semantic-search-legacy";

const SEMANTIC_VECTOR_BATCH_NOTES = 64;

const STRUCTURED_SCAN_CACHE_LIMIT = 8;

const STRUCTURED_SCAN_CACHE_MAX_NOTES = 4_096;

export type StructuredSearchTrace = {
  vector: string[];
  lexical: string[];
  rerank: string[];
  topicLocation?: string;
};

export type SemanticSearchInput = {
  query: string;
  view?: string;
  notebookId?: string;
  limit?: number;
  signal?: AbortSignal;
  observe?: (trace: StructuredSearchTrace) => void;
};

type ScoredChunk = { score: number; ordinal: number };

export type ScoredNote = ScoredChunk & { revision: number; shortlist: ScoredChunk[] };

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

function vectorScore(query: Float32Array, row: CachedVectorRow, queryInvNorm: number) {
  const score =
    (row.values instanceof Int8Array ? dotInt8(query, row.values) : dotFloat32(query, row.values)) *
    queryInvNorm *
    (row.invNorm ?? 1);
  return Math.abs(score) >= 1 - 4 * Number.EPSILON ? Math.sign(score) : score;
}

export async function semanticSearch(
  database: SqliteDatabase,
  env: SemanticEnvironment,
  userId: string,
  input: SemanticSearchInput,
) {
  const startedAt = performance.now();
  let config: SemanticConfig | null;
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
  // 唯一标题命中直接定位，不访问嵌入和重排服务。
  if (structured) {
    const exact = exactTitleRow(database, userId, input, query);
    if (exact) {
      const { pending, failed } = structuredSearchProgress(
        database,
        structuredSearchScope(userId, input),
      );
      return {
        notes: [toNote(exact, parseIndexedTags(exact.tags_json))],
        total: 1,
        reranked: false,
        rerankStatus: "disabled" as const,
        lexicalStatus: "success" as const,
        degraded: false,
        incomplete: pending > 0 || failed > 0,
        pending,
        failed,
        truncated: false,
      };
    }
  }
  let vector!: Float32Array;
  let freshVector = false;
  let lexical: ReturnType<typeof structuredLexicalCandidates> = [];
  let lexicalStatus: "success" | "error" = "success";
  try {
    const queryKey = `${config.hash}\0${config.queryPrefix}${query}`;
    const loadQueryVector = async () => {
      const [value] = await embed(
        config,
        config.queryPrefix + query,
        undefined,
        config.queryTimeoutMs,
      );
      return value;
    };
    // 缓存命中或与他人合并的在途响应只证明“拿到过向量”；维度切换清空旧代际后必须重新取，
    // 陈旧响应不得计入维度确认。
    let generation = semanticQueryGeneration();
    let embedding = cachedQueryVector(
      queryKey,
      config.queryCacheSize,
      3_600_000,
      loadQueryVector,
      generation,
    );
    if (structured) {
      try {
        lexical = structuredLexicalCandidates(database, config, userId, input, query);
      } catch {
        lexical = [];
        lexicalStatus = "error";
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      vector = await waitForShared(embedding, input.signal);
      if (semanticQueryGeneration() === generation) {
        freshVector = true;
        break;
      }
      generation = semanticQueryGeneration();
      embedding = cachedQueryVector(
        queryKey,
        config.queryCacheSize,
        3_600_000,
        loadQueryVector,
        generation,
      );
    }
  } catch (error) {
    if (input.signal?.aborted)
      return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
    if (structured) {
      const degradedReason =
        error instanceof Error && error.name === "TimeoutError"
          ? "embedding_timeout"
          : "embedding_error";
      return structuredSearchResults({
        database,
        config,
        env,
        userId,
        input,
        query,
        scores: new Map(),
        lexical,
        limit,
        truncated: false,
        dimensionsChanged: false,
        degradedReason,
        lexicalStatus,
      });
    }
    return { error: { code: "SEMANTIC_PROVIDER_ERROR", message: "嵌入服务不可用，请稍后重试" } };
  }
  const queryInvNorm = 1 / Math.sqrt(squaredNorm(vector));
  const queued = queuedConfiguration(database, storage);
  if (queued === undefined) prepareSemanticJobs(database, config.hash, storage);
  if (freshVector && (queued === undefined || queued === config.hash)) {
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
    return structuredSearchResults({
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
      lexicalStatus,
    });
  }
  return legacySearchResults({
    database,
    config,
    userId,
    notebookId: input.notebookId,
    query,
    scores,
    limit,
    scanned,
    truncated,
    vectorSize: vector.byteLength,
    filters: { scope, view, inbox },
    timing: { startedAt, scanStartedAt },
  });
}
