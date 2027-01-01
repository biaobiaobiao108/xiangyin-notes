import { expect, test } from "bun:test";
import { EMBEDDING_RESPONSE_MAX_BYTES, embed } from "../server/semantic-embedding";
import { semanticConfig } from "../server/semantic-config";
import { RERANK_RESPONSE_MAX_BYTES, rerankPassages } from "../server/semantic-hybrid";

test("embedding rejects an oversized response body instead of parsing it", async () => {
  const config = semanticConfig({
    XIANGYING_EMBEDDING_URL: "https://example.com/v1/embeddings",
    XIANGYING_EMBEDDING_MODEL: "m",
  })!;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("x".repeat(EMBEDDING_RESPONSE_MAX_BYTES + 1))) as unknown as typeof fetch;
  try {
    await expect(embed(config, "hello")).rejects.toThrow("超过大小上限");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rerank treats an oversized response body as invalid", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("x".repeat(RERANK_RESPONSE_MAX_BYTES + 1))) as unknown as typeof fetch;
  try {
    const result = await rerankPassages(
      { XIANGYING_RERANK_URL: "https://example.com/rerank" },
      "query",
      ["document"],
    );
    expect(result.status).toBe("invalid");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
