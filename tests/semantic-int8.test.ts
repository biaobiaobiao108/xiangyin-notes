import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import {
  activateStructuredIndex,
  indexOneSemanticNote,
  semanticConfig,
  semanticSearch,
  structuredSemanticConfig,
} from "../server/semantic-search";
import { clearSemanticCaches } from "../server/semantic-cache";
import { quantizeSemanticIndex } from "../scripts/quantize-semantic";

test("int8 search reads quantized structured vectors and caches the query", async () => {
  clearSemanticCaches();
  const requests: string[] = [];
  let failed = false;
  const provider = Bun.serve({
    port: 0,
    async fetch(request) {
      if (failed) return new Response(null, { status: 500 });
      const { input } = (await request.json()) as { input: string };
      requests.push(input);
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
    while (await indexOneSemanticNote(database, legacy)) {}
    while (await indexOneSemanticNote(database, structured)) {}
    expect(activateStructuredIndex(database, structured)).toBe(true);
    const stored = database
      .query<{ q8: number; inv: number | null }, []>(
        "SELECT length(embedding_q8) AS q8, embedding_inv_norm AS inv FROM semantic_structured_chunks",
      )
      .get();
    expect(stored?.q8).toBe(2);
    expect(stored?.inv).toBeGreaterThan(0);

    requests.length = 0;
    const first = await semanticSearch(database, env, "u", { query: "苹果" });
    expect(first.notes?.[0]?.id).toBe(note);
    expect(first.notes?.[0]?.semanticScore).toBeCloseTo(1, 5);
    expect(requests.length).toBe(1);
    const second = await semanticSearch(database, env, "u", { query: "苹果" });
    expect(second.notes?.[0]?.id).toBe(note);
    expect(requests.length).toBe(1);

    clearSemanticCaches();
    failed = true;
    const degraded = await semanticSearch(database, env, "u", { query: "苹果" });
    expect(degraded).toMatchObject({
      degraded: true,
      degradedReason: "embedding_error",
      incomplete: true,
    });
    expect(degraded.notes?.[0]?.id).toBe(note);
    expect(degraded.notes?.[0]?.semanticSnippet).toBeUndefined();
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
    while (await indexOneSemanticNote(database, structured)) {}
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
    } finally {
      reopened.close();
    }
  } finally {
    await provider.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});
