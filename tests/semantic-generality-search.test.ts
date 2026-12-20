import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { activateStructuredIndex } from "../server/semantic-index-store";
import { indexOneSemanticNote } from "../server/semantic-indexer";
import { semanticConfig, structuredSemanticConfig } from "../server/semantic-config";
import { semanticSearch } from "../server/semantic-search";

test("an isolated topic match supplies a section without lowering answer or ambiguity thresholds", async () => {
  let topicPassages: string[] = [];
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/rerank")
        return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
      const { query, texts } = (await request.json()) as { query: string; texts: string[] };
      if (query === "规律作息与晨间活动") topicPassages = texts;
      return Response.json(
        texts.map((text, index) => ({
          index,
          score: text.includes("早起")
            ? 0.18
            : query.includes("作息与日程") && text.includes("日程")
              ? 0.14
              : 0.03,
        })),
      );
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const target = createNote(
      database,
      "u",
      "b",
      "晨间习惯",
      "## Checklist\n\nThe morning routine checklist includes exercise, breakfast and other reminders.\n\n## 作息安排\n\n每天早起后出门散步。",
    );
    for (const content of ["厨房", "日程", "交通"])
      createNote(database, "u", "b", content, `## 笔记\n\n${content}记录。`);
    for (let index = 0; index < 24; index++)
      createNote(database, "u", "b", `归档 ${index}`, `## 备忘\n\n归档记录 ${index}。`);
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (
        !(await indexOneSemanticNote(database, config, new Set(), async (parts) =>
          (Array.isArray(parts) ? parts : [parts]).map((part) => {
            const similarity = part.includes("每天早起") ? 0.99 : part.includes("归档") ? 0.97 : 1;
            return Float32Array.of(similarity, Math.sqrt(1 - similarity ** 2));
          }),
        ))
      )
        break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    const topic = await semanticSearch(database, env, "u", { query: "规律作息与晨间活动" });
    expect(topicPassages).toHaveLength(24);
    expect(topicPassages.some((text) => text.includes("The morning routine"))).toBe(false);
    expect(topic.notes?.map(({ id }) => id)).toEqual([target]);
    expect(topic.notes?.[0]).toMatchObject({
      semanticEvidenceType: "heading",
      semanticEvidence: { version: 1, heading: ["作息安排"] },
    });
    expect(topic.notes?.[0]?.semanticSnippet).toBeUndefined();
    expect(topic.notes?.[0]?.semanticEvidence?.anchor).toBeUndefined();
    expect((await semanticSearch(database, env, "u", { query: "作息与日程安排" })).notes).toEqual(
      [],
    );
    expect(
      (await semanticSearch(database, env, "u", { query: "如何安排早起活动？" })).notes,
    ).toEqual([]);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("cross-language topics compare the main text within the existing model budget", async () => {
  const requests: Array<{ documents: string[]; instruction?: string }> = [];
  let embeddingCalls = 0;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/rerank") {
        embeddingCalls++;
        return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
      }
      const body = (await request.json()) as {
        query: string;
        documents: string[];
        instruction?: string;
      };
      requests.push(body);
      return Response.json({
        results: body.documents.map((text, index) => ({
          index,
          relevance_score:
            body.query === "Panels and spacing" && text.includes("Use panels")
              ? 0.9
              : body.query === "Async design and backpressure" &&
                  text === "积压超过上限时暂停读取队列。" &&
                  body.instruction?.includes("different language")
                ? 0.22
                : 0.01,
        })),
      });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const target = createNote(
      database,
      "u",
      "b",
      "流式处理手册",
      "## 界面附注\n\nUse panels and spacing to separate controls.\n用留白分隔控件。\n\n## 队列限流\n\n积压超过上限时暂停读取队列。",
    );
    for (let index = 0; index < 24; index++)
      createNote(database, "u", "b", `归档 ${index}`, `## 历史备忘\n\n归档记录 ${index}。`);
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_PROTOCOL: "jina",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    for (;;) {
      if (
        !(await indexOneSemanticNote(database, config, new Set(), async (parts) =>
          (Array.isArray(parts) ? parts : [parts]).map((part) => {
            const similarity = part.includes("归档") ? 0.97 : part.includes("积压") ? 0.99 : 1;
            return Float32Array.of(similarity, Math.sqrt(1 - similarity ** 2));
          }),
        ))
      )
        break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    const topic = await semanticSearch(database, env, "u", {
      query: "Async design and backpressure",
    });
    expect(topic.notes?.map(({ id }) => id)).toEqual([target]);
    expect(topic.notes?.[0]).toMatchObject({
      semanticEvidenceType: "heading",
      semanticEvidence: { heading: ["队列限流"] },
    });
    expect(topic.notes?.[0]?.semanticEvidence?.anchor).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.documents).toHaveLength(24);
    expect(requests[0]?.documents.some((text) => text.includes("Use panels"))).toBe(false);
    expect(embeddingCalls).toBe(1);

    const lexical = await semanticSearch(database, env, "u", { query: "Panels and spacing" });
    expect(lexical.notes?.[0]?.id).toBe(target);
    expect(requests[1]?.instruction).toBeUndefined();
    expect(requests[1]?.documents.some((text) => text.includes("Use panels"))).toBe(true);
    expect(
      (await semanticSearch(database, env, "u", { query: "How does backpressure work?" })).notes,
    ).toEqual([]);
    expect(requests[2]?.instruction).toBeUndefined();
    expect(
      (await semanticSearch(database, env, "u", { query: "Fisheries in Iceland" })).notes,
    ).toEqual([]);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("weak vector candidates can win across languages and repeated queries share the rerank", async () => {
  let embeddingCalls = 0;
  let rerankCalls = 0;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        rerankCalls++;
        const { texts } = (await request.json()) as { texts: string[] };
        await Bun.sleep(5);
        return Response.json(
          texts.map((text, index) => ({ index, score: text.includes("批次") ? 0.9 : 0.05 })),
        );
      }
      embeddingCalls++;
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const expected = createNote(database, "u", "b", "任务拆分", "把工作拆成小批次，逐步完成。");
    createNote(database, "u", "b", "颜色清单", "红色、橙色、黄色。");
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_EMBEDDING_MIN_SCORE: "0.6",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      [input].flat().map((text) => Float32Array.from(text.includes("批次") ? [0.5, 0.87] : [1, 0]));
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);
    const input = { query: "Breaking down work" };
    const results = await Promise.all([
      semanticSearch(database, env, "u", input),
      semanticSearch(database, env, "u", input),
    ]);
    for (const result of results) {
      expect(result.notes?.map(({ id }) => id)).toEqual([expected]);
      expect(result.notes?.[0]?.semanticScore).toBeLessThan(0.6);
    }
    expect(embeddingCalls).toBe(1);
    expect(rerankCalls).toBe(1);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("cached vector rankings expire when the same note revision is reindexed", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const id = createNote(database, "u", "b", "颜色清单", "红色、橙色、黄色。");
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    await indexOneSemanticNote(database, config, new Set(), async () => [Float32Array.of(1, 0)]);
    expect(activateStructuredIndex(database, config)).toBe(true);
    const input = { query: "Color palette" };
    expect((await semanticSearch(database, env, "u", input)).notes?.map((note) => note.id)).toEqual(
      [id],
    );
    expect((await semanticSearch(database, env, "u", input)).notes?.map((note) => note.id)).toEqual(
      [id],
    );

    database.transaction(() => {
      database.query("DELETE FROM semantic_structured_index WHERE note_id = ?").run(id);
      database.query("INSERT INTO semantic_structured_jobs (note_id) VALUES (?)").run(id);
    })();
    await indexOneSemanticNote(database, config, new Set(), async () => [Float32Array.of(0, 1)]);
    expect((await semanticSearch(database, env, "u", input)).notes).toEqual([]);
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("structured search answers cross-domain questions through the production path", async () => {
  let expected = "";
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score: expected && text.includes(expected) ? 0.99 : 0.1,
          })),
        );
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
    const cases = [
      {
        title: "番茄炒蛋",
        markdown: "## 做法\n\n先将番茄切块，再打散鸡蛋翻炒。",
        query: "如何切番茄",
        expected: "先将番茄切块，再打散鸡蛋翻炒。",
      },
      {
        title: "京都行程",
        markdown: "## 建议\n\n京都建议玩 3 天。",
        query: "京都建议玩多久",
        expected: "京都建议玩 3 天。",
      },
      {
        title: "请求配置",
        markdown: "## 超时\n\n请求超时时间为 30 秒。",
        query: "请求超时时间多久",
        expected: "请求超时时间为 30 秒。",
      },
      {
        title: "事务",
        markdown: "## 回滚\n\n执行 ROLLBACK 回滚事务。",
        query: "如何回滚事务",
        expected: "执行 ROLLBACK 回滚事务。",
      },
      {
        title: "表格",
        markdown: "## 语法\n\n使用 Markdown 表格语法：`| 列名 | 说明 |`",
        query: "如何写表格",
        expected: "使用 Markdown 表格语法：| 列名 | 说明 |",
      },
    ];
    const notes = cases.map(({ title, markdown }) =>
      createNote(database, "u", "b", title, markdown),
    );
    const distractor = createNote(
      database,
      "u",
      "b",
      "测试记录",
      "## 测试记录\n\n测试用例：验证导出压缩包。预期结果：通过。",
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    for (const [index, current] of cases.entries()) {
      expected = current.expected;
      const result = await semanticSearch(database, env, "u", { query: current.query });
      const note = result.notes?.find((entry) => entry.id === notes[index]);
      expect(note?.semanticSnippet).toBe(current.expected);
      expect(note?.semanticEvidenceType).toBe("direct");
      expect(note?.semanticEvidence?.anchor).toMatchObject({
        kind: "text",
        quote: current.expected,
      });
    }

    expected = "";
    const negative = await semanticSearch(database, env, "u", { query: "如何验证导出压缩包" });
    expect(
      negative.notes?.find((entry) => entry.id === distractor)?.semanticSnippet,
    ).toBeUndefined();
  } finally {
    database.close();
    await provider.stop(true);
  }
});

test("equal rerank scores still require matching values and operations", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { texts } = (await request.json()) as { texts: string[] };
        return Response.json(texts.map((_, index) => ({ index, score: 0.8 })));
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
    const note = createNote(
      database,
      "u",
      "b",
      "导出与压缩包",
      [
        "## 导出限制",
        "",
        "普通导出上限 124 MiB。",
        "",
        "管理员导出上限 512 MiB。",
        "",
        "## 压缩包操作",
        "",
        "运行 `bun run export` 导出压缩包。",
        "",
        "运行 `unzip -t archive.zip` 验证压缩包。",
      ].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    const normal = await semanticSearch(database, env, "u", {
      query: "普通导出上限是多少",
    });
    const normalSnippet = normal.notes?.find((entry) => entry.id === note)?.semanticSnippet;
    expect(normalSnippet).toContain("124 MiB");
    expect(normalSnippet).not.toContain("512 MiB");

    const admin = await semanticSearch(database, env, "u", {
      query: "管理员导出上限是多少",
    });
    const adminSnippet = admin.notes?.find((entry) => entry.id === note)?.semanticSnippet;
    expect(adminSnippet).toContain("512 MiB");
    expect(adminSnippet).not.toContain("124 MiB");

    const verify = await semanticSearch(database, env, "u", {
      query: "如何验证压缩包",
    });
    const verifySnippet = verify.notes?.find((entry) => entry.id === note)?.semanticSnippet;
    expect(verifySnippet).toContain("unzip -t archive.zip");
    expect(verifySnippet).not.toContain("bun run export");
  } finally {
    database.close();
    await provider.stop(true);
  }
});
