import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { semanticConfig, structuredSemanticConfig } from "../server/semantic-config";
import { activateStructuredIndex } from "../server/semantic-index-store";
import { indexOneSemanticNote } from "../server/semantic-indexer";
import { semanticSearch } from "../server/semantic-search";

test("a unique title match does not displace a stronger body match", async () => {
  let failEmbedding = false;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(
          texts.map((text, index) => ({ index, score: text.includes("硬件编码") ? 0.99 : 0.05 })),
        );
      }
      if (failEmbedding) return new Response(null, { status: 503 });
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(provider.url),
    XIANGYING_EMBEDDING_MODEL: "title-fallback-fixture",
    XIANGYING_SEMANTIC_MODE: "hybrid",
    XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
  };
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at)
      VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at)
      VALUES ('b', 'u', 'B', 1, 1), ('c', 'u', 'C', 1, 1);`);
    const query = "录屏掉帧";
    const titleMatch = createNote(database, "u", "b", query, "先记个标题，内容待补。");
    const bodyMatch = createNote(
      database,
      "u",
      "b",
      "视频采集排查",
      "录屏掉帧时，切换到硬件编码可降低 CPU 负载。",
    );
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    while (await indexOneSemanticNote(database, config, new Set(), embed)) {}
    expect(activateStructuredIndex(database, config)).toBe(true);

    const result = await semanticSearch(database, env, "u", { query, limit: 2 });
    expect(result.reranked).toBe(true);
    expect(result.total).toBe(2);
    expect(result.notes?.map(({ id }) => id)).toEqual([bodyMatch, titleMatch]);

    const single = await semanticSearch(database, env, "u", { query, limit: 1 });
    expect(single.notes?.map(({ id }) => id)).toEqual([bodyMatch]);
    expect(single.total).toBe(2);

    // An unindexed title is still discoverable within scope when embeddings are unavailable.
    const fallbackQuery = "外接屏闪烁";
    const fallback = createNote(database, "u", "b", fallbackQuery, "待补。");
    failEmbedding = true;
    const degraded = await semanticSearch(database, env, "u", {
      query: fallbackQuery,
      notebookId: "b",
    });
    expect(degraded.degraded).toBe(true);
    expect(degraded.notes?.map(({ id }) => id)).toEqual([fallback]);
    expect(degraded.total).toBe(1);
    const outOfScope = await semanticSearch(database, env, "u", {
      query: fallbackQuery,
      notebookId: "c",
    });
    expect(outOfScope.notes).toEqual([]);
    expect(outOfScope.total).toBe(0);
  } finally {
    database.close();
    await provider.stop(true);
  }
});
