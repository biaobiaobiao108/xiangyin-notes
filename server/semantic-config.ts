import { textCharacters } from "./semantic-chunks";

export const SEMANTIC_SEARCH_LIMIT = 10;

export const SEMANTIC_INDEX_CONFIG_KEY = "semantic-index-config";

export const SEMANTIC_INDEX_VECTOR_SIZE_KEY = "semantic-index-vector-size";

export const SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY = "semantic-index-vector-size-candidate";

const SEMANTIC_INDEX_FORMAT_VERSION = "text-v2-grapheme-v1";

const DEFAULT_MAX_SCAN_CHUNKS = 250_000;

export const STRUCTURED_ACTIVE_KEY = "semantic-structured-active";

export const LEGACY_STORAGE = {
  index: "semantic_note_index",
  chunks: "semantic_note_chunks",
  pending: "semantic_pending_chunks",
  jobs: "semantic_index_jobs",
  configKey: SEMANTIC_INDEX_CONFIG_KEY,
  vectorKey: SEMANTIC_INDEX_VECTOR_SIZE_KEY,
  vectorCandidateKey: SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
};

export const STRUCTURED_STORAGE = {
  index: "semantic_structured_index",
  chunks: "semantic_structured_chunks",
  pending: "semantic_structured_pending",
  jobs: "semantic_structured_jobs",
  configKey: "semantic-structured-config",
  vectorKey: "semantic-structured-vector-size",
  vectorCandidateKey: "semantic-structured-vector-size-candidate",
};

export type SemanticStorage = typeof LEGACY_STORAGE;

export type SemanticEnvironment = Record<string, string | undefined>;

export type SemanticConfig = {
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
  storage: SemanticStorage;
};

export function semanticConfig(env: SemanticEnvironment): SemanticConfig | null {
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

export function structuredSemanticConfig(config: SemanticConfig): SemanticConfig {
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

export function useStructured(config: SemanticConfig) {
  return config.storage === STRUCTURED_STORAGE;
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
