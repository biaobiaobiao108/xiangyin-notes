import { expect, test } from "bun:test";
import { projectSemanticSource, semanticChunks } from "../server/semantic-chunks";
import { selectSemanticEvidence, semanticEvidenceTypeFor } from "../server/semantic-evidence";

const config = {
  chunkSize: 512,
  chunkStrategy: "fixed",
  documentPrefix: "搜索：",
} as const;

const wikiText = () => "";

function select(markdown: string, query: string) {
  const source = projectSemanticSource(markdown, wikiText, true);
  const [chunk] = semanticChunks("手册", source.text, config);
  return selectSemanticEvidence(
    "手册",
    source,
    config,
    [{ ordinal: 0, score: 1, text: chunk.text }],
    query,
  );
}

function selectStructured(markdown: string, query: string) {
  const source = projectSemanticSource(markdown, wikiText, true);
  return selectSemanticEvidence(
    "手册",
    source,
    config,
    [
      {
        ordinal: 0,
        score: 1,
        text: "\n" + source.text,
        range: { start: 0, end: source.text.length },
      },
    ],
    query,
  );
}

const cases = [
  {
    name: "recipe",
    markdown: "## 番茄\n\n先将番茄切块，再打散鸡蛋翻炒。",
    query: "如何切番茄",
    expected: "先将番茄切块，再打散鸡蛋翻炒。",
  },
  {
    name: "travel",
    markdown: "## 京都\n\n京都建议玩 3 天。",
    query: "京都建议玩多久",
    expected: "京都建议玩 3 天。",
  },
  {
    name: "api",
    markdown: "## 请求配置\n\n请求超时时间为 30 秒。",
    query: "请求超时时间多久",
    expected: "请求超时时间为 30 秒。",
  },
  {
    name: "database",
    markdown: "## 事务\n\n执行 ROLLBACK 回滚事务。",
    query: "如何回滚事务",
    expected: "执行 ROLLBACK 回滚事务。",
  },
  {
    name: "markdown",
    markdown: "## 表格\n\n使用 Markdown 表格语法：`| 列名 | 说明 |`",
    query: "如何写表格",
    expected: "使用 Markdown 表格语法：| 列名 | 说明 |",
  },
];

test.each(cases)(
  "answers $name notes without window or fixture assumptions",
  ({ markdown, query, expected }) => {
    const result = select(markdown, query);
    expect(result.direct).toBe(true);
    expect(result.semanticSnippet).toBe(expected);
    expect(semanticEvidenceTypeFor(result)).toBe("direct");
  },
);

test.each(cases)(
  "uses the same generic intent for structured $name evidence",
  ({ markdown, query, expected }) => {
    const result = selectStructured(markdown, query);
    expect(result.direct).toBe(true);
    expect(result.semanticSnippet).toBe(expected);
    expect(semanticEvidenceTypeFor(result)).toBe("direct");
  },
);

test("does not treat a test description as an answer", () => {
  const result = select(
    "## 测试记录\n\n测试用例：验证导出压缩包。预期结果：通过。",
    "如何验证导出压缩包",
  );
  expect(result.direct).not.toBe(true);
});

test("classifies a non-answering excerpt as related evidence", () => {
  const result = select("## 番茄\n\n番茄很常见。", "如何保存番茄");
  expect(result.direct).not.toBe(true);
  expect(result.semanticSnippet).toContain("番茄很常见");
  expect(semanticEvidenceTypeFor(result)).toBe("related");
});

test("classifies heading-only and missing evidence", () => {
  expect(semanticEvidenceTypeFor({ semanticEvidence: { version: 1, heading: ["导出"] } })).toBe(
    "heading",
  );
  expect(semanticEvidenceTypeFor({ semanticEvidence: { version: 1 } })).toBeUndefined();
});
