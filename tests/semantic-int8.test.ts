import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { activateStructuredIndex } from "../server/semantic-index-store";
import { indexOneSemanticNote, startSemanticIndexer } from "../server/semantic-indexer";
import { semanticConfig, structuredSemanticConfig } from "../server/semantic-config";
import { semanticSearch } from "../server/semantic-search";
import { clearSemanticCaches } from "../server/semantic-cache";
import { quantizeSemanticIndex } from "../scripts/quantize-semantic";

test("int8 search reads quantized structured vectors and caches the query", async () => {
  clearSemanticCaches();
  const requests: string[] = [];
  let providerState: "ready" | "failed" | "slow" = "ready";
  const provider = Bun.serve({
    port: 0,
    async fetch(request) {
      if (providerState === "failed") return new Response(null, { status: 500 });
      const { input } = (await request.json()) as { input: string };
      requests.push(input);
      if (providerState === "slow") await Bun.sleep(400);
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const note = createNote(database, "u", "b", "苹果", "苹果 香蕉");
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_ENCODING: "int8",
      XIANGYING_SEMANTIC_MODE: "hybrid",
    };
    const legacy = semanticConfig(env)!;
    const structured = structuredSemanticConfig(legacy);
    for (;;) {
      if (!(await indexOneSemanticNote(database, legacy))) break;
    }
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);
    const stored = database
      .query<{ f32: number; q8: number; inv: number | null }, []>(
        "SELECT length(embedding) AS f32, length(embedding_q8) AS q8, embedding_inv_norm AS inv FROM semantic_structured_chunks",
      )
      .get();
    expect(stored?.f32).toBe(0);
    expect(stored?.q8).toBe(2);
    expect(stored?.inv).toBeGreaterThan(0);

    requests.length = 0;
    const exact = await semanticSearch(database, env, "u", { query: "苹果" });
    expect(exact).toMatchObject({
      notes: [{ id: note }],
      pending: 0,
      failed: 0,
      incomplete: false,
      reranked: false,
    });
    // 标题与查询一致时直接定位，不发嵌入请求；查询缓存由非标题查询验证。
    expect(requests).toHaveLength(0);
    requests.length = 0;
    const first = await semanticSearch(database, env, "u", { query: "苹果 香蕉" });
    expect(first.notes?.[0]?.id).toBe(note);
    expect(first.notes?.[0]?.semanticScore).toBeCloseTo(1, 5);
    expect(requests.length).toBe(1);
    const second = await semanticSearch(database, env, "u", { query: "苹果 香蕉" });
    expect(second.notes?.[0]?.id).toBe(note);
    expect(requests.length).toBe(1);

    const wrongEncoding = await semanticSearch(
      database,
      { ...env, XIANGYING_EMBEDDING_ENCODING: "f32" },
      "u",
      { query: "苹果" },
    );
    expect(wrongEncoding).toMatchObject({
      error: { code: "SEMANTIC_INDEX_INVALID" },
    });

    clearSemanticCaches();
    providerState = "failed";
    const degraded = await semanticSearch(database, env, "u", { query: "苹果 香蕉" });
    expect(degraded).toMatchObject({
      degraded: true,
      degradedReason: "embedding_error",
      incomplete: true,
    });
    expect(degraded.notes?.[0]?.id).toBe(note);
    expect(degraded.notes?.[0]?.semanticSnippet).toBeUndefined();

    providerState = "slow";
    const timedOut = await semanticSearch(
      database,
      { ...env, XIANGYING_EMBEDDING_QUERY_TIMEOUT_MS: "100" },
      "u",
      { query: "苹果 香蕉" },
    );
    expect(timedOut).toMatchObject({
      notes: [{ id: note }],
      degraded: true,
      degradedReason: "embedding_timeout",
      incomplete: true,
    });

    database.exec(`INSERT INTO notebooks (id, user_id, name, created_at, updated_at)
      VALUES ('other', 'u', 'Other', 1, 1)`);
    createNote(database, "u", "b", "待索引", "仍在排队");
    const failedNote = createNote(database, "u", "b", "索引失败", "等待处理");
    database
      .query("UPDATE semantic_structured_jobs SET failed_at = 1 WHERE note_id = ?")
      .run(failedNote);
    createNote(database, "u", "other", "另一笔记本", "仍在排队");
    requests.length = 0;
    const scopedExact = await semanticSearch(database, env, "u", {
      query: "苹果",
      notebookId: "b",
    });
    expect(scopedExact).toMatchObject({
      notes: [{ id: note }],
      pending: 1,
      failed: 1,
      incomplete: true,
    });
    expect(requests).toHaveLength(0);
  } finally {
    database.close();
    await provider.stop(true);
    clearSemanticCaches();
  }
});

test("structured semantic search batches uncached vector reads", async () => {
  clearSemanticCaches();
  const vector = new Float32Array(16_384);
  vector[0] = 1;
  const provider = Bun.serve({
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding: Array.from(vector) }] }),
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    for (let index = 0; index < 65; index += 1)
      createNote(database, "u", "b", `苹果 ${index}`, `苹果 香蕉 ${index}`);
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_ENCODING: "int8",
      XIANGYING_SEMANTIC_MODE: "hybrid",
    };
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), async () => [vector])))
        break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);
    clearSemanticCaches();

    const read = database.query.bind(database);
    let vectorBatchReads = 0;
    let sizeQueries = 0;
    const query = spyOn(database, "query").mockImplementation((sql) => {
      if (sql.includes("SELECT c.note_id, i.version AS revision")) vectorBatchReads += 1;
      if (sql.includes("count(*) AS chunks")) sizeQueries += 1;
      return read(sql);
    });
    try {
      const result = await semanticSearch(database, env, "u", { query: "苹果" });
      expect(result.notes).toHaveLength(10);
      expect(vectorBatchReads).toBe(3);
      expect(sizeQueries).toBe(2);
    } finally {
      query.mockRestore();
    }
  } finally {
    database.close();
    await provider.stop(true);
    clearSemanticCaches();
  }
});

test("quantize command backfills existing structured vectors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "xiangyin-quantize-"));
  const path = join(directory, "notes.sqlite");
  const provider = Bun.serve({
    port: 0,
    async fetch() {
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  try {
    const database = await openDatabase(path);
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    createNote(database, "u", "b", "苹果", "苹果 香蕉");
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "m",
    };
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured))) break;
    }
    database
      .query("UPDATE semantic_structured_chunks SET embedding_q8 = NULL, embedding_inv_norm = NULL")
      .run();
    database.close();

    await quantizeSemanticIndex(path);
    const reopened = await openDatabase(path);
    try {
      expect(
        reopened
          .query<{ count: number }, []>(
            "SELECT count(*) AS count FROM semantic_structured_chunks WHERE embedding_q8 IS NULL",
          )
          .get()?.count,
      ).toBe(0);
      expect(
        reopened
          .query<{ bytes: number }, []>(
            "SELECT coalesce(sum(length(embedding)), 0) AS bytes FROM semantic_structured_chunks",
          )
          .get()?.bytes,
      ).toBe(0);
    } finally {
      reopened.close();
    }
  } finally {
    await provider.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});

test("hybrid indexing deletes the unused legacy index", async () => {
  clearSemanticCaches();
  const provider = Bun.serve({
    port: 0,
    async fetch() {
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    createNote(database, "u", "b", "苹果", "苹果 香蕉");
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_ENCODING: "int8",
      XIANGYING_SEMANTIC_MODE: "hybrid",
    };
    const legacy = semanticConfig(env)!;
    const structured = structuredSemanticConfig(legacy);
    for (;;) {
      if (!(await indexOneSemanticNote(database, legacy))) break;
    }
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);
    expect(
      database
        .query<{ count: number }, []>("SELECT count(*) AS count FROM semantic_note_chunks")
        .get()?.count,
    ).toBeGreaterThan(0);

    const stop = startSemanticIndexer(database, env);
    expect(
      database
        .query<{ count: number }, []>("SELECT count(*) AS count FROM semantic_note_chunks")
        .get()?.count,
    ).toBe(0);
    expect(
      database
        .query<{ count: number }, []>(
          "SELECT count(*) AS count FROM app_metadata WHERE key = 'semantic-index-config'",
        )
        .get()?.count,
    ).toBe(0);
    await stop();
  } finally {
    database.close();
    await provider.stop(true);
    clearSemanticCaches();
  }
});
