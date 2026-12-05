import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { indexOneSemanticNote, semanticConfig, semanticSearch } from "../server/semantic-search";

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
    let result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(2);
    while (await indexOneSemanticNote(db, config)) {}
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(0);
    expect(result.notes?.map((note) => note.id)).toEqual([apple, banana]);
    db.query("UPDATE notes SET deleted_at = 1 WHERE id = ?").run(apple);
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.notes?.map((note) => note.id)).toEqual([banana]);
    db.query("UPDATE notes SET version = version + 1 WHERE id = ?").run(banana);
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
