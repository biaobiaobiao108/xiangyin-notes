import { expect, test } from "bun:test";
import { dotFloat32, dotInt8, quantizeVector, toFloat32 } from "../server/semantic-vector";

test("int8 quantization preserves the vector direction", () => {
  const vector = Float32Array.from([0.6, 0.8, 0]);
  const quantized = quantizeVector(vector);
  const decoded = new Int8Array(quantized.data);
  const score = dotInt8(vector, decoded) * quantized.invNorm;
  expect(quantized.data.byteLength).toBe(vector.length);
  expect(Number.isFinite(quantized.invNorm)).toBe(true);
  expect(score).toBeGreaterThan(0.999);
  expect(score).toBeLessThanOrEqual(1.0001);
});

test("float32 bytes round-trip through the SQLite blob shape", () => {
  const vector = Float32Array.from([0.1, -0.2, 0.3, 0.4]);
  const bytes = new Uint8Array(vector.buffer);
  expect([...toFloat32(bytes)]).toEqual([...vector]);
  expect(dotFloat32(vector, vector)).toBeCloseTo(0.3, 6);
});

test("unaligned Buffer views decode only the selected bytes", () => {
  const bytes = Buffer.alloc(10);
  bytes.writeFloatLE(0.5, 1);
  bytes.writeFloatLE(-2, 5);
  expect([...toFloat32(bytes.subarray(1, 9))]).toEqual([0.5, -2]);
});

test("rejects invalid vectors before they reach the index", () => {
  expect(() => quantizeVector(Float32Array.from([0, 0]))).toThrow("向量长度无效");
  expect(() => quantizeVector(Float32Array.from([Number.NaN]))).toThrow("非有限值");
  expect(() => toFloat32(new Uint8Array(3))).toThrow("字节长度无效");
});
