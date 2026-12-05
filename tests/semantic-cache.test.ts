import { expect, test } from "bun:test";
import {
  cachedQueryVector,
  cachedVectorRows,
  clearSemanticCaches,
  clearVectorRowsForNote,
  storeVectorRows,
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
