import { z } from "zod";
import { readBodyBytes } from "./http-body";
import type { SemanticConfig } from "./semantic-config";
import { squaredNorm } from "./semantic-vector";

// Upper bound for an embedding response body. A single vector is capped at
// 16384 dims by responseSchema; the batch path is capped by config at 32
// inputs, so 32 MiB leaves wide headroom while stopping a misbehaving or
// hostile endpoint from streaming an unbounded body into memory.
export const EMBEDDING_RESPONSE_MAX_BYTES = 32 * 1024 * 1024;

const responseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number().finite()).min(1).max(16384),
    }),
  ),
});

export class EmbeddingHttpError extends Error {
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

export async function embed(
  config: SemanticConfig,
  input: string | string[],
  signal?: AbortSignal,
  timeoutMs = 30_000,
) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (config.key) headers.set("Authorization", `Bearer ${config.key}`);
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify({
        model: config.model,
        input,
        ...(config.dimensions !== undefined ? { dimensions: config.dimensions } : {}),
      }),
      signal: requestSignal,
    });
  } catch (error) {
    requestSignal.throwIfAborted();
    throw new Error("嵌入端点网络错误", { cause: error });
  }
  if (!response.ok)
    throw new EmbeddingHttpError(response.status, response.headers.get("Retry-After"));
  let body: unknown;
  try {
    const raw = await readBodyBytes(response, EMBEDDING_RESPONSE_MAX_BYTES);
    if (!raw.ok) throw new Error("嵌入端点响应超过大小上限");
    body = JSON.parse(new TextDecoder().decode(raw.bytes)) as unknown;
  } catch (error) {
    requestSignal.throwIfAborted();
    throw new Error(
      error instanceof Error && error.message === "嵌入端点响应超过大小上限"
        ? error.message
        : "嵌入端点返回无效 JSON",
      { cause: error },
    );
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
