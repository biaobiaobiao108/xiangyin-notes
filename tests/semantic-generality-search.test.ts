import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import {
  activateStructuredIndex,
  indexOneSemanticNote,
  semanticConfig,
  semanticSearch,
  structuredSemanticConfig,
} from "../server/semantic-search";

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
    while (await indexOneSemanticNote(database, config, new Set(), embed)) {}
    expect(activateStructuredIndex(database, config)).toBe(true);

    for (const [index, current] of cases.entries()) {
      expected = current.expected;
      const result = await semanticSearch(database, env, "u", { query: current.query });
      const note = result.notes?.find((entry) => entry.id === notes[index]);
      expect(note?.semanticSnippet).toBe(current.expected);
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
