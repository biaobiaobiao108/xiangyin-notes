export type CachedVectorRow = {
  ordinal: number;
  values: Float32Array | Int8Array;
  invNorm?: number;
};

type QueryEntry = { vector: Float32Array; expiresAt: number };
type VectorEntry = { rows: CachedVectorRow[]; bytes: number };

const queryCache = new Map<string, QueryEntry>();
const queryInFlight = new Map<string, Promise<Float32Array>>();
const vectorCache = new Map<string, VectorEntry>();
let vectorBytes = 0;
let vectorRevision = 0;
let queryGeneration = 0;

export function semanticVectorRevision() {
  return vectorRevision;
}

export function semanticQueryGeneration() {
  return queryGeneration;
}

// 维度代际切换后旧查询向量作废；已缓存或在途的旧响应不得再计入新代际。
export function clearQueryCache() {
  queryCache.clear();
  queryInFlight.clear();
  queryGeneration++;
}

export function waitForShared<T>(promise: Promise<T>, signal?: AbortSignal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export function cachedQueryVector(
  key: string,
  limit: number,
  ttlMs: number,
  load: () => Promise<Float32Array>,
  generation = queryGeneration,
) {
  if (limit <= 0) return load();
  if (generation !== queryGeneration) return load();
  const now = Date.now();
  const cached = queryCache.get(key);
  if (cached && cached.expiresAt > now) {
    queryCache.delete(key);
    queryCache.set(key, cached);
    return Promise.resolve(cached.vector);
  }
  if (cached) queryCache.delete(key);
  const pending = queryInFlight.get(key);
  if (pending) return pending;
  const promise = load()
    .then((vector) => {
      if (generation !== queryGeneration) return vector;
      while (queryCache.size >= limit) {
        const oldest = queryCache.keys().next().value;
        if (oldest === undefined) break;
        queryCache.delete(oldest);
      }
      queryCache.set(key, { vector, expiresAt: now + ttlMs });
      return vector;
    })
    .finally(() => {
      if (queryInFlight.get(key) === promise) queryInFlight.delete(key);
    });
  queryInFlight.set(key, promise);
  return promise;
}

export function cachedVectorRows(key: string, maxBytes: number) {
  if (maxBytes <= 0) return;
  const entry = vectorCache.get(key);
  if (!entry) return;
  vectorCache.delete(key);
  vectorCache.set(key, entry);
  return entry.rows;
}

export function storeVectorRows(key: string, rows: CachedVectorRow[], maxBytes: number) {
  if (maxBytes <= 0 || !rows.length) return;
  const bytes = rows.reduce((total, row) => total + row.values.byteLength + 8, 0);
  if (bytes > maxBytes) return;
  const existing = vectorCache.get(key);
  if (existing) {
    vectorBytes -= existing.bytes;
    vectorCache.delete(key);
  }
  while (vectorBytes + bytes > maxBytes) {
    const oldest = vectorCache.keys().next().value;
    if (oldest === undefined) break;
    const entry = vectorCache.get(oldest);
    if (entry) vectorBytes -= entry.bytes;
    vectorCache.delete(oldest);
  }
  vectorCache.set(key, { rows, bytes });
  vectorBytes += bytes;
}

export function clearSemanticCaches() {
  queryCache.clear();
  queryInFlight.clear();
  queryGeneration++;
  vectorCache.clear();
  vectorBytes = 0;
  vectorRevision++;
}

export function clearVectorRowsForNote(noteId: string) {
  vectorRevision++;
  const marker = `:${noteId}:`;
  for (const key of vectorCache.keys()) {
    if (!key.includes(marker)) continue;
    const entry = vectorCache.get(key);
    if (entry) vectorBytes -= entry.bytes;
    vectorCache.delete(key);
  }
}
