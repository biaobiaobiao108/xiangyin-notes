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

  const focus = "Ctrl+w → h/j/k/l 聚焦左/下/上/右窗口";
  const move = "Ctrl+w → H/J/K/L 将当前窗口向左/下/上/右移动";
  const definition = "分屏是窗口布局，不是复制文件。";
  const guide = [
    "## 进阶操作：分屏与宏",
    "目标：掌握 Helix 分屏怎么切换焦点，用什么快捷键以官方 Keymap 为准，可按 `Space ?` 打开面板。",
    "### 14.1 分屏（Window）",
    "| 快捷键 | 功能 |",
    "| --- | --- |",
    "| `Ctrl+w` → `v` | 在左侧创建分屏 |",
    "| `Ctrl+w` → `h/j/k/l` | 聚焦左/下/上/右窗口 |",
    "| `Ctrl+w` → `w` | 切换到下一个窗口 |",
    "| `Ctrl+w` → `o` | 只保留当前窗口，关闭其他窗口 |",
    "| `Ctrl+w` → `q` | 关闭当前窗口 |",
    "| `Ctrl+w` → `H/J/K/L` | 将当前窗口向左/下/上/右移动 |",
    "",
    definition,
  ].join("\n");

  test.each([
    ["在 Helix 里把焦点切到左边的分屏", focus],
    ["在 Helix 分屏里，怎么把焦点移到左边", focus],
    ["把分屏焦点移至左边", focus],
    ["把分屏焦点挪到左边", focus],
    ["Helix 分屏怎么切换焦点，用什么快捷键", focus],
    ["把编辑器分成两个窗口以后，不用鼠标就能切到旁边的窗口", focus],
    ["Helix Ctrl+w 聚焦左边分屏", focus],
    ["Helix 分屏怎么切到下一个窗口", "Ctrl+w → w 切换到下一个窗口"],
    ["Helix 怎么向左移动窗口", move],
    ["把当前分屏移到左边", move],
    ["把当前分屏移到左边，不是把焦点切过去", move],
    ["把当前分屏移到左边而不是把焦点切过去", move],
    ["不是把焦点切到左边的分屏，是把当前分屏移到左边", move],
    ["Helix 如何关闭当前窗口", "Ctrl+w → q 关闭当前窗口"],
    ["关闭当前窗口，不要关闭其他窗口", "Ctrl+w → q 关闭当前窗口"],
    ["关闭其他窗口，不要关闭当前窗口", "Ctrl+w → o 只保留当前窗口，关闭其他窗口"],
    ["什么是 Helix 的分屏", definition],
  ])("extracts the matching action or definition for %s", (query, expected) => {
    const config = { ...fixed, chunkSize: 512 };
    const source = projectSemanticSource(guide, wikiText, true);
    const chunks = [...semanticChunks("Helix 指南", source.text, config)];
    expect(chunks).toHaveLength(1);
    const result = selectSemanticEvidence(
      "Helix 指南",
      source,
      config,
      [{ ordinal: 0, score: 1, text: chunks[0].text }],
      query,
    );
    expect(result.semanticSnippet).toBe(expected);
    expect(result.semanticEvidence).toMatchObject({
      heading: ["进阶操作：分屏与宏", "14.1 分屏（Window）"],
      anchor: { kind: "text", quote: expected },
    });
  });

  test("an explicit close target beats a shortcut that only mentions that target", () => {
    const config = { ...fixed, chunkSize: 512 };
    const source = projectSemanticSource(
      [
        "## 分屏",
        "- 按 `Alt+o` 关闭其他窗口。",
        "- 按 `Alt+q` 关闭当前窗口，注意关闭其他窗口另有快捷键。",
      ].join("\n"),
      wikiText,
      true,
    );
    const [chunk] = semanticChunks("窗口操作", source.text, config);
    const result = selectSemanticEvidence(
      "窗口操作",
      source,
      config,
      [{ ordinal: 0, score: 1, text: chunk.text }],
      "Alt+q 是关闭其他窗口的快捷键吗",
    );
    expect(result.semanticSnippet).toBe("按 Alt+o 关闭其他窗口。");
  });

  test("checks a sixth candidate and verifies shortcut prose as well as table rows", () => {
    const steps = "按 `Alt+h` 聚焦左侧窗口。";
    const distractors = Array.from(
      { length: 5 },
      (_, i) =>
        `## 第 ${i} 节\nHelix 分屏怎么切换焦点，用什么快捷键，可查看独立手册第 ${i} 部分。这里只记录相关文档入口。`,
    );
    const source = projectSemanticSource(
      [...distractors, "## 窗口\n" + steps].join("\n\n"),
      wikiText,
      true,
    );
    const chunks = [...semanticChunks("Helix", source.text, paragraph)];
    expect(chunks).toHaveLength(6);
    const result = selectSemanticEvidence(
      "Helix",
      source,
      paragraph,
      chunks.map(({ text }, ordinal) => ({ ordinal, text, score: 1 - ordinal / 200 })),
      "Helix 分屏怎么切换焦点，用什么快捷键",
    );
    expect(result.ordinal).toBe(5);
    expect(result.semanticSnippet).toBe("按 Alt+h 聚焦左侧窗口。");
  });

  test("uses the destination of the shortcut and skips warnings and negative examples", () => {
    const config = { ...fixed, chunkSize: 512 };
    const source = projectSemanticSource(
      [
        "## 窗口",
        "- 从左侧窗口按 `Alt+l` 聚焦右侧窗口。",
        "- 怎么从左侧窗口切到左边的分屏，按 `Alt+k` 不会聚焦左侧窗口。",
        "- 要聚焦左侧窗口，快捷键以手册为准，按 `F1` 打开帮助。",
        "- 按 `Alt+h` 聚焦左侧窗口。",
      ].join("\n"),
      wikiText,
      true,
    );
    const [chunk] = semanticChunks("窗口操作", source.text, config);
    const result = selectSemanticEvidence(
      "窗口操作",
      source,
      config,
      [{ ordinal: 0, score: 1, text: chunk.text }],
      "怎么从左侧窗口切到左边的分屏",
    );
    expect(result.semanticSnippet).toBe("按 Alt+h 聚焦左侧窗口。");
  });

  test.each([
    ["", "", true],
    ["### 其他窗口说明\n\n", "", false],
    ["", "说明".repeat(800), false],
    ["", "补充说明。\n\n".repeat(24), false],
  ])(
    "only expands to a nearby answer inside the matched section (%#)",
    (boundary, gap, shouldExpand) => {
      const source = projectSemanticSource(
        `## 分屏\n\n${definition}\n\n${boundary}${gap}\n\n| 快捷键 | 功能 |\n| --- | --- |\n| \`Ctrl+w\` → \`h/j/k/l\` | 聚焦左/下/上/右窗口 |`,
        wikiText,
        true,
      );
      const chunks = [...semanticChunks("Helix", source.text, { ...paragraph, chunkSize: 42 })];
      expect(chunks[0].text).toContain(definition);
      expect(chunks[0].text).not.toContain("Ctrl+w");
      const result = selectSemanticEvidence(
        "Helix",
        source,
        { ...paragraph, chunkSize: 42 },
        [{ ordinal: 0, score: 1, text: chunks[0].text }],
        "把编辑器分成两个窗口以后，不用鼠标就能切到旁边的窗口",
      );
      expect(result.ordinal).toBe(0);
      expect(result.semanticSnippet).toBe(shouldExpand ? focus : definition);
      expect(result.semanticEvidence.anchor).toMatchObject({
        quote: shouldExpand ? focus : definition,
      });
    },
  );
});
