import { expect, test } from "bun:test";
import {
  cachedQueryVector,
  cachedVectorRows,
  clearQueryCache,
  clearSemanticCaches,
  clearVectorRowsForNote,
  semanticQueryGeneration,
  storeVectorRows,
  waitForShared,
} from "../server/semantic-cache";

test("query cache deduplicates in-flight loads and serves the cached vector", async () => {
  clearSemanticCaches();
  let calls = 0;
  const load = async () => {
    calls++;
    await Bun.sleep(5);
    return Float32Array.from([1, 0]);
  };
  const [first, second] = await Promise.all([
    cachedQueryVector("query", 4, 60_000, load),
    cachedQueryVector("query", 4, 60_000, load),
  ]);
  expect(calls).toBe(1);
  expect(first).toBe(second);
  await cachedQueryVector("query", 4, 60_000, load);
  expect(calls).toBe(1);
  clearSemanticCaches();
});

test("query generation clears cached and in-flight vectors from the old dimension", async () => {
  clearSemanticCaches();
  let calls = 0;
  const loadOld = async () => {
    calls++;
    return Float32Array.from([1, 0]);
  };
  await cachedQueryVector("dimension-query", 4, 60_000, loadOld);
  expect(calls).toBe(1);

  const generationBefore = semanticQueryGeneration();
  clearQueryCache();
  expect(semanticQueryGeneration()).toBe(generationBefore + 1);

  const fresh = await cachedQueryVector(
    "dimension-query",
    4,
    60_000,
    async () => {
      calls++;
      return Float32Array.from([1, 0, 0]);
    },
    semanticQueryGeneration(),
  );
  expect(fresh).toHaveLength(3);
  expect(calls).toBe(2);

  // 旧代际的在途响应不得回写新代际缓存。
  let releaseOld!: (value: Float32Array) => void;
  const oldGate = new Promise<Float32Array>((done) => {
    releaseOld = done;
  });
  const staleGeneration = semanticQueryGeneration();
  const stale = cachedQueryVector("stale-query", 4, 60_000, () => oldGate, staleGeneration);
  clearQueryCache();
  releaseOld(Float32Array.from([1, 0]));
  await expect(stale).resolves.toHaveLength(2);
  let freshCalls = 0;
  const reloaded = await cachedQueryVector(
    "stale-query",
    4,
    60_000,
    async () => {
      freshCalls++;
      return Float32Array.from([1, 0, 0]);
    },
    semanticQueryGeneration(),
  );
  expect(reloaded).toHaveLength(3);
  expect(freshCalls).toBe(1);
  clearSemanticCaches();
});

test("vector cache is bounded and can be cleared per note", () => {
  clearSemanticCaches();
  const a = [{ ordinal: 0, values: Float32Array.from([1, 0]), invNorm: 1 }];
  const b = [{ ordinal: 0, values: Float32Array.from([0, 1]), invNorm: 1 }];
  storeVectorRows("hash:f32:a:1:2", a, 1024);
  storeVectorRows("hash:f32:b:1:2", b, 1024);
  expect(cachedVectorRows("hash:f32:a:1:2", 1024)).toBe(a);
  clearVectorRowsForNote("a");
  expect(cachedVectorRows("hash:f32:a:1:2", 1024)).toBeUndefined();
  expect(cachedVectorRows("hash:f32:b:1:2", 1024)).toBe(b);
  storeVectorRows("hash:f32:c:1:2", a, 1);
  expect(cachedVectorRows("hash:f32:c:1:2", 1024)).toBeUndefined();
  clearSemanticCaches();
});

test("one caller cancelling does not cancel a shared query", async () => {
  clearSemanticCaches();
  let calls = 0;
  let resolve!: (value: Float32Array) => void;
  const gate = new Promise<Float32Array>((done) => {
    resolve = done;
  });
  const load = () => {
    calls++;
    return gate;
  };
  const controller = new AbortController();
  const cancelled = waitForShared(cachedQueryVector("shared", 4, 60_000, load), controller.signal);
  const waiting = waitForShared(cachedQueryVector("shared", 4, 60_000, load), undefined);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  resolve(Float32Array.from([1, 0]));
  await expect(waiting).resolves.toEqual(Float32Array.from([1, 0]));
  expect(calls).toBe(1);
  clearSemanticCaches();
});
