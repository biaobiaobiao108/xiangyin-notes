export function toFloat32(bytes: Uint8Array) {
  if (bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) throw new Error("向量字节长度无效");
  return bytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
    ? new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
    : new Float32Array(new Uint8Array(bytes).buffer);
}

export function quantizeVector(vector: Float32Array) {
  let maximum = 0;
  for (let index = 0; index < vector.length; index++) {
    const value = vector[index];
    if (!Number.isFinite(value)) throw new Error("向量包含非有限值");
    maximum = Math.max(maximum, Math.abs(value));
  }
  if (!(maximum > 0)) throw new Error("向量长度无效");
  const quantized = new Int8Array(vector.length);
  let norm = 0;
  for (let index = 0; index < vector.length; index++) {
    const value = Math.max(-127, Math.min(127, Math.round((127 * vector[index]) / maximum)));
    quantized[index] = value;
    norm += value * value;
  }
  if (!(norm > 0)) throw new Error("量化向量长度无效");
  return { data: new Uint8Array(quantized.buffer), invNorm: 1 / Math.sqrt(norm) };
}

export function dotFloat32(query: Float32Array, candidate: Float32Array) {
  let score = 0;
  for (let index = 0; index < query.length; index++) score += query[index] * candidate[index];
  return score;
}

export function dotInt8(query: Float32Array, candidate: Int8Array) {
  let score = 0;
  for (let index = 0; index < query.length; index++) score += query[index] * candidate[index];
  return score;
}

export function squaredNorm(vector: Float32Array) {
  let norm = 0;
  for (let i = 0; i < vector.length; i++) norm += vector[i] * vector[i];
  return norm;
}

export function float32InvNorm(values: Float32Array) {
  return 1 / Math.sqrt(squaredNorm(values));
}
