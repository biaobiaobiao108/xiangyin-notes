import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import {
  indexOneSemanticNote,
  semanticConfig,
  semanticIndexProgress,
  semanticSearch,
} from "../server/semantic-search";

test("semantic index respects versions, user scope, trash and model changes", async () => {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = (await request.json()) as { input: string };
      requests.push(body.input);
      const vector = body.input.includes("香蕉") ? [0, 1] : [1, 0];
      return Response.json({ data: [{ index: 0, embedding: vector }] });
    },
  });
  const db = await openDatabase(":memory:");
  const env = { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "example" };
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1), ('v', 'v', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1), ('c', 'v', 'C', 1, 1);`);
    const apple = createNote(db, "u", "b", "苹果", "水果");
    const banana = createNote(db, "u", "b", "香蕉", "黄色水果");
    createNote(db, "v", "c", "私人苹果", "水果");
    const config = semanticConfig(env)!;
    expect(semanticIndexProgress(db, config.hash)).toEqual({ total: 3, ready: 0, pending: 3 });
    let result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(2);
    while (await indexOneSemanticNote(db, config)) {}
    expect(semanticIndexProgress(db, config.hash)).toEqual({ total: 3, ready: 3, pending: 0 });
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(0);
    expect(result.notes?.map((note) => note.id)).toEqual([apple, banana]);
    db.query("UPDATE notes SET deleted_at = 1 WHERE id = ?").run(apple);
    expect(semanticIndexProgress(db, config.hash)).toEqual({ total: 2, ready: 2, pending: 0 });
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.notes?.map((note) => note.id)).toEqual([banana]);
    db.query("UPDATE notes SET version = version + 1 WHERE id = ?").run(banana);
    expect(semanticIndexProgress(db, config.hash)).toEqual({ total: 2, ready: 1, pending: 1 });
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(1);
    expect(result.notes).toEqual([]);
    const changed = await semanticSearch(db, { ...env, XIANGYING_EMBEDDING_MODEL: "other" }, "u", {
      query: "苹果",
    });
    expect(changed.pending).toBe(1);
    expect(requests.length).toBeGreaterThan(3);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("invalid configuration and embedding responses fail explicitly", async () => {
  const db = await openDatabase(":memory:");
  const server = Bun.serve({
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding: [0, 0] }] }),
  });
  try {
    expect(() => semanticConfig({ XIANGYING_EMBEDDING_MODEL: "model" })).toThrow();
    const result = await semanticSearch(
      db,
      { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "m" },
      "u",
      { query: "测试" },
    );
    expect(result.error?.code).toBe("SEMANTIC_PROVIDER_ERROR");
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("configured dimensions are sent for indexing and queries and changes rebuild the index", async () => {
  const requests: Array<{ dimensions?: number }> = [];
  let wrongDimensions = false;
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = (await request.json()) as { dimensions?: number };
      requests.push(body);
      return Response.json({ data: [{ index: 0, embedding: wrongDimensions ? [1] : [1, 0] }] });
    },
  });
  const db = await openDatabase(":memory:");
  const base = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "example",
  };
  const env = { ...base, XIANGYING_EMBEDDING_DIMENSIONS: "2" };
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    createNote(db, "u", "b", "标题", "正文");
    expect(semanticConfig(base)?.hash).not.toBe(semanticConfig(env)?.hash);
    expect(semanticConfig({ ...base, XIANGYING_EMBEDDING_DIMENSIONS: "" })?.hash).toBe(
      semanticConfig(base)?.hash,
    );
    for (const invalid of ["0", "-1", "1.5", "2e3", "16385"]) {
      expect(() => semanticConfig({ ...base, XIANGYING_EMBEDDING_DIMENSIONS: invalid })).toThrow();
    }
    await indexOneSemanticNote(db, semanticConfig(env)!);
    const result = await semanticSearch(db, env, "u", { query: "内容" });
    expect(result.notes).toHaveLength(1);
    expect(requests.map((request) => request.dimensions)).toEqual([2, 2]);
    const changed = await semanticSearch(db, base, "u", { query: "内容" });
    expect(changed.pending).toBe(1);
    expect(requests.at(-1)?.dimensions).toBeUndefined();
    wrongDimensions = true;
    const mismatch = await semanticSearch(db, env, "u", { query: "内容" });
    expect(mismatch.error?.code).toBe("SEMANTIC_PROVIDER_ERROR");
    await expect(
      indexOneSemanticNote(db, semanticConfig({ ...env, XIANGYING_EMBEDDING_DIMENSIONS: "3" })!),
    ).rejects.toThrow();
  } finally {
    db.close();
    await server.stop(true);
  }
});
