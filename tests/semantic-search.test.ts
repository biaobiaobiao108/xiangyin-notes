import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rebuildSemanticIndex } from "../server/semantic-rebuild";
import { passageTerms, removeQueryEcho } from "../server/semantic-hybrid";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import {
  activateStructuredIndex,
  clearStructuredSemanticIndex,
  semanticIndexProgress,
} from "../server/semantic-index-store";
import { indexOneSemanticNote, startSemanticIndexer } from "../server/semantic-indexer";
import { isShortKeywordQuery } from "../server/semantic-search-structured";
import {
  SEMANTIC_INDEX_VECTOR_SIZE_KEY,
  semanticConfig,
  structuredSemanticConfig,
} from "../server/semantic-config";
import { semanticSearch } from "../server/semantic-search";
import { embed } from "../server/semantic-embedding";
import { formatWikiLink } from "../shared/wiki-links";
import {
  checkSemanticSearchRateLimit,
  SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS,
} from "../server/semantic-rate-limit";

test("short keyword queries are distinguished from questions", () => {
  expect(isShortKeywordQuery("阿诺打人")).toBe(true);
  expect(isShortKeywordQuery("备份数据库")).toBe(true);
  expect(isShortKeywordQuery("怎么备份数据库")).toBe(false);
  expect(isShortKeywordQuery("阿诺打人？")).toBe(false);
  expect(isShortKeywordQuery("阿诺没打人")).toBe(false);
  expect(isShortKeywordQuery("backup")).toBe(false);
});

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
    expect(semanticIndexProgress(db, config.hash)).toEqual({
      total: 3,
      ready: 0,
      pending: 3,
      failed: 0,
    });
    let result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(2);
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }
    expect(semanticIndexProgress(db, config.hash)).toEqual({
      total: 3,
      ready: 3,
      pending: 0,
      failed: 0,
    });
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.pending).toBe(0);
    expect(result.notes?.map((note) => note.id)).toEqual([apple]);
    const unfiltered = await semanticSearch(
      db,
      { ...env, XIANGYING_EMBEDDING_MIN_SCORE: "0" },
      "u",
      { query: "苹果" },
    );
    expect(unfiltered.notes?.map((note) => note.id)).toEqual([apple, banana]);
    expect(semanticConfig(env)?.hash).toBe(
      semanticConfig({ ...env, XIANGYING_EMBEDDING_MIN_SCORE: "0" })?.hash,
    );
    expect(semanticConfig(env)?.hash).toBe(
      semanticConfig({ ...env, XIANGYING_EMBEDDING_QUERY_PREFIX: "query: " })?.hash,
    );
    const prefixed = await semanticSearch(
      db,
      { ...env, XIANGYING_EMBEDDING_QUERY_PREFIX: "query: " },
      "u",
      { query: "苹果" },
    );
    expect(prefixed.pending).toBe(0);
    expect(prefixed.notes?.map((note) => note.id)).toEqual([apple]);
    expect(requests.at(-1)).toBe("query: 苹果");
    for (const invalid of ["NaN", "Infinity", "-1.1", "1.1", "invalid"]) {
      expect(() => semanticConfig({ ...env, XIANGYING_EMBEDDING_MIN_SCORE: invalid })).toThrow();
    }
    db.query("UPDATE notes SET deleted_at = 1 WHERE id = ?").run(apple);
    expect(semanticIndexProgress(db, config.hash)).toEqual({
      total: 2,
      ready: 2,
      pending: 0,
      failed: 0,
    });
    result = await semanticSearch(db, env, "u", { query: "苹果" });
    expect(result.notes).toEqual([]);
    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      "新的正文",
      banana,
    );
    expect(semanticIndexProgress(db, config.hash)).toEqual({
      total: 2,
      ready: 1,
      pending: 1,
      failed: 0,
    });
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
    expect(() =>
      semanticConfig({
        XIANGYING_EMBEDDING_URL: "http://example.com/v1/embeddings",
        XIANGYING_EMBEDDING_MODEL: "m",
      }),
    ).toThrow("HTTPS");
    for (const maxScanChunks of ["999", "5000001", "1.5"]) {
      expect(() =>
        semanticConfig({
          XIANGYING_EMBEDDING_URL: "http://127.0.0.1:1",
          XIANGYING_EMBEDDING_MODEL: "m",
          XIANGYING_EMBEDDING_MAX_SCAN_CHUNKS: maxScanChunks,
        }),
      ).toThrow("扫描片段上限");
    }
    expect(() =>
      semanticConfig({
        XIANGYING_EMBEDDING_URL: "http://127.0.0.1:1",
        XIANGYING_EMBEDDING_MODEL: "m",
        XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
        XIANGYING_EMBEDDING_QUERY_PREFIX: "x".repeat(65),
      }),
    ).toThrow("查询前缀");
    const result = await semanticSearch(
      db,
      { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "m" },
      "u",
      { query: "测试" },
    );
    expect(result).toMatchObject({ error: { code: "SEMANTIC_PROVIDER_ERROR" } });
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("embedding endpoint redirects are rejected instead of followed", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/redirect") return Response.redirect(new URL("/embeddings", url), 302);
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  try {
    const redirected = semanticConfig({
      XIANGYING_EMBEDDING_URL: new URL("redirect", server.url).href,
      XIANGYING_EMBEDDING_MODEL: "m",
    })!;
    await expect(embed(redirected, "测试")).rejects.toThrow("嵌入端点网络错误");
    const direct = semanticConfig({
      XIANGYING_EMBEDDING_URL: new URL("embeddings", server.url).href,
      XIANGYING_EMBEDDING_MODEL: "m",
    })!;
    expect(await embed(direct, "测试")).toEqual([Float32Array.of(1, 0)]);
  } finally {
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
    XIANGYING_EMBEDDING_QUERY_CACHE: "0",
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
    expect(mismatch).toMatchObject({ error: { code: "SEMANTIC_PROVIDER_ERROR" } });
    await expect(
      indexOneSemanticNote(db, semanticConfig({ ...env, XIANGYING_EMBEDDING_DIMENSIONS: "3" })!),
    ).rejects.toThrow();
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("requeues incompatible vectors when the provider changes its default dimensions", async () => {
  let embedding = [1, 0];
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { input } = (await request.json()) as { input: string };
      requests.push(input);
      return Response.json({ data: [{ index: 0, embedding }] });
    },
  });
  const db = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
    XIANGYING_EMBEDDING_CHUNK_STRATEGY: "paragraph",
    XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
    XIANGYING_EMBEDDING_CONCURRENCY: "1",
    XIANGYING_EMBEDDING_QUERY_CACHE: "0",
  };
  const config = semanticConfig(env)!;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const unchanged = "A".repeat(59);
    const edited = createNote(db, "u", "b", "标题", unchanged + "\n\n" + "B".repeat(59));
    const untouched = createNote(db, "u", "b", "其他", "旧索引");
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }

    embedding = [1, 0, 0];
    const newChunk = "C".repeat(59);
    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      unchanged + "\n\n" + newChunk,
      edited,
    );
    requests.length = 0;
    expect(await indexOneSemanticNote(db, config)).toBe(true);
    expect(semanticIndexProgress(db, config.hash).pending).toBe(1);
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }
    expect(requests.filter((text) => text.includes(newChunk)).length).toBeGreaterThan(0);
    expect(requests.some((text) => text.includes(unchanged))).toBe(true);
    const ready = await semanticSearch(db, env, "u", { query: "查询" });
    expect(ready.notes?.map((note) => note.id).sort()).toEqual([edited, untouched].sort());

    db.query("UPDATE notes SET title = ?, version = version + 1 WHERE id = ?").run(
      "新标题",
      untouched,
    );
    const delayedResponse = Promise.withResolvers<Float32Array[]>();
    const oldJob = indexOneSemanticNote(db, config, new Set(), () => delayedResponse.promise);
    embedding = [1, 0, 0, 0];
    const rebuilding = await semanticSearch(db, env, "u", { query: "查询" });
    delayedResponse.resolve([Float32Array.of(1, 0, 0)]);
    await oldJob;
    expect(rebuilding).toMatchObject({ notes: [], pending: 1, incomplete: true });
    expect(semanticIndexProgress(db, config.hash).pending).toBe(0);
    const firstAnomalousQuery = await semanticSearch(db, env, "u", { query: "查询" });
    expect(firstAnomalousQuery).toMatchObject({ notes: [], pending: 0, incomplete: true });
    const accepted = await semanticSearch(db, env, "u", { query: "查询" });
    expect(accepted.pending).toBe(2);
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }
    const rebuilt = await semanticSearch(db, env, "u", { query: "查询" });
    expect(rebuilt).toMatchObject({ total: 2, pending: 0, incomplete: false });
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("cached query vectors do not revert a completed dimension migration", async () => {
  let embedding = [1, 0];
  let queryRequests = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { input } = (await request.json()) as { input: string };
      if (input.includes("查询")) queryRequests++;
      return Response.json({ data: [{ index: 0, embedding }] });
    },
  });
  const db = await openDatabase(":memory:");
  // 刻意保留默认查询缓存（线上配置），不设 XIANGYING_EMBEDDING_QUERY_CACHE=0。
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
    XIANGYING_EMBEDDING_CHUNK_STRATEGY: "paragraph",
    XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
    XIANGYING_EMBEDDING_CONCURRENCY: "1",
  };
  const config = semanticConfig(env)!;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const first = createNote(db, "u", "b", "第一篇", "甲".repeat(59));
    const second = createNote(db, "u", "b", "第二篇", "乙".repeat(59));
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }
    const warm = await semanticSearch(db, env, "u", { query: "查询" });
    expect(warm).toMatchObject({ total: 2, pending: 0, incomplete: false });
    expect(queryRequests).toBe(1);

    embedding = [1, 0, 0];
    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      "丙".repeat(59),
      first,
    );
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }
    expect(semanticIndexProgress(db, config.hash).pending).toBe(0);

    // 迁移后的热查询必须重新取向量并命中新索引，不能把旧缓存计作新维度证据。
    const migrated = await semanticSearch(db, env, "u", { query: "查询" });
    expect(migrated).toMatchObject({ total: 2, pending: 0, incomplete: false });
    expect(migrated.notes?.map((entry) => entry.id).sort()).toEqual([first, second].sort());
    expect(queryRequests).toBe(2);
    const repeated = await semanticSearch(db, env, "u", { query: "查询" });
    expect(repeated).toMatchObject({ total: 2, pending: 0, incomplete: false });
    expect(queryRequests).toBe(2);
    expect(semanticIndexProgress(db, config.hash).pending).toBe(0);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("cancelling one waiter does not cancel a shared query embedding", async () => {
  let releaseEmbed!: () => void;
  const gate = new Promise<void>((done) => {
    releaseEmbed = done;
  });
  let embedCalls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { input } = (await request.json()) as { input: string };
      embedCalls++;
      if (input.includes("慢查询")) await gate;
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const db = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
  };
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const note = createNote(db, "u", "b", "目标笔记", "正文内容");
    for (;;) {
      if (!(await indexOneSemanticNote(db, semanticConfig(env)!))) break;
    }

    const controller = new AbortController();
    const cancelled = semanticSearch(db, env, "u", {
      query: "慢查询",
      signal: controller.signal,
    });
    const waiting = semanticSearch(db, env, "u", { query: "慢查询" });
    await Bun.sleep(30);
    controller.abort();
    await expect(cancelled).resolves.toMatchObject({
      error: { code: "SEMANTIC_SEARCH_CANCELLED" },
    });
    releaseEmbed();
    const result = await waiting;
    expect(result.notes?.map((entry) => entry.id)).toContain(note);
    // 两个等待者共享同一次供应商请求（含索引外的查询请求）。
    expect(embedCalls).toBeLessThanOrEqual(2);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("semantic minimum score of one accepts identical embeddings", async () => {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { input } = (await request.json()) as { input: string };
      return Response.json({
        data: [{ index: 0, embedding: input.includes("接近") ? [1, 1.001] : [1, 1] }],
      });
    },
  });
  const db = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
    XIANGYING_EMBEDDING_MIN_SCORE: "1",
  };
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const exact = createNote(db, "u", "b", "完全匹配", "正文");
    createNote(db, "u", "b", "接近", "正文");
    for (;;) {
      if (!(await indexOneSemanticNote(db, semanticConfig(env)!))) break;
    }
    const result = await semanticSearch(db, env, "u", { query: "查询" });
    expect(result.notes?.map(({ id, semanticScore }) => [id, semanticScore])).toEqual([[exact, 1]]);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("reuses unchanged chunks and resumes successful chunks after a failure", async () => {
  const requests: string[] = [];
  let fail = true;
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = (await request.json()) as { input: string };
      requests.push(body.input);
      if (fail && body.input.includes("B")) return new Response("secret", { status: 429 });
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const db = await openDatabase(":memory:");
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "A".repeat(100) + "B".repeat(100));
    const config = semanticConfig({
      XIANGYING_EMBEDDING_URL: String(server.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
      XIANGYING_EMBEDDING_CONCURRENCY: "1",
    })!;
    await expect(indexOneSemanticNote(db, config)).rejects.toThrow("HTTP 429");
    const successful = [...requests.filter((text) => !text.includes("B"))];
    expect(successful.length).toBeGreaterThan(0);
    fail = false;
    requests.length = 0;
    await indexOneSemanticNote(db, config);
    expect(requests.some((text) => successful.includes(text))).toBe(false);
    requests.length = 0;
    db.query("UPDATE notes SET is_favorite = 1, version = version + 1 WHERE id = ?").run(id);
    await indexOneSemanticNote(db, config);
    expect(requests).toHaveLength(0);
    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      "A".repeat(100) + "C".repeat(100),
      id,
    );
    await indexOneSemanticNote(db, config);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.some((text) => successful.includes(text))).toBe(false);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("indexes chunks concurrently within the configured limit", async () => {
  let active = 0;
  let maximum = 0;
  const server = Bun.serve({
    port: 0,
    fetch: async () => {
      active++;
      maximum = Math.max(active, maximum);
      await Bun.sleep(15);
      active--;
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const db = await openDatabase(":memory:");
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    createNote(
      db,
      "u",
      "b",
      "标题",
      Array.from({ length: 400 }, (_, i) => String.fromCharCode(65 + (i % 26))).join(""),
    );
    const config = semanticConfig({
      XIANGYING_EMBEDDING_URL: String(server.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
      XIANGYING_EMBEDDING_CONCURRENCY: "3",
    })!;
    await indexOneSemanticNote(db, config);
    expect(maximum).toBe(3);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("paragraph batches preserve boundaries and map vectors by the provider index", async () => {
  const requests: (string | string[])[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { input } = (await request.json()) as { input: string | string[] };
      requests.push(input);
      const texts = typeof input === "string" ? [input] : input;
      return Response.json({
        data: texts
          .map((text, index) => ({
            index,
            embedding: text.includes("梨") ? [0, 1] : [1, 0],
          }))
          .reverse(),
      });
    },
  });
  const db = await openDatabase(":memory:");
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const first = "苹果".repeat(20);
    const second = "梨".repeat(40);
    const id = createNote(db, "u", "b", "标题", `${first}\n\n${second}`);
    const env = {
      XIANGYING_EMBEDDING_URL: String(server.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
      XIANGYING_EMBEDDING_CHUNK_STRATEGY: "paragraph",
      XIANGYING_EMBEDDING_BATCH_SIZE: "2",
    };
    const config = semanticConfig(env)!;
    expect(config.hash).not.toBe(
      semanticConfig({
        ...env,
        XIANGYING_EMBEDDING_CHUNK_STRATEGY: "fixed",
      })?.hash,
    );
    await indexOneSemanticNote(db, config);
    expect(requests).toEqual([[`标题\n${first}`, `标题\n${second}`]]);
    db.exec(
      "INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('other', 'u', 'Other', 1, 1);",
    );
    createNote(db, "u", "other", "未索引", "筛选外笔记");
    const result = await semanticSearch(db, env, "u", { query: "梨", notebookId: "b" });
    expect(result.notes?.[0]).toMatchObject({
      id,
      semanticSnippet: second,
      semanticPosition: 0.5,
    });
    // 进度统计只算筛选范围内的笔记。
    expect(result.pending).toBe(0);
    const unscoped = await semanticSearch(db, env, "u", { query: "梨" });
    expect(unscoped.pending).toBeGreaterThan(0);
    const hidden = await semanticSearch(db, env, "u", { query: "梨", view: "favorites" });
    expect(hidden.notes).toEqual([]);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("a migrated index remains searchable and queued edits survive reopening", async () => {
  const dir = await mkdtemp(join(tmpdir(), "semantic-jobs-"));
  const path = join(dir, "notes.sqlite");
  const server = Bun.serve({
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  const env = { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "m" };
  const config = semanticConfig(env)!;
  let db = await openDatabase(path, { currentSchemaVersion: 16 });
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = crypto.randomUUID();
    db.query(
      "INSERT INTO notes(id,user_id,notebook_id,title,content_markdown,created_at,updated_at) VALUES(?,'u','b',?,?,1,1)",
    ).run(id, "标题", "旧正文");
    db.query("UPDATE notes SET version = 5 WHERE id = ?").run(id);
    db.query("INSERT INTO semantic_note_index VALUES (?, 5, ?)").run(id, config.hash);
    db.query("INSERT INTO semantic_note_chunks VALUES (?, 0, ?, ?)").run(
      id,
      "标题\n旧正文",
      new Uint8Array(Float32Array.of(1, 0).buffer),
    );
    db.close();
    db = await openDatabase(path);
    db.query("UPDATE notes SET is_favorite = 1, version = 6 WHERE id = ?").run(id);
    const original = await semanticSearch(db, env, "u", { query: "旧正文", view: "favorites" });
    expect(original.notes?.[0]?.semanticSnippet).toBe("旧正文");
    expect(await indexOneSemanticNote(db, config)).toBe(false);

    db.query("UPDATE notes SET content_markdown = ?, version = 7 WHERE id = ?").run("新正文", id);
    db.close();
    db = await openDatabase(path);
    const pending = await semanticSearch(db, env, "u", { query: "新正文" });
    expect(pending).toMatchObject({ notes: [], pending: 1 });
    expect(await indexOneSemanticNote(db, config)).toBe(true);
    const updated = await semanticSearch(db, env, "u", { query: "新正文" });
    expect(updated.notes?.[0]?.semanticSnippet).toBe("新正文");
    expect(updated.pending).toBe(0);
  } finally {
    db.close();
    await server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});

test("the indexer persists a provider retry deadline", async () => {
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    fetch: () => {
      requests++;
      return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
    },
  });
  const db = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
    XIANGYING_EMBEDDING_CONCURRENCY: "1",
  };
  let stop: (() => Promise<void>) | undefined;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "正文");
    const read = db.query<{ available_at: number }, [string]>(
      "SELECT available_at FROM semantic_index_jobs WHERE note_id = ?",
    );
    const startedAt = Date.now();
    stop = startSemanticIndexer(db, env);
    while (Date.now() - startedAt < 1000 && (read.get(id)?.available_at ?? 0) <= 1)
      await Bun.sleep(5);
    expect(read.get(id)?.available_at).toBeGreaterThanOrEqual(startedAt + 120_000);
    await stop();
    stop = startSemanticIndexer(db, env);
    await stop();
    expect(requests).toBe(1);
  } finally {
    await stop?.();
    db.close();
    await server.stop(true);
  }
});

test("stopping aborts the current request and retains completed chunks for resuming", async () => {
  const seenSecondRequest = Promise.withResolvers<void>();
  const releaseSecondRequest = Promise.withResolvers<void>();
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { input } = (await request.json()) as { input: string };
      requests.push(input);
      if (requests.length === 2) {
        seenSecondRequest.resolve();
        await releaseSecondRequest.promise;
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const db = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
    XIANGYING_EMBEDDING_CHUNK_STRATEGY: "paragraph",
    XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
    XIANGYING_EMBEDDING_CONCURRENCY: "1",
  };
  const config = semanticConfig(env)!;
  let stop: (() => Promise<void>) | undefined;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const parts = ["A", "B", "C"].map((part) => part.repeat(59));
    createNote(db, "u", "b", "标题", parts.join("\n\n"));
    stop = startSemanticIndexer(db, env);
    await seenSecondRequest.promise;
    await stop();
    expect(requests).toEqual(parts.slice(0, 2).map((part) => "标题\n" + part));
    expect(semanticIndexProgress(db, config.hash).pending).toBe(1);

    releaseSecondRequest.resolve();
    requests.length = 0;
    expect(await indexOneSemanticNote(db, config)).toBe(true);
    expect(requests).toEqual(parts.slice(1).map((part) => "标题\n" + part));
    expect(semanticIndexProgress(db, config.hash).pending).toBe(0);
  } finally {
    releaseSecondRequest.resolve();
    await stop?.();
    db.close();
    await server.stop(true);
  }
});

test("a newer edit stays queued when an older embedding finishes", async () => {
  const db = await openDatabase(":memory:");
  const config = semanticConfig({
    XIANGYING_EMBEDDING_URL: "http://localhost",
    XIANGYING_EMBEDDING_MODEL: "m",
  })!;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "旧正文");
    const { promise, resolve } = Promise.withResolvers<Float32Array[]>();
    const indexing = indexOneSemanticNote(db, config, new Set(), () => promise);
    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      "新正文",
      id,
    );
    resolve([Float32Array.of(1, 0)]);
    await indexing;
    expect(semanticIndexProgress(db, config.hash).pending).toBe(1);
    let embedded: string | string[] = "";
    await indexOneSemanticNote(db, config, new Set(), async (input) => {
      embedded = input;
      return [Float32Array.of(1, 0)];
    });
    expect(embedded).toBe("标题\n新正文");
    expect(semanticIndexProgress(db, config.hash).pending).toBe(0);
  } finally {
    db.close();
  }
});

test("semantic chunks include live wiki titles, image alt text and visible HTML", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  const db = await openDatabase(":memory:");
  const env = { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "m" };
  const config = semanticConfig(env)!;
  const inputs: string[] = [];
  const embed = async (input: string | string[]) => {
    inputs.push(...(Array.isArray(input) ? input : [input]));
    return [Float32Array.of(1, 0)];
  };
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const target = createNote(db, "u", "b", "项目计划", "目标正文");
    createNote(
      db,
      "u",
      "b",
      "来源",
      `参考 ${formatWikiLink(target, "项目计划")} 和后续步骤\n\n![架构图](x.png)\n\n<div>可见文本</div>`,
    );
    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
    }
    const initial = inputs.find((input) => input.includes("和后续步骤"));
    expect(initial).toContain("项目计划");
    expect(initial).toContain("架构图");
    expect(initial).toContain("可见文本");
    expect(initial).not.toContain("<div>");

    db.query("UPDATE notes SET title = ?, version = version + 1 WHERE id = ?").run(
      "新计划",
      target,
    );
    inputs.length = 0;
    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
    }
    const renamed = inputs.find((input) => input.includes("和后续步骤"));
    expect(renamed).toContain("新计划");
    expect(renamed).not.toContain("项目计划");
    expect(semanticIndexProgress(db, config.hash)).toMatchObject({ ready: 2, pending: 0 });
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("renaming a linked target invalidates an in-flight source embedding", async () => {
  const db = await openDatabase(":memory:");
  const config = semanticConfig({
    XIANGYING_EMBEDDING_URL: "http://localhost",
    XIANGYING_EMBEDDING_MODEL: "m",
  })!;
  const embed = async () => [Float32Array.of(1, 0)];
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const target = createNote(db, "u", "b", "旧目标", "目标正文");
    const source = createNote(db, "u", "b", "来源", `参考 ${formatWikiLink(target)} 旧内容`);
    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
    }

    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      `参考 ${formatWikiLink(target)} 新内容`,
      source,
    );
    const sourceRevision = db
      .query<{ semantic_revision: number }, [string]>(
        "SELECT semantic_revision FROM notes WHERE id = ?",
      )
      .get(source)!.semantic_revision;
    const release = Promise.withResolvers<Float32Array[]>();
    const started = Promise.withResolvers<void>();
    const oldJob = indexOneSemanticNote(db, config, new Set(), async () => {
      started.resolve();
      return await release.promise;
    });
    await started.promise;

    db.query("UPDATE notes SET title = ?, version = version + 1 WHERE id = ?").run(
      "新目标",
      target,
    );
    expect(
      db
        .query<{ semantic_revision: number }, [string]>(
          "SELECT semantic_revision FROM notes WHERE id = ?",
        )
        .get(source)?.semantic_revision,
    ).toBe(sourceRevision + 1);

    release.resolve([Float32Array.of(1, 0)]);
    await oldJob;
    expect(
      db
        .query("SELECT 1 FROM semantic_note_index WHERE note_id = ? AND version = ?")
        .get(source, sourceRevision),
    ).toBeNull();
    expect(
      db.query("SELECT 1 FROM semantic_index_jobs WHERE note_id = ?").get(source),
    ).toBeTruthy();

    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
    }
    const chunks = db
      .query<{ text: string }, [string]>(
        "SELECT text FROM semantic_note_chunks WHERE note_id = ? ORDER BY ordinal",
      )
      .all(source)
      .map((chunk) => chunk.text)
      .join("\n");
    expect(chunks).toContain("新目标");
    expect(chunks).not.toContain("旧目标");
    expect(semanticIndexProgress(db, config.hash)).toMatchObject({ ready: 2, pending: 0 });
  } finally {
    db.close();
  }
});

test("invalid vector metadata is repaired instead of stalling the index", async () => {
  const db = await openDatabase(":memory:");
  const config = semanticConfig({
    XIANGYING_EMBEDDING_URL: "http://localhost",
    XIANGYING_EMBEDDING_MODEL: "m",
  })!;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "旧正文");
    const embed = async () => [Float32Array.of(1, 0)];
    await indexOneSemanticNote(db, config, new Set(), embed);
    db.query("UPDATE app_metadata SET value = 'abc' WHERE key = ?").run(
      SEMANTIC_INDEX_VECTOR_SIZE_KEY,
    );
    db.query("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?").run(
      "新正文",
      id,
    );
    expect(await indexOneSemanticNote(db, config, new Set(), embed)).toBe(true);
    expect(semanticIndexProgress(db, config.hash)).toMatchObject({ ready: 1, pending: 0 });
  } finally {
    db.close();
  }
});

test("one anomalous embedding size does not rebuild the index", async () => {
  let embedding = [1, 0];
  const server = Bun.serve({
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding }] }),
  });
  const db = await openDatabase(":memory:");
  const env = { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "m" };
  const config = semanticConfig(env)!;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    createNote(db, "u", "b", "标题", "正文");
    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), async () => [Float32Array.of(1, 0)])))
        break;
    }
    embedding = [1, 0, 0];
    const anomalous = await semanticSearch(db, env, "u", { query: "查询" });
    expect(anomalous).toMatchObject({ notes: [], pending: 0, incomplete: true, truncated: false });
    expect(semanticIndexProgress(db, config.hash).pending).toBe(0);
    const confirmed = await semanticSearch(db, env, "u", { query: "查询" });
    expect(confirmed).toMatchObject({ notes: [], pending: 1, incomplete: true });
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("permanently failing notes are marked failed and retried after restart", async () => {
  let failing = true;
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      failing
        ? new Response(null, { status: 400 })
        : Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  const db = await openDatabase(":memory:");
  const env = { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "m" };
  const config = semanticConfig(env)!;
  let stop: (() => Promise<void>) | undefined;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "正文");
    stop = startSemanticIndexer(db, env);
    const startedAt = Date.now();
    let job: { failed_at: number | null } | null | undefined;
    while (Date.now() - startedAt < 2_000) {
      job = db
        .query<{ failed_at: number | null }, [string]>(
          "SELECT failed_at FROM semantic_index_jobs WHERE note_id = ?",
        )
        .get(id);
      if (job?.failed_at) break;
      await Bun.sleep(5);
    }
    expect(job?.failed_at).toBeNumber();
    await stop();
    expect(semanticIndexProgress(db, config.hash)).toMatchObject({ failed: 1 });

    failing = false;
    stop = startSemanticIndexer(db, env);
    const retryStartedAt = Date.now();
    while (Date.now() - retryStartedAt < 2_000) {
      if (semanticIndexProgress(db, config.hash).ready === 1) break;
      await Bun.sleep(5);
    }
    expect(semanticIndexProgress(db, config.hash)).toMatchObject({ ready: 1, failed: 0 });
  } finally {
    await stop?.();
    db.close();
    await server.stop(true);
  }
});

test("semantic search stops at the configured scan limit and marks results incomplete", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  const db = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(server.url),
    XIANGYING_EMBEDDING_MODEL: "m",
    XIANGYING_EMBEDDING_MAX_SCAN_CHUNKS: "1000",
  };
  const config = semanticConfig(env)!;
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "正文");
    db.query("INSERT INTO semantic_note_index VALUES (?, 1, ?)").run(id, config.hash);
    const insert = db.query(
      "INSERT INTO semantic_note_chunks (note_id, ordinal, text, embedding) VALUES (?, ?, ?, ?)",
    );
    const vector = new Uint8Array(Float32Array.of(1, 0).buffer);
    const write = db.transaction(() => {
      for (let ordinal = 0; ordinal < 1_200; ordinal++)
        insert.run(id, ordinal, `片段 ${ordinal}`, vector);
    });
    write();
    const result = await semanticSearch(db, env, "u", { query: "查询" });
    expect(result).toMatchObject({ truncated: true, incomplete: true, pending: 0 });
    expect(result.total).toBe(1);
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("rebuild clears semantic data without changing notes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "semantic-rebuild-"));
  const path = join(dir, "notes.sqlite");
  try {
    const db = await openDatabase(path);
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(db, "u", "b", "标题", "正文");
    db.query("INSERT INTO semantic_note_index VALUES (?, 1, 'config')").run(id);
    db.query("INSERT INTO semantic_note_chunks VALUES (?, 0, '正文', X'00000000')").run(id);
    db.query("INSERT INTO semantic_pending_chunks VALUES (?, 'config', '正文', X'00000000')").run(
      id,
    );
    db.close();
    await rebuildSemanticIndex(path);
    const reopened = await openDatabase(path);
    try {
      expect(reopened.query("SELECT count(*) AS count FROM notes").get()).toEqual({ count: 1 });
      for (const table of [
        "semantic_note_index",
        "semantic_note_chunks",
        "semantic_pending_chunks",
      ]) {
        expect(reopened.query(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({
          count: 0,
        });
      }
    } finally {
      reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("semantic search returns at most the ten best matching notes", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = (await request.json()) as { input: string };
      const index = Number(body.input.match(/笔记(\d+)/)?.[1] ?? 12);
      return Response.json({ data: [{ index: 0, embedding: [index + 1, 1] }] });
    },
  });
  const db = await openDatabase(":memory:");
  const env = { XIANGYING_EMBEDDING_URL: String(server.url), XIANGYING_EMBEDDING_MODEL: "test" };
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    for (let index = 0; index < 12; index++) createNote(db, "u", "b", `笔记${index}`, "内容");
    for (;;) {
      if (!(await indexOneSemanticNote(db, semanticConfig(env)!))) break;
    }
    const result = await semanticSearch(db, env, "u", { query: "查询" });
    expect(result.notes).toHaveLength(10);
    expect(result.total).toBe(12);
    expect(result.incomplete).toBe(false);
    expect(result.notes?.map((note) => note.title)).toEqual(
      Array.from({ length: 10 }, (_, index) => `笔记${11 - index}`),
    );
    expect((await semanticSearch(db, env, "u", { query: "查询", limit: 3 })).notes).toHaveLength(3);
    expect((await semanticSearch(db, env, "u", { query: "查询", limit: 100 })).notes).toHaveLength(
      10,
    );
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("long titles are fitted into the chunk prefix instead of blocking indexing", async () => {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = (await request.json()) as { input: string };
      requests.push(body.input);
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const db = await openDatabase(":memory:");
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const title = "长标题".repeat(50);
    const id = createNote(db, "u", "b", title, "正文".repeat(100));
    const env = {
      XIANGYING_EMBEDDING_URL: String(server.url),
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
    };
    const config = semanticConfig(env)!;
    expect(await indexOneSemanticNote(db, config)).toBe(true);
    expect(requests.length).toBeGreaterThan(1);
    const result = await semanticSearch(db, env, "u", { query: "正文" });
    expect(result.notes?.[0]?.id).toBe(id);
    expect(result.notes?.[0]?.semanticSnippet?.startsWith("正文")).toBe(true);
    expect(() =>
      semanticConfig({
        XIANGYING_EMBEDDING_URL: String(server.url),
        XIANGYING_EMBEDDING_MODEL: "m",
        XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
        XIANGYING_EMBEDDING_DOCUMENT_PREFIX: "x".repeat(62),
      }),
    ).toThrow("文档前缀过长");
  } finally {
    db.close();
    await server.stop(true);
  }
});

test("semantic search rate limits are scoped to the user and reset by window", async () => {
  const db = await openDatabase(":memory:");
  try {
    for (let index = 0; index < SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS; index++)
      expect(checkSemanticSearchRateLimit(db, "u", 1000)).toBeNull();
    expect(checkSemanticSearchRateLimit(db, "u", 1000)).toEqual({ retryAfter: 60 });
    expect(checkSemanticSearchRateLimit(db, "v", 1000)).toBeNull();
    expect(checkSemanticSearchRateLimit(db, "u", 1060)).toBeNull();
  } finally {
    db.close();
  }
});

test("nearby semantic chunks improve the citation without changing the result score", async () => {
  let requests = 0;
  const provider = Bun.serve({
    port: 0,
    fetch() {
      requests++;
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, is_system, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1, 1);`);
    const id = createNote(
      database,
      "u",
      "b",
      "素材整理",
      [
        "## 授权",
        "授权前须发书面申请。".repeat(4),
        "",
        "## 经过",
        "骑手自费另买一份炸鸡送给顾客。".repeat(3),
      ].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "example",
      XIANGYING_EMBEDDING_CHUNK_SIZE: "64",
      XIANGYING_EMBEDDING_CHUNK_STRATEGY: "paragraph",
    };
    const config = semanticConfig(env)!;
    await indexOneSemanticNote(database, config, new Set(), async (part) => {
      const text = typeof part === "string" ? part : part[0];
      const score = text.includes("骑手") ? 0.98 : 1;
      return [Float32Array.of(score, Math.sqrt(1 - score ** 2))];
    });
    const result = await semanticSearch(database, env, "u", { query: "骑手为什么去买炸鸡" });
    expect(result.notes).toHaveLength(1);
    expect(result.notes?.[0]).toMatchObject({
      id,
      semanticScore: 1,
      semanticEvidenceType: "related",
      semanticEvidence: {
        version: 1,
        anchor: { kind: "text" },
      },
    });
    expect(result.notes?.[0]).not.toHaveProperty("direct");
    expect(result.notes?.[0]).not.toHaveProperty("kind");
    expect(result.notes?.[0]).not.toHaveProperty("codeText");
    expect(result.notes?.[0]).not.toHaveProperty("codeLanguage");
    expect(result.notes?.[0]?.semanticSnippet).toContain("骑手自费另买一份炸鸡送给顾客。");
    expect(requests).toBe(1);

    const baseline = await semanticSearch(database, env, "u", {
      query: "素材授权须知",
      view: "inbox",
    });
    expect(baseline.notes?.[0]?.semanticSnippet).toContain("授权前须发书面申请");
    expect(baseline.notes?.[0]?.semanticScore).toBe(1);
    expect(requests).toBe(2);

    database
      .query("UPDATE semantic_note_chunks SET text = ? WHERE note_id = ? AND ordinal = 0")
      .run("不匹配", id);
    const mismatch = await semanticSearch(database, env, "u", { query: "素材授权须知" });
    expect(mismatch.notes?.[0]?.semanticSnippet).toBeUndefined();
    expect(mismatch.notes?.[0]?.semanticEvidence).toEqual({ version: 1 });
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("semantic evidence shortlists use the final best score instead of scan order", async () => {
  const provider = Bun.serve({
    port: 0,
    fetch() {
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  const env = {
    XIANGYING_EMBEDDING_URL: String(provider.url),
    XIANGYING_EMBEDDING_MODEL: "example",
    XIANGYING_EMBEDDING_CHUNK_SIZE: "128",
    XIANGYING_EMBEDDING_CHUNK_STRATEGY: "paragraph",
  };
  const config = semanticConfig(env)!;
  const low = "低苹果" + "甲".repeat(72);
  const high = "高香蕉" + "乙".repeat(72);
  const embed = async (input: string | string[]) =>
    (Array.isArray(input) ? input : [input]).map((part) => {
      const score = part.includes("低苹果") ? 0.49 : 0.52;
      return Float32Array.of(score, Math.sqrt(1 - score ** 2));
    });
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const lowFirst = createNote(database, "u", "b", "低分在前", `${low}\n\n${high}`);
    const highFirst = createNote(database, "u", "b", "高分在前", `${high}\n\n${low}`);
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }

    const result = await semanticSearch(database, env, "u", { query: "苹果" });
    const snippets = new Map(
      result.notes?.map((note) => [note.id, note.semanticSnippet] as const) ?? [],
    );
    expect(snippets.get(lowFirst)).toContain("低苹果");
    expect(snippets.get(highFirst)).toContain("低苹果");
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("reranking masks repeated question lines while retaining the answer", () => {
  const strip = removeQueryEcho("How do I rotate the API key?");
  expect(strip("How do I rotate the API key?\nRun keys rotate.")).toBe("Run keys rotate.");
  expect(strip("Manual\n“How do I rotate the API key?”\nRun keys rotate.")).toBe(
    "Manual\n\nRun keys rotate.",
  );
  expect(strip("How do I rotate the API key in a staging environment?")).toBe(
    "How do I rotate the API key in a staging environment?",
  );
});

test("structured search builds beside the live index and reranks actual source passages", async () => {
  const seen: string[][] = [];
  let failRerank = false;
  let rerankDelay = 0;
  let onRerank = () => {};
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts: documents } = (await request.json()) as { texts: string[] };
        seen.push(documents);
        onRerank();
        if (rerankDelay) await Bun.sleep(rerankDelay);
        if (failRerank) return new Response(null, { status: 503 });
        return Response.json(
          documents
            .map((document, index) => ({
              index,
              score: document.includes("124 MiB")
                ? 0.94
                : document.includes("98 MiB")
                  ? 0.93
                  : document.includes("缓存路径")
                    ? 0.91
                    : 0.22,
            }))
            .reverse(),
        );
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1), ('v', 'v', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, is_system, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1, 1), ('c', 'v', 'C', 1, 1, 1);`);
    const review = createNote(
      database,
      "u",
      "b",
      "压缩包大小上限是多少",
      "## 测试记录\n\n压缩包大小上限是多少？请见用户手册。",
    );
    const guide = createNote(
      database,
      "u",
      "b",
      "用户手册",
      "## 导出\n\n| 参数 | 取值 |\n| --- | --- |\n| 压缩包大小上限 | 124 MiB |\n| 压缩包预览大小上限 | 98 MiB |\n\n### 预览位置\n\n- 设置压缩包缓存路径为 `./cache`。",
    );
    const privateGuide = createNote(
      database,
      "v",
      "c",
      "私有压缩包",
      "压缩包大小上限 256 MiB。不得出现在其他用户的排序请求中。",
    );
    const privateLink = createNote(
      database,
      "v",
      "c",
      "引用方",
      formatWikiLink(privateGuide, "旧标题"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
    };
    const legacy = semanticConfig(env)!;
    const structured = structuredSemanticConfig(legacy);
    const embed = async (input: string | string[]) =>
      [input]
        .flat()
        .map((text) => Float32Array.from(text.startsWith("用户手册\n") ? [0, 1] : [1, 0]));
    for (;;) {
      if (!(await indexOneSemanticNote(database, legacy, new Set(), embed))) break;
    }
    const query = "压缩包大小上限是多少";
    const before = await semanticSearch(database, env, "u", { query });
    expect(before.notes?.map(({ id }) => id)).toEqual([review]);
    expect(await indexOneSemanticNote(database, structured, new Set(), embed)).toBe(true);
    expect(activateStructuredIndex(database, structured)).toBe(false);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);
    const result = await semanticSearch(database, env, "u", { query });
    expect(result.notes?.[0]).toMatchObject({
      id: guide,
      semanticScore: 0,
      semanticSnippet: "压缩包大小上限 124 MiB",
      semanticEvidence: {
        heading: ["导出"],
        anchor: { kind: "text", quote: "压缩包大小上限 124 MiB" },
      },
    });
    expect(
      seen[0].some((document) => document.includes("参数 取值") && document.includes("124 MiB")),
    ).toBe(true);
    expect(seen[0].some((document) => document.includes("私有压缩包"))).toBe(false);
    expect(seen[0].some((document) => document.includes("98 MiB"))).toBe(true);
    expect(seen[0].some((document) => document.includes("请见用户手册。"))).toBe(true);
    expect(seen[0].every((document) => !document.includes(query))).toBe(true);
    expect(result.notes?.find(({ id }) => id === review)?.semanticSnippet).toBeUndefined();
    expect(result.notes?.[0]?.semanticRelatedEvidence).toBeUndefined();
    expect(
      (
        await semanticSearch(database, { ...env, XIANGYING_SEMANTIC_MODE: "legacy" }, "u", {
          query,
        })
      ).notes?.map(({ id }) => id),
    ).toEqual([review]);

    failRerank = true;
    const cached = await semanticSearch(database, env, "u", { query });
    expect(cached.reranked).toBe(true);
    expect(seen).toHaveLength(1);
    const fallback = await semanticSearch(
      database,
      { ...env, XIANGYING_RERANK_TIMEOUT_MS: "751" },
      "u",
      { query },
    );
    expect(fallback).toMatchObject({ reranked: false });
    expect(fallback.notes?.find(({ id }) => id === guide)).toMatchObject({
      semanticEvidence: { version: 1, heading: ["导出"] },
    });
    expect(fallback.notes?.every((note) => !note.semanticSnippet)).toBe(true);
    failRerank = false;
    rerankDelay = 200;
    expect(
      await semanticSearch(database, { ...env, XIANGYING_RERANK_TIMEOUT_MS: "100" }, "u", {
        query,
      }),
    ).toMatchObject({
      reranked: false,
      incomplete: true,
      degraded: true,
      degradedReason: "rerank_timeout",
    });
    rerankDelay = 0;
    database.query("UPDATE notes SET title = ? WHERE id = ?").run("更新后的内部手册", privateGuide);
    expect(
      database.query("SELECT 1 FROM semantic_structured_jobs WHERE note_id = ?").get(privateLink),
    ).not.toBeNull();
    expect(
      database.query("SELECT 1 FROM semantic_index_jobs WHERE note_id = ?").get(privateLink),
    ).not.toBeNull();
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(
      database
        .query("SELECT text FROM semantic_structured_chunks WHERE note_id = ?")
        .get(privateLink),
    ).toMatchObject({
      text: expect.stringContaining("更新后的内部手册"),
    });
    onRerank = () => {
      database.query("UPDATE notes SET title = ? WHERE id = ?").run("修订版手册", guide);
    };
    const afterEdit = await semanticSearch(
      database,
      { ...env, XIANGYING_RERANK_TIMEOUT_MS: "752" },
      "u",
      { query },
    );
    expect(afterEdit).toMatchObject({ notes: [], total: 0 });
    expect(await indexOneSemanticNote(database, structured, new Set(), embed)).toBe(true);
    onRerank = () => {
      database.query("UPDATE notes SET deleted_at = 1 WHERE id = ?").run(guide);
    };
    const afterDeletion = await semanticSearch(
      database,
      { ...env, XIANGYING_RERANK_TIMEOUT_MS: "751" },
      "u",
      { query },
    );
    expect(afterDeletion).toMatchObject({ notes: [], total: 0 });
    expect(
      database.query("SELECT 1 FROM semantic_structured_chunks WHERE note_id = ?").get(guide),
    ).toBeNull();
    const lookup = database.query(
      "SELECT 1 FROM semantic_structured_fts WHERE semantic_structured_fts MATCH ?",
    );
    expect(lookup.get(passageTerms("测试记录").join(" OR "))).toBeNull();
    const term = passageTerms("请见用户手册").join(" OR ");
    expect(lookup.get(term)).not.toBeNull();
    clearStructuredSemanticIndex(database);
    expect(lookup.get(term)).toBeNull();
    expect(
      (await semanticSearch(database, env, "u", { query })).notes?.map(({ id }) => id),
    ).toEqual([review]);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("structured window intent picks the matching action instead of the top-ranked summary", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { query, texts } = (await request.json()) as { query: string; texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score: (() => {
              if (query.includes("关闭所有")) return 0.05;
              if (query.includes("什么是")) {
                if (text.includes("分屏是窗口布局")) return 0.99;
              } else if (query.includes("不关闭窗口")) {
                if (text.includes("→ o")) return 0.99;
                if (text.includes("H/J/K/L")) return 0.98;
              } else if (query.includes("关闭所有分屏")) {
                if (text.includes("→ o")) return 0.99;
                if (text.includes("H/J/K/L")) return 0.5;
              } else if (query.includes("关闭当前窗口并切到下一个")) {
                if (text.includes("→ q")) return 0.99;
                if (text.includes("→ w")) return 0.98;
                if (text.includes("→ o")) return 0.9;
              } else if (query.includes("关闭当前")) {
                if (text.includes("→ o") && text.includes("→ q")) return 0.99;
                if (text.includes("→ o")) return 0.98;
                if (text.includes("→ q")) return 0.97;
              } else if (query.includes("关闭其他")) {
                if (text.includes("→ o") && text.includes("→ q")) return 0.99;
                if (text.includes("→ o")) return 0.98;
                if (text.includes("→ q")) return 0.97;
              } else if (query.includes("移动到左边")) {
                if (text.includes("H/J/K/L")) return 0.99;
                if (text.includes("→ w")) return 0.9;
                if (text.includes("→ q") || text.includes("→ o")) return 0.85;
                if (text.includes("h/j/k/l")) return 0.1;
              } else if (query.includes("焦点切到右侧")) {
                if (text.includes("→ w")) return 0.98;
                if (text.includes("H/J/K/L")) return 0.97;
                if (text.includes("h/j/k/l")) return 0.8;
              } else if (query.includes("下一个窗口")) {
                if (text.includes("→ w")) return 0.99;
                if (text.includes("h/j/k/l")) return 0.1;
              } else if (query.includes("旁边的窗口") || query.includes("右边的窗口")) {
                if (text.includes("边界反例")) return 0.99;
                if (text.includes("h/j/k/l")) return 0.98;
                if (text.includes("→ w")) return 0.5;
                if (text.includes("H/J/K/L")) return 0.5;
              }
              return 0.05;
            })(),
          })),
        );
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const note = createNote(
      database,
      "u",
      "b",
      "Helix 指南",
      [
        "# Helix 指南",
        "",
        "## 14.1 分屏（Window）",
        "",
        "| 快捷键 | 功能 |",
        "| --- | --- |",
        "| `Ctrl+w` → `h/j/k/l` | 聚焦左/下/上/右 |",
        "| `Ctrl+w` → `w` | 切换到下一个窗口 |",
        "| `Ctrl+w` → `q` | 关闭当前窗口 |",
        "| `Ctrl+w` → `o` | 只保留当前窗口，关闭其他窗口 |",
        "| `Ctrl+w` → `H/J/K/L` | 将当前窗口向左/下/上/右移动 |",
        "",
        "分屏是窗口布局，不是复制文件。",
        "",
        "## 14.8 推荐实战工作流",
        "",
        "完成后用 `Ctrl+w` → `o` 只保留当前窗口，或用 `Ctrl+w` → `q` 关闭当前窗口。",
      ].join("\n"),
    );
    createNote(
      database,
      "u",
      "b",
      "修复记录",
      [
        "# 修复记录",
        "",
        "## 4. 上线门槛",
        "",
        "| 边界反例 | 结果 |",
        "| --- | --- |",
        "| 旁边窗口 | 摘 Ctrl+w → h/j/k/l，已通过，不能回归 |",
      ].join("\n"),
    );
    createNote(
      database,
      "u",
      "b",
      "无关记录",
      ["# 无关记录", "", "## 其他", "", "窗口尺寸按终端实际大小计算，没有快捷键。"].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map((text) =>
        text.includes("h/j/k/l")
          ? Float32Array.of(0.05, Math.sqrt(1 - 0.05 ** 2))
          : Float32Array.of(1, 0),
      );
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const cases = [
      ["把编辑器分成两个窗口以后，不用鼠标就能切到旁边的窗口", "Ctrl+w → h/j/k/l 聚焦左/下/上/右"],
      ["Helix 分屏怎么切到下一个窗口", "Ctrl+w → w 切换到下一个窗口"],
      [
        "Helix 分屏怎么把窗口移动到左边，不是切焦点",
        "Ctrl+w → H/J/K/L 将当前窗口向左/下/上/右移动",
      ],
      ["Helix 怎么不关闭窗口，只移动到左侧", "Ctrl+w → H/J/K/L 将当前窗口向左/下/上/右移动"],
      ["Helix 分屏把焦点切到右侧，不是移动窗口", "Ctrl+w → h/j/k/l 聚焦左/下/上/右"],
      ["Helix 如何关闭当前窗口，不要关闭其他窗口", "Ctrl+w → q 关闭当前窗口"],
      ["只保留当前窗口，关闭其他窗口", "Ctrl+w → o 只保留当前窗口，关闭其他窗口"],
      ["什么是 Helix 的分屏", "分屏是窗口布局，不是复制文件。"],
    ] as const;
    for (const [query, expected] of cases) {
      const result = await semanticSearch(database, env, "u", { query });
      expect(result.notes?.[0]?.id).toBe(note);
      expect(result.notes?.[0]?.semanticSnippet).toBe(expected);
      expect(result.notes?.[0]?.semanticEvidence?.anchor).toMatchObject({
        kind: "text",
        quote: expected,
      });
      expect(result.notes?.[0]?.semanticEvidence?.heading).toEqual([
        "Helix 指南",
        "14.1 分屏（Window）",
      ]);
      expect(result.notes?.[0]?.semanticEvidenceType).toBe("direct");
    }
    const all = await semanticSearch(database, env, "u", {
      query: "Helix 怎么关闭所有分屏",
    });
    expect(all.notes?.every((entry) => entry.semanticSnippet === undefined)).toBe(true);
    expect(all.notes?.[0]?.semanticEvidenceType).toBe("heading");
    expect(all.notes?.[0]?.semanticEvidence?.heading).toEqual([
      "Helix 指南",
      "14.1 分屏（Window）",
    ]);
    const multiAction = await semanticSearch(database, env, "u", {
      query: "Helix 关闭当前窗口并切到下一个",
    });
    expect(multiAction.notes?.[0]?.semanticSnippet).toBe("Ctrl+w → q 关闭当前窗口");
    expect(
      multiAction.notes?.[0]?.semanticRelatedEvidence?.map((entry) => entry.snippet),
    ).toContain("Ctrl+w → w 切换到下一个窗口");
    const adjacent = await semanticSearch(database, env, "u", {
      query: "把编辑器分成两个窗口以后，不用鼠标就能切到旁边的窗口",
    });
    expect(adjacent.notes?.[0]?.id).toBe(note);
    expect(
      adjacent.notes?.find((entry) => entry.title === "修复记录")?.semanticSnippet,
    ).toBeUndefined();
    expect(
      adjacent.notes?.find((entry) => entry.title === "无关记录")?.semanticSnippet,
    ).toBeUndefined();
    const one = await semanticSearch(database, env, "u", {
      query: "把编辑器分成两个窗口以后，不用鼠标就能切到旁边的窗口",
      limit: 1,
    });
    const five = await semanticSearch(database, env, "u", {
      query: "把编辑器分成两个窗口以后，不用鼠标就能切到旁边的窗口",
      limit: 5,
    });
    expect(one.notes?.[0]?.id).toBe(five.notes?.[0]?.id);
    expect(one.notes?.[0]?.semanticSnippet).toBe(five.notes?.[0]?.semanticSnippet);
    const lowScore = await semanticSearch(database, env, "u", {
      query: "Helix 分屏怎么关闭所有窗口",
    });
    expect(lowScore.notes?.[0]?.semanticSnippet).toBeUndefined();
    expect(lowScore.notes?.[0]?.semanticEvidence?.anchor).toBeUndefined();
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("structured window intent reads macOS shortcuts instead of assuming Helix keys", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { query, texts } = (await request.json()) as { query: string; texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score: (() => {
              if (query.includes("Loom")) {
                if (text.includes("Alt+X")) return 0.99;
              } else if (query.includes("关闭标签页")) {
                if (text.includes("⌘⌥W")) return 0.99;
                if (text.includes("Move Pane to New Tab")) return 0.985;
                if (text.includes("⌘W")) return 0.9;
              } else if (query.includes("只保留当前窗格")) {
                if (text.includes("→ o")) return 0.99;
              } else if (query.includes("完全删除")) {
                if (text.includes("下一个窗格")) return 0.99;
              } else if (query.includes("分别")) {
                if (text.includes("下一个")) return 0.99;
              } else if (query.includes("MacBook")) {
                if (text.includes("⌘W")) return 0.99;
              } else if (query.includes("重新打开")) {
                if (text.includes("恢复最近关闭")) return 0.99;
                if (text.includes("⌘W")) return 0.9;
              } else if (query.includes("上一个窗格")) {
                if (text.includes("切换活动窗格")) return 0.99;
                if (text.includes("上一个 / 下一个窗格")) return 0.98;
              } else if (query.includes("关闭当前")) {
                if (text.includes("恢复最近关闭")) return 0.99;
                if (text.includes("⌘W")) return 0.98;
              } else if (query.includes("下一个窗格")) {
                if (text.includes("⌘W")) return 0.99;
                if (text.includes("下一个窗格")) return 0.98;
                if (text.includes("下一个窗口")) return 0.98;
                if (text.includes("切换活动窗格")) return 0.97;
                if (text.includes("移动窗格")) return 0.1;
              } else if (query.includes("右边的窗格")) {
                if (text.includes("下一个窗格")) return 0.99;
                if (text.includes("移动窗格")) return 0.98;
                if (text.includes("切换活动窗格")) return 0.97;
              }
              return 0.05;
            })(),
          })),
        );
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const note = createNote(
      database,
      "u",
      "b",
      "Rex 速查",
      [
        "# Rex 速查",
        "",
        "## 2. 快捷键",
        "",
        "| 快捷键 | 功能 |",
        "| --- | --- |",
        "| ⌘⇧T | 恢复最近关闭的窗格 |",
        "| ⌘W | 关闭窗格 |",
        "| ⌘[ / ] | 上一个 / 下一个窗格 |",
        "| ⌘⌥方向键 | 切换活动窗格 |",
        "| ⌘⌥⇧方向键 | 移动窗格 |",
        "| ⌘⌥W | 关闭标签页 |",
        "",
        "## 3. 标签页",
        "",
        "Move Pane to New Tab 将窗格变成独立标签页。",
      ].join("\n"),
    );
    createNote(
      database,
      "u",
      "b",
      "Loom 速查",
      [
        "# Loom 速查",
        "",
        "## 2. 快捷键",
        "",
        "| 快捷键 | 功能 |",
        "| --- | --- |",
        "| Alt+X | 关闭当前窗格 |",
      ].join("\n"),
    );
    createNote(
      database,
      "u",
      "b",
      "Helix 指南",
      [
        "# Helix 指南",
        "",
        "## 14.1 分屏（Window）",
        "",
        "| 快捷键 | 功能 |",
        "| --- | --- |",
        "| `Ctrl+w` → `o` | 只保留当前窗口，关闭其他窗口 |",
        "| `Ctrl+w` → `w` | 切换到下一个窗口 |",
      ].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const cases = [
      ["Rex 怎么关闭当前窗格", "⌘W 关闭窗格", "恢复最近关闭"],
      ["Rex 怎么切换到下一个窗格", "⌘[ / ] 上一个 / 下一个窗格", "⌘W"],
      ["Rex 如何把焦点切到右边的窗格", "⌘⌥方向键 切换活动窗格", "⌘⌥⇧"],
      ["Rex 怎样重新打开刚关闭的窗格", "⌘⇧T 恢复最近关闭的窗格", "⌘W 关闭窗格"],
      ["Rex 如何从当前窗格切到上一个窗格", "⌘[ / ] 上一个 / 下一个窗格", "⌘⌥方向键"],
      ["在 MacBook 上，Rex 怎么关闭当前窗格", "⌘W 关闭窗格", "恢复最近关闭"],
    ] as const;
    for (const [query, expected, excluded] of cases) {
      const result = await semanticSearch(database, env, "u", { query });
      const first = result.notes?.[0];
      expect(first?.id).toBe(note);
      expect(first?.semanticSnippet).toBe(expected);
      expect(first?.semanticSnippet).not.toContain(excluded);
      expect(first?.semanticEvidence?.anchor).toMatchObject({
        kind: "text",
        quote: expected,
      });
      expect(first?.semanticEvidence?.heading).toEqual(["Rex 速查", "2. 快捷键"]);
    }

    const alt = await semanticSearch(database, env, "u", { query: "Loom 怎么关闭当前窗格" });
    expect(alt.notes?.[0]?.title).toBe("Loom 速查");
    expect(alt.notes?.[0]?.semanticSnippet).toBe("Alt+X 关闭当前窗格");

    const tab = await semanticSearch(database, env, "u", {
      query: "Rex 关闭标签页，不是窗格",
    });
    const rex = tab.notes?.find((entry) => entry.title === "Rex 速查");
    expect(rex?.semanticSnippet).toBe("⌘⌥W 关闭标签页");
    expect(rex?.semanticEvidence?.anchor).toMatchObject({
      kind: "text",
      quote: "⌘⌥W 关闭标签页",
    });
    expect(
      (rex?.semanticRelatedEvidence ?? []).some(
        (entry) =>
          entry.snippet.includes("Move Pane to New Tab") ||
          entry.snippet.includes("将窗格变成独立标签页"),
      ),
    ).toBe(false);

    const borrowed = await semanticSearch(database, env, "u", {
      query: "rex 如何关闭其他窗格，只保留当前窗格",
    });
    const helix = borrowed.notes?.find((entry) => entry.title === "Helix 指南");
    expect(helix).toBeDefined();
    expect(helix?.semanticSnippet).toBeUndefined();
    expect(borrowed.notes?.some((entry) => entry.semanticSnippet?.includes("→ o"))).toBe(false);
    expect(borrowed.notes?.every((entry) => entry.semanticSnippet === undefined)).toBe(true);

    const cross = await semanticSearch(database, env, "u", {
      query: "Rex 和 Helix 分别怎么切到下一个",
    });
    expect(cross.notes?.find((entry) => entry.title === "Rex 速查")?.semanticSnippet).toBe(
      "⌘[ / ] 上一个 / 下一个窗格",
    );
    expect(cross.notes?.find((entry) => entry.title === "Helix 指南")?.semanticSnippet).toBe(
      "Ctrl+w → w 切换到下一个窗口",
    );

    const unsupported = await semanticSearch(database, env, "u", {
      query: "Rex 怎么完全删除不存在的窗格并保留历史记录",
    });
    expect(unsupported.notes?.every((entry) => entry.semanticSnippet === undefined)).toBe(true);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("structured evidence policy resolves a contradictory table pair", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score: text.includes("退出但不改变原终端目录")
              ? 0.99
              : text.includes("git status")
                ? 0.96
                : text.includes("退出并同步工作目录")
                  ? 0.35
                  : 0.1,
          })),
        );
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    createNote(
      database,
      "u",
      "b",
      "Yazi 指南",
      [
        "# Yazi 指南",
        "",
        "## 2. 启动、退出与导航",
        "",
        "| 操作 | 按键 / 命令 |",
        "| --- | --- |",
        "| 退出并同步工作目录 | q |",
        "| 退出但不改变原终端目录 | Q |",
        "",
        "## 5. 在文件管理器里运行命令",
        "",
        "在当前目录按 :，输入 git status -sb 查看结果。",
      ].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const embed = async (input: string | string[]) =>
      [input].flat().map(() => Float32Array.of(1, 0));
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const positive = await semanticSearch(database, env, "u", {
      query: "退出时让终端留在最后浏览的目录",
    });
    expect(positive.notes?.[0]?.semanticSnippet).toBe("退出并同步工作目录 q");
    expect(positive.notes?.[0]?.semanticEvidence?.anchor).toMatchObject({
      quote: "退出并同步工作目录 q",
    });
    expect(positive.notes?.[0]?.semanticRelatedEvidence).toBeUndefined();
    const paraphrase = await semanticSearch(database, env, "u", {
      query: "终端文件管理器关闭以后，命令行还是原来的目录，怎么让它跟过去？",
    });
    expect(paraphrase.notes?.[0]?.semanticSnippet).toBe("退出并同步工作目录 q");
    expect(paraphrase.notes?.[0]?.semanticEvidence?.anchor).toMatchObject({
      quote: "退出并同步工作目录 q",
    });

    const natural = await semanticSearch(database, env, "u", {
      query: "逛完文件夹退出以后，我想接着在刚才那个位置敲命令",
    });
    expect(natural.notes?.[0]?.semanticSnippet).toBe("退出并同步工作目录 q");

    const shellParaphrase = await semanticSearch(database, env, "u", {
      query: "退出 Yazi 后 shell 还留在刚才浏览的目录",
    });
    expect(shellParaphrase.notes?.[0]?.semanticSnippet).toBe("退出并同步工作目录 q");

    const negative = await semanticSearch(database, env, "u", {
      query: "退出时不要改变终端目录",
    });
    expect(negative.notes?.[0]?.semanticSnippet).toBe("退出但不改变原终端目录 Q");
    expect(negative.notes?.[0]?.semanticEvidence?.anchor).toMatchObject({
      quote: "退出但不改变原终端目录 Q",
    });

    const git = await semanticSearch(database, env, "u", {
      query: "Yazi 怎么在当前目录执行 git 命令",
    });
    expect(git.notes?.[0]?.semanticSnippet).toContain("git status -sb");
    const gitAnchor = git.notes?.[0]?.semanticEvidence?.anchor;
    expect(gitAnchor?.kind).toBe("text");
    if (gitAnchor?.kind === "text") expect(gitAnchor.quote).toContain("git status -sb");

    const one = await semanticSearch(database, env, "u", {
      query: "退出时让终端留在最后浏览的目录",
      limit: 1,
    });
    const five = await semanticSearch(database, env, "u", {
      query: "退出时让终端留在最后浏览的目录",
      limit: 5,
    });
    expect(one.notes?.[0]?.id).toBe(five.notes?.[0]?.id);
    expect(one.notes?.[0]?.semanticSnippet).toBe(five.notes?.[0]?.semanticSnippet);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("field queries only cite a passage that contains the requested field", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score: text.includes("password")
              ? 0.999
              : text.includes("审计记录")
                ? 0.997
                : text.includes("更新笔记需要") && text.includes("expectedVersion")
                  ? 0.998
                  : text.includes("凭据由服务端")
                    ? 0.996
                    : text.includes("save_note")
                      ? 0.995
                      : text.includes("semanticHeading")
                        ? 0.993
                        : text.includes("合理成本")
                          ? 0.99
                          : text.includes("expectedVersion")
                            ? 0.98
                            : 0.05,
          })),
        );
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const prose = createNote(
      database,
      "u",
      "b",
      "MCP 说明",
      ["# MCP 说明", "", "## 更新说明", "", "这增加一步版本读取，但这是合理成本。"].join("\n"),
    );
    const field = createNote(
      database,
      "u",
      "b",
      "MCP 参考",
      [
        "# MCP 参考",
        "",
        "## 更新说明",
        "",
        "更新笔记需要 `expectedVersion` 字段，值为版本号。",
        "",
        "## 保存",
        "",
        "调用 `save_note` 保存笔记。",
      ].join("\n"),
    );
    const tool = createNote(
      database,
      "u",
      "b",
      "MCP 工具",
      ["# MCP 工具", "", "## 保存", "", "调用 `save_note` 保存笔记。"].join("\n"),
    );
    const heading = createNote(
      database,
      "u",
      "b",
      "MCP 摘要字段",
      [
        "# MCP 摘要字段",
        "",
        "## 返回说明",
        "",
        "semanticHeading 小节路径，例如「实战 / 分屏」；缺失正常。",
      ].join("\n"),
    );
    const headingAnswer = createNote(
      database,
      "u",
      "b",
      "MCP 版本字段",
      [
        "# MCP 版本字段",
        "",
        "## 3. save_note upsert 需要 expectedVersion",
        "",
        "这增加一步版本读取，但这是合理成本。",
      ].join("\n"),
    );
    const audit = createNote(
      database,
      "u",
      "b",
      "审计记录",
      [
        "# 审计记录",
        "",
        "## 字段复测",
        "",
        "这轮审计再次核对更新笔记需要什么版本字段这个问法，`expectedVersion` 是更新时使用的版本标识，结果已经归档并同步到发布记录。",
      ].join("\n"),
    );
    const password = createNote(
      database,
      "u",
      "b",
      "MCP 密码字段",
      [
        "# MCP 密码字段",
        "",
        "## 认证",
        "",
        "| 字段 | 说明 |",
        "| --- | --- |",
        "| `password` | 登录密码，更新已有笔记时必填 |",
      ].join("\n"),
    );
    const credentials = createNote(
      database,
      "u",
      "b",
      "凭据说明",
      ["# 凭据说明", "", "## 配置", "", "凭据由服务端环境变量管理，具体值不在文档中。"].join("\n"),
    );
    const expectedOnly = createNote(
      database,
      "u",
      "b",
      "仅含字段名",
      ["# 仅含字段名", "", "## 更新", "", "更新笔记需要 `expectedVersion` 字段。"].join("\n"),
    );
    const passwordOnly = createNote(
      database,
      "u",
      "b",
      "仅含英文密码",
      ["# 仅含英文密码", "", "## 认证", "", "更新已有笔记需要 `password` 字段。"].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const result = await semanticSearch(database, env, "u", {
      query: "更新笔记需要什么版本字段",
    });
    expect(result.notes?.find((entry) => entry.id === prose)?.semanticSnippet).toBeUndefined();
    expect(result.notes?.find((entry) => entry.id === tool)?.semanticSnippet).toBeUndefined();
    expect(result.notes?.find((entry) => entry.id === heading)?.semanticSnippet).toBeUndefined();
    expect(result.notes?.find((entry) => entry.id === audit)?.semanticSnippet).toBeUndefined();
    expect(
      result.notes?.find((entry) => entry.id === expectedOnly)?.semanticSnippet,
    ).toBeUndefined();
    expect(result.notes?.find((entry) => entry.id === field)?.semanticSnippet).toContain(
      "expectedVersion",
    );
    expect(
      (result.notes?.find((entry) => entry.id === field)?.semanticRelatedEvidence ?? []).some(
        (entry) => entry.snippet.includes("save_note"),
      ),
    ).toBe(false);
    expect(
      result.notes?.find((entry) => entry.id === headingAnswer)?.semanticSnippet,
    ).toBeUndefined();
    const exactHeading = await semanticSearch(database, env, "u", {
      query: "发布流程需要什么 expectedVersion 字段",
    });
    const headingResult = exactHeading.notes?.find((entry) => entry.id === headingAnswer);
    expect(headingResult?.semanticSnippet).toBe("3. save_note upsert 需要 expectedVersion");
    expect(headingResult?.semanticEvidence?.anchor).toMatchObject({
      kind: "text",
      quote: "3. save_note upsert 需要 expectedVersion",
    });
    const passwordResult = await semanticSearch(database, env, "u", {
      query: "覆盖已有笔记需要什么密码字段",
    });
    for (const id of [
      prose,
      field,
      tool,
      heading,
      headingAnswer,
      audit,
      credentials,
      expectedOnly,
      passwordOnly,
    ]) {
      expect(
        passwordResult.notes?.find((entry) => entry.id === id)?.semanticSnippet,
      ).toBeUndefined();
    }
    expect(passwordResult.notes?.find((entry) => entry.id === password)?.semanticSnippet).toContain(
      "password",
    );
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("structured operation evidence accepts code and prose answers", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(texts.map((_, index) => ({ index, score: 0.99 })));
      }
      const body = (await request.json()) as { input: string | string[] };
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        data: texts.map((_, index) => ({ index, embedding: [1, 0] })),
      });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const code = createNote(
      database,
      "u",
      "b",
      "导出校验",
      "## 验证导出压缩包\n\n运行以下命令验证导出压缩包：\n\n```sh\nunzip -t archive.zip\n```",
    );
    const prose = createNote(
      database,
      "u",
      "b",
      "安装 Bun",
      "## 安装\n\n运行 `curl -fsSL https://bun.sh/install | bash` 安装 Bun。",
    );
    const table = createNote(
      database,
      "u",
      "b",
      "导出表格",
      "## 验证导出压缩包\n\n| 操作 | 命令 |\n| --- | --- |\n| 验证导出压缩包 | unzip -t archive.zip |",
    );
    const comment = createNote(
      database,
      "u",
      "b",
      "注释示例",
      "## 验证导出压缩包\n\n```sh\n# 如何验证导出压缩包：以下仅用于演示\nrm -rf archive.zip\n```",
    );
    const lineComment = createNote(
      database,
      "u",
      "b",
      "行尾注释",
      '## 验证导出压缩包\n\n```sh\necho "done" # 如何验证导出压缩包\n```',
    );
    const javascriptComment = createNote(
      database,
      "u",
      "b",
      "JavaScript 注释",
      '## 验证导出压缩包\n\n```js\nconsole.log("hello"); // 如何验证导出压缩包\n```',
    );
    const multilineComment = createNote(
      database,
      "u",
      "b",
      "多行注释",
      '## 验证导出压缩包\n\n```sh\necho "done"\n# 如何验证导出压缩包\nunzip -t archive.zip\n```',
    );
    const wrongCommand = createNote(
      database,
      "u",
      "b",
      "错误命令",
      "## 验证导出压缩包\n\n```sh\nrm -rf archive.zip\n```",
    );
    const unrelated = createNote(
      database,
      "u",
      "b",
      "其他命令",
      "## 其他\n\n```sh\nrm -rf archive.zip\n```",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const exported = await semanticSearch(database, env, "u", {
      query: "如何验证导出压缩包",
    });
    expect(exported.notes?.find((entry) => entry.id === code)?.semanticSnippet).toBe(
      "unzip -t archive.zip",
    );
    expect(exported.notes?.find((entry) => entry.id === table)?.semanticSnippet).toContain(
      "unzip -t archive.zip",
    );
    expect(exported.notes?.find((entry) => entry.id === comment)?.semanticSnippet).toBeUndefined();
    expect(
      exported.notes?.find((entry) => entry.id === lineComment)?.semanticSnippet,
    ).toBeUndefined();
    expect(
      exported.notes?.find((entry) => entry.id === javascriptComment)?.semanticSnippet,
    ).toBeUndefined();
    expect(
      exported.notes?.find((entry) => entry.id === multilineComment)?.semanticSnippet,
    ).toBeUndefined();
    expect(
      exported.notes?.find((entry) => entry.id === wrongCommand)?.semanticSnippet,
    ).toBeUndefined();
    expect(
      exported.notes?.find((entry) => entry.id === unrelated)?.semanticSnippet,
    ).toBeUndefined();

    const installed = await semanticSearch(database, env, "u", { query: "如何安装 Bun" });
    expect(installed.notes?.find((entry) => entry.id === prose)?.semanticSnippet).toContain(
      "curl -fsSL",
    );
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("generic chapter headings keep single-title subject fallback", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(texts.map((_, index) => ({ index, score: 0.99 })));
      }
      const body = (await request.json()) as { input: string | string[] };
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        data: texts.map((_, index) => ({ index, embedding: [1, 0] })),
      });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const rex = createNote(
      database,
      "u",
      "b",
      "Rex Guide",
      "## Overview\n\nCtrl+w → q 关闭当前窗口。",
    );
    const helix = createNote(database, "u", "b", "Helix Guide", "## 用法\n\nAlt+q 关闭当前窗口。");
    const multi = createNote(
      database,
      "u",
      "b",
      "Rex 与 Helix 对照",
      "## Overview\n\nCtrl+w → q 关闭 Rex 当前窗口。",
    );
    const marked = createNote(
      database,
      "u",
      "b",
      "Rex 与 Helix 标注",
      "## Helix 快捷键\n\nAlt+q 关闭 Helix 窗口。",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const rexResult = await semanticSearch(database, env, "u", {
      query: "Rex 如何关闭窗口",
    });
    expect(rexResult.notes?.find((entry) => entry.id === rex)?.semanticSnippet).toBe(
      "Ctrl+w → q 关闭当前窗口。",
    );
    expect(rexResult.notes?.find((entry) => entry.id === multi)?.semanticSnippet).toBeUndefined();

    const helixResult = await semanticSearch(database, env, "u", {
      query: "Helix 如何关闭窗口",
    });
    expect(helixResult.notes?.find((entry) => entry.id === helix)?.semanticSnippet).toBe(
      "Alt+q 关闭当前窗口。",
    );
    expect(helixResult.notes?.find((entry) => entry.id === marked)?.semanticSnippet).toBe(
      "Alt+q 关闭 Helix 窗口。",
    );
    expect(helixResult.notes?.find((entry) => entry.id === multi)?.semanticSnippet).toBeUndefined();
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("generic section phrases keep single-title subject fallback", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(texts.map((_, index) => ({ index, score: 0.99 })));
      }
      const body = (await request.json()) as { input: string | string[] };
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        data: texts.map((_, index) => ({ index, embedding: [1, 0] })),
      });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const generic = [
      "Quick Start",
      "Getting Started",
      "Configuration",
      "Advanced",
      "Basic Usage",
    ].map((heading, index) =>
      createNote(
        database,
        "u",
        "b",
        `Rex 手册 ${index}`,
        `## 1. ${heading}\n\nCtrl+w → q 关闭当前窗口。`,
      ),
    );
    const configured = createNote(
      database,
      "u",
      "b",
      "Rex Configuration",
      "## Rex Configuration\n\nCtrl+w → q 关闭当前窗口。",
    );
    const multi = createNote(
      database,
      "u",
      "b",
      "Rex 与 Helix Quick",
      "## Quick Start\n\nCtrl+w → q 关闭 Rex 窗口。",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const result = await semanticSearch(database, env, "u", {
      query: "Rex 如何关闭窗口",
    });
    for (const id of [...generic, configured]) {
      expect(result.notes?.find((entry) => entry.id === id)?.semanticSnippet).toBe(
        "Ctrl+w → q 关闭当前窗口。",
      );
    }
    expect(result.notes?.find((entry) => entry.id === multi)?.semanticSnippet).toBeUndefined();
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("generic section suffixes keep single-title subject fallback", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(texts.map((_, index) => ({ index, score: 0.99 })));
      }
      const body = (await request.json()) as { input: string | string[] };
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        data: texts.map((_, index) => ({ index, embedding: [1, 0] })),
      });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const suffixes = [
      "Quick Start Guide",
      "Getting Started Guide",
      "Configuration Guide",
      "Advanced Guide",
    ].map((heading, index) =>
      createNote(
        database,
        "u",
        "b",
        `Rex 手册 ${index}`,
        `## ${heading}\n\nCtrl+w → q 关闭当前窗口。`,
      ),
    );
    const configured = createNote(
      database,
      "u",
      "b",
      "Rex Configuration Guide",
      "## Rex Configuration Guide\n\nCtrl+w → q 关闭当前窗口。",
    );
    const multi = createNote(
      database,
      "u",
      "b",
      "Rex 与 Helix Quick Guide",
      "## Quick Start Guide\n\nCtrl+w → q 关闭 Rex 窗口。",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const structured = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, structured, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, structured)).toBe(true);

    const result = await semanticSearch(database, env, "u", {
      query: "Rex 如何关闭窗口",
    });
    for (const id of [...suffixes, configured]) {
      expect(result.notes?.find((entry) => entry.id === id)?.semanticSnippet).toBe(
        "Ctrl+w → q 关闭当前窗口。",
      );
    }
    expect(result.notes?.find((entry) => entry.id === multi)?.semanticSnippet).toBeUndefined();
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("structured config hash ignores the removed merge setting", () => {
  const base = {
    XIANGYING_EMBEDDING_URL: "https://example.test/v1/embeddings",
    XIANGYING_EMBEDDING_MODEL: "fixture",
  };
  const plain = structuredSemanticConfig(semanticConfig(base)!);
  const withRemovedSetting = structuredSemanticConfig(
    semanticConfig({ ...base, XIANGYING_EMBEDDING_MERGE_SHORT_CHUNKS: "1" })!,
  );
  expect(withRemovedSetting.hash).toBe(plain.hash);
});

test("hybrid title navigation coexists with lexical section evidence and survives embedding failure", async () => {
  const db = await openDatabase(":memory:");
  let offline = false;
  let beforeReply: (() => Promise<void>) | undefined;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      await beforeReply?.();
      return offline
        ? new Response(null, { status: 503 })
        : Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  try {
    db.exec(
      "INSERT INTO users (id,username,password_hash,password_salt,created_at) VALUES ('u','u','h','s',1); INSERT INTO notebooks (id,user_id,name,created_at,updated_at) VALUES ('b','u','B',1,1)",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "navigation",
      XIANGYING_SEMANTIC_MODE: "hybrid",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const guide = createNote(
      db,
      "u",
      "b",
      "手册",
      "## 前言\n\n" + "旧说明".repeat(90) + "\n\n## 实际章节\n\n松柏养护指南",
    );
    for (let i = 0; i < 27; i++) createNote(db, "u", "b", "资料" + i, "无关数据");
    const embed = async (input: string | string[]) =>
      [input].flat().map((text) => Float32Array.from(text.includes("实际章节") ? [0, 1] : [1, 0]));
    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(db, config)).toBe(true);
    const exact = createNote(db, "u", "b", "松柏养护", "待索引");
    const result = await semanticSearch(db, env, "u", { query: "松柏养护" });
    // 唯一标题命中直接定位，不走正文候选、嵌入和重排。
    expect(result.notes?.map((n) => n.id)).toEqual([exact]);
    expect(result.total).toBe(1);
    const limited = await semanticSearch(db, env, "u", { query: "松柏养护", limit: 1 });
    expect(limited.notes).toHaveLength(1);
    expect(limited.notes?.[0]?.id).toBe(exact);
    offline = true;
    beforeReply = async () => {
      db.query("UPDATE notes SET content_markdown=?,version=version+1 WHERE id=?").run(
        "完全不同的正文",
        guide,
      );
      for (;;) {
        if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
      }
    };
    const changed = await semanticSearch(db, env, "u", { query: "松柏养护指南" });
    expect(changed.degraded).toBe(true);
    expect(
      db
        .query<{ content_markdown: string }, [string]>(
          "SELECT content_markdown FROM notes WHERE id=?",
        )
        .get(guide)?.content_markdown,
    ).toBe("完全不同的正文");
    expect(changed.notes?.map((n) => n.id)).not.toContain(guide);
    beforeReply = undefined;
    const fallback = createNote(db, "u", "b", "离线导航", "待索引");
    const degraded = await semanticSearch(db, env, "u", { query: "离线导航" });
    expect(degraded.notes?.map((n) => n.id)).toContain(fallback);
    // 标题直达不依赖嵌入服务，离线时也不降级。
    expect(degraded.degraded).toBe(false);
  } finally {
    provider.stop(true);
    db.close();
  }
});

test("degraded hybrid search falls back to unindexed notes within the visible scope", async () => {
  const db = await openDatabase(":memory:");
  let offline = false;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      offline
        ? new Response(null, { status: 503 })
        : Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  try {
    db.exec(`
      INSERT INTO users (id, username, password_hash, password_salt, created_at)
      VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at)
      VALUES ('b', 'u', '项目', 1, 1), ('c', 'u', '归档', 1, 1);
    `);
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fallback",
      XIANGYING_SEMANTIC_MODE: "hybrid",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    createNote(db, "u", "b", "已索引示例", "普通内容");
    for (;;) {
      if (!(await indexOneSemanticNote(db, config))) break;
    }
    expect(activateStructuredIndex(db, config)).toBe(true);

    const target = createNote(
      db,
      "u",
      "b",
      "数据库备份流程",
      "先做一致性快照，再压缩并写入异地磁盘。",
    );
    const otherNotebook = createNote(db, "u", "c", "数据库备份归档", "不应跨笔记本返回");
    const trashed = createNote(db, "u", "b", "数据库备份废稿", "不应返回回收站内容");
    db.query("UPDATE notes SET deleted_at = 1 WHERE id = ?").run(trashed);
    offline = true;

    const result = await semanticSearch(db, env, "u", {
      query: "数据库备份",
      notebookId: "b",
    });
    expect(result.degraded).toBe(true);
    expect(result.degradedReason).toBe("embedding_error");
    expect(result.lexicalStatus).toBe("success");
    expect(result.incomplete).toBe(true);
    expect(result.notes?.map((note) => note.id)).toContain(target);
    expect(result.notes?.map((note) => note.id)).not.toContain(otherNotebook);
    expect(result.notes?.map((note) => note.id)).not.toContain(trashed);
  } finally {
    provider.stop(true);
    db.close();
  }
});

test("an isolated below-threshold rerank top still provides topic navigation", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score: text.includes("异地磁盘") ? 0.432 : 0.001,
          })),
        );
      }
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`
      INSERT INTO users (id, username, password_hash, password_salt, created_at)
      VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at)
      VALUES ('b', 'u', 'B', 1, 1);
    `);
    const target = createNote(
      database,
      "u",
      "b",
      "数据库备份流程",
      "# 备份\n\n每天创建一致性快照，压缩后复制到异地磁盘并保存校验值。",
    );
    for (let index = 0; index < 4; index++)
      createNote(database, "u", "b", `无关记录 ${index}`, `# 其他\n\n普通内容 ${index}`);
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      [input].flat().map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    const result = await semanticSearch(database, env, "u", {
      query: "电脑资料怎么异地防灾",
    });
    expect(result.rerankStatus).toBe("success");
    expect(result.degraded).toBe(false);
    expect(result.notes?.[0]?.id).toBe(target);
    expect(result.notes?.[0]?.semanticSnippet).toBeUndefined();
    expect(result.notes?.[0]?.semanticEvidence?.heading).toEqual(["备份"]);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("rerank failure drops weak single-term lexical matches", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") return new Response(null, { status: 503 });
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`
      INSERT INTO users (id, username, password_hash, password_salt, created_at)
      VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at)
      VALUES ('b', 'u', 'B', 1, 1);
    `);
    const relevant = createNote(
      database,
      "u",
      "b",
      "植物浇水记录",
      "盆栽放在南向阳台，土壤表面干燥后一次浇透。",
    );
    createNote(database, "u", "b", "综合说明", "第一次记录其他事项，与植物养护无关。");
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      [input]
        .flat()
        .map((text) =>
          text.includes("盆栽") || text.includes("浇水")
            ? Float32Array.of(1, 0)
            : Float32Array.of(0.258, Math.sqrt(1 - 0.258 ** 2)),
        );
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    const result = await semanticSearch(database, env, "u", {
      query: "盆栽多久浇一次水",
    });
    expect(result.reranked).toBe(false);
    expect(result.degradedReason).toBe("rerank_http_error");
    expect(result.notes?.map((note) => note.id)).toEqual([relevant]);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("rerank loopback check matches the embedding endpoint rules", async () => {
  const { rerankPassages } = await import("../server/semantic-hybrid");
  const { isLoopbackHost } = await import("../server/semantic-config");
  // 回环判定共用同一函数；127.0.0.2 等地址不一定能真实监听/连通，只断言判定与公网拒绝。
  for (const host of [
    "127.0.0.1",
    "127.0.0.2",
    "localhost",
    "foo.localhost",
    "::1",
    "[::1]",
    "0.0.0.0",
  ])
    expect(isLoopbackHost(host)).toBe(true);
  for (const host of ["198.51.100.9", "example.com", "192.168.1.20"])
    expect(isLoopbackHost(host)).toBe(false);
  const rejected = await rerankPassages(
    { XIANGYING_RERANK_URL: "http://198.51.100.9/rerank" },
    "query",
    ["document"],
  );
  expect(rejected.status).toBe("invalid");
});

test("unique exact title skips embedding and rerank requests", async () => {
  const db = await openDatabase(":memory:");
  let embedRequests = 0;
  let rerankRequests = 0;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/rerank") {
        rerankRequests++;
        return Response.json([{ index: 0, score: 1 }]);
      }
      embedRequests++;
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  try {
    db.exec(
      "INSERT INTO users (id,username,password_hash,password_salt,created_at) VALUES ('u','u','h','s',1); INSERT INTO notebooks (id,user_id,name,created_at,updated_at) VALUES ('b','u','B',1,1)",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: new URL("/embeddings", provider.url).href,
      XIANGYING_EMBEDDING_MODEL: "m",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_PROTOCOL: "tei",
      XIANGYING_EMBEDDING_QUERY_CACHE: "0",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const target = createNote(db, "u", "b", "直达标题", "## 章节\n\n正文内容");
    const embed = async (input: string | string[]) =>
      [input].flat().map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(db, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(db, config)).toBe(true);
    embedRequests = 0;
    rerankRequests = 0;
    const result = await semanticSearch(db, env, "u", { query: "直达标题" });
    expect(result.notes?.map((n) => n.id)).toEqual([target]);
    expect(result).toMatchObject({ reranked: false, rerankStatus: "disabled", degraded: false });
    expect(embedRequests).toBe(0);
    expect(rerankRequests).toBe(0);
    // 同名两篇时不能短路，仍走完整链路。
    createNote(db, "u", "b", "直达标题", "另一篇");
    const ambiguous = await semanticSearch(db, env, "u", { query: "直达标题" });
    expect(embedRequests).toBeGreaterThan(0);
    expect(ambiguous.notes?.length).toBeGreaterThan(0);
  } finally {
    provider.stop(true);
    db.close();
  }
});
