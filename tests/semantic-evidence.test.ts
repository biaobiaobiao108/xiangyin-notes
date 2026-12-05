import { describe, expect, test } from "bun:test";
import { projectSemanticSource, semanticChunks, textCharacters } from "../server/semantic-chunks";
import { selectSemanticEvidence } from "../server/semantic-evidence";

const wikiText = () => "资料 别名";

describe("semantic evidence", () => {
  const body = [
    "## 实战",
    "",
    "段落含 **加粗文字**、👩🏽‍💻、é 与两  个空格。另有 [外链](https://example.test)。",
    "",
    "- 列表第一项",
    "- 列表第二项",
    "",
    "| 名称 | 说明 |",
    "| --- | --- |",
    "| 源码 | 保留这一行 |",
    "",
    "```mermaid",
    "flowchart LR",
    "  A-->B",
    "```",
    "",
    "<div>可见&nbsp;HTML</div>",
  ].join("\n");
  const paragraph = {
    chunkSize: 64,
    chunkStrategy: "paragraph",
    documentPrefix: "搜索：",
  } as const;
  const fixed = { ...paragraph, chunkStrategy: "fixed" } as const;

  test("replays frozen grapheme chunks and keeps structural provenance out of embedding inputs", () => {
    const indexed = projectSemanticSource(body, wikiText, false);
    const evidence = projectSemanticSource(body, wikiText, true);
    expect(evidence.text).toBe(indexed.text);
    const inputs = (config: typeof fixed | typeof paragraph) =>
      Array.from(semanticChunks("周报", evidence.text, config), (item) => item.text);
    expect(inputs(fixed)).toEqual([
      "搜索：周报\n实战 段落含 加粗文字、👩🏽‍💻、é 与两 个空格。另有 外链。 列表第一项 列表第二项 名称 说明 源码 保留这一行 f",
      "搜索：周报\n这一行 flowchart LR A-->B 可见 HTML",
    ]);
    expect(inputs(paragraph)).toEqual([
      "搜索：周报\n实战\n段落含 加粗文字、👩🏽‍💻、é 与两 个空格。另有 外链。\n列表第一项\n列表第二项\n名称 说明\n源码 保留这一行",
      "搜索：周报\nflowchart LR\nA-->B\n可见 HTML",
    ]);
    expect(evidence.spans.filter((span) => span.kind === "diagram")).toHaveLength(1);
    expect(evidence.spans.filter((span) => span.kind === "table")).toHaveLength(2);
    expect(evidence.spans.filter((span) => span.kind === "list")).toHaveLength(2);
  });

  test("improves complete prose excerpts and keeps ordinary diagram searches free of source", () => {
    const source = projectSemanticSource(body, wikiText, true);
    const chunks = [...semanticChunks("周报", source.text, paragraph)];
    const evidence = selectSemanticEvidence(
      "周报",
      source,
      paragraph,
      [
        { ordinal: 1, text: chunks[1].text, score: 0.83 },
        { ordinal: 0, text: chunks[0].text, score: 0.81 },
      ],
      "列表第二项",
    );
    expect(evidence.semanticSnippet).toBe("列表第二项");
    expect(evidence.semanticEvidence).toMatchObject({
      version: 1,
      heading: ["实战"],
      anchor: { kind: "text", quote: "列表第二项" },
    });
    const diagram = [{ ordinal: 1, text: chunks[1].text, score: 0.83 }];
    expect(
      selectSemanticEvidence("周报", source, paragraph, diagram, "Mermaid 流程图").semanticSnippet,
    ).toBeUndefined();
    const code = selectSemanticEvidence("周报", source, paragraph, diagram, "Mermaid 流程图源码");
    expect(code.semanticSnippet).toBe("flowchart LR");
    expect(code.semanticEvidence.anchor?.kind).toBe("diagram");
  });

  test("selects complete intersecting sentences and bounds long Unicode excerpts", () => {
    const first = "这是开头的完整说明。";
    const desired = "确认版本 2.0.1 后，在 https://example.test/v2.0.1 查看具体说明。";
    const markdown = first + desired + "最后一条说明。";
    const source = projectSemanticSource(markdown, wikiText, true);
    const chunks = [...semanticChunks("周报", source.text, fixed)];
    const result = selectSemanticEvidence(
      "周报",
      source,
      fixed,
      [{ ordinal: 0, score: 1, text: chunks[0].text }],
      "2.0.1 具体说明",
    );
    expect(result.semanticSnippet).toContain(desired);
    const long = "👩🏽‍💻".repeat(260);
    const largeSource = projectSemanticSource(long, wikiText, true);
    const [chunk] = semanticChunks("周报", largeSource.text, fixed);
    const clipped = selectSemanticEvidence(
      "周报",
      largeSource,
      fixed,
      [{ ordinal: 0, score: 1, text: chunk.text }],
      "用自然语言概括",
    );
    expect(clipped.semanticSnippet?.endsWith("…")).toBe(true);
    expect(textCharacters(clipped.semanticSnippet ?? "").length).toBeLessThanOrEqual(180);
    expect(clipped.semanticSnippet?.length).toBeLessThanOrEqual(1024);
    expect(clipped.semanticEvidence.anchor).toMatchObject({
      quote: (clipped.semanticSnippet ?? "").slice(0, -1),
    });
  });

  test("omits evidence when a stored chunk does not match the current projection", () => {
    const source = projectSemanticSource(body, wikiText, true);
    expect(
      selectSemanticEvidence(
        "周报",
        source,
        fixed,
        [{ ordinal: 0, score: 1, text: "上次保存的内容" }],
        "说明",
      ),
    ).toEqual({ semanticEvidence: { version: 1 }, fallback: "unaligned" });
  });
});
