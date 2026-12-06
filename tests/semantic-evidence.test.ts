import { describe, expect, test } from "bun:test";
import { projectSemanticSource, semanticChunks, textCharacters } from "../server/semantic-chunks";
import { queryWindowActionMatchers, selectSemanticEvidence } from "../server/semantic-evidence";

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

  test("all-direction queries reject single-direction evidence", () => {
    const allDirections = queryWindowActionMatchers("所有方向移动窗口")?.[0];
    expect(allDirections).toBeDefined();
    expect(allDirections?.("Ctrl+w → h 向左移动窗口")).toBe(false);
    expect(allDirections?.("Ctrl+w → l 向右移动窗口")).toBe(false);
    expect(allDirections?.("Ctrl+w → H/J/K/L 将当前窗口向左/下/上/右移动")).toBe(true);

    const switchAll = queryWindowActionMatchers("四个方向切换窗格")?.[0];
    expect(switchAll).toBeDefined();
    expect(switchAll?.("Ctrl+w → l 切换到右侧窗格")).toBe(false);
    expect(switchAll?.("Ctrl+w → h/j/k/l 聚焦左/下/上/右窗格")).toBe(true);

    const left = queryWindowActionMatchers("向左移动窗口")?.[0];
    expect(left).toBeDefined();
    expect(left?.("Ctrl+w → h 向左移动窗口")).toBe(true);
    expect(left?.("Ctrl+w → l 向右移动窗口")).toBe(false);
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

  test.each([
    {
      query: "如何验证导出压缩包",
      topic: "导出文件",
      distractor: "验证导出压缩包前，请先阅读常见问题和注意事项。",
      passage: "- 运行 `unzip -t archive.zip` 验证导出压缩包。",
      expected: "运行 unzip -t archive.zip 验证导出压缩包。",
    },
    {
      query: "How do I enable dark mode?",
      topic: "Appearance",
      distractor: "How do I enable dark mode? See the preferences guide for more information.",
      passage: "1. Open Settings and select Dark mode under Appearance.",
      expected: "Open Settings and select Dark mode under Appearance.",
    },
    {
      query: "附件链接多久过期",
      topic: "附件分享",
      distractor: "后台保留附件链接的访问日志 30 天。",
      passage: "附件链接在创建 15 分钟后过期。",
      expected: "附件链接在创建 15 分钟后过期。",
    },
    {
      query: "上传附件的大小上限是多少",
      topic: "附件限额",
      distractor: "每次上传附件最多可选择 10 个文件。",
      passage: "| 项目 | 上限 |\n| --- | --- |\n| 单个上传附件的大小 | 25 MiB |",
      expected: "单个上传附件的大小 25 MiB",
    },
    {
      query: "导入任务失败后重试几次",
      topic: "后台任务",
      distractor: "导入任务失败后等待 10 秒再重试。",
      passage: "导入任务失败时最多重试 3 次。",
      expected: "导入任务失败时最多重试 3 次。",
    },
    {
      query: "What is a write-ahead log?",
      topic: "Storage reliability",
      distractor: "See the second chapter for an overview of the write-ahead log.",
      passage: "A write-ahead log is a record of changes written before updating data files.",
      expected: "A write-ahead log is a record of changes written before updating data files.",
    },
    {
      query: "如何配置预演的队列和写入路径",
      topic: "上线",
      distractor: "为预演指定队列和写入路径：",
      passage: "```sh\nQUEUE=staging \\\nOUTPUT_PATH=./preview \\\n./deploy --dry-run\n```",
      expected: "QUEUE=staging \\ OUTPUT_PATH=./preview \\ ./deploy --dry-run",
    },
  ])(
    "extracts a grounded answer outside the window domain ($query)",
    ({ query, topic, distractor, passage, expected }) => {
      const config = { ...fixed, chunkSize: 512 };
      const source = projectSemanticSource(
        `## 概述\n\n${query.replace(/[?？]$/u, "")}？请参考下面的说明。\n\n## ${topic}\n\n${distractor}\n\n${passage}`,
        wikiText,
        true,
      );
      const [chunk] = semanticChunks("手册", source.text, config);
      const result = selectSemanticEvidence(
        "手册",
        source,
        config,
        [{ ordinal: 0, text: chunk.text, score: 1 }],
        query,
      );
      expect(result.semanticSnippet).toBe(expected);
      expect(result.semanticEvidence).toMatchObject({
        heading: [topic],
        anchor: { kind: "text", quote: expected },
      });
    },
  );

  test("does not treat an unrelated duration as an answer to an expiration question", () => {
    const config = { ...fixed, chunkSize: 512 };
    const source = projectSemanticSource(
      "## 附件链接\n\n附件链接多久过期？设置随账户而异。\n\n附件链接的访问日志会保留 30 天。",
      wikiText,
      true,
    );
    const [chunk] = semanticChunks("分享", source.text, config);
    const result = selectSemanticEvidence(
      "分享",
      source,
      config,
      [{ ordinal: 0, text: chunk.text, score: 1 }],
      "附件链接多久过期",
    );
    expect(result.semanticSnippet).toContain("设置随账户而异");
    expect(result.semanticSnippet).not.toContain("30 天");
  });

  test.each([true, false])(
    "source commands may use a matching section as context (%s)",
    (sameSection) => {
      const config = { ...paragraph, chunkSize: 42 };
      const source = projectSemanticSource(
        `## 验证导出压缩包\n\n运行以下命令验证导出压缩包：\n\n${sameSection ? "" : "## 检查下载目录\n\n"}\`\`\`sh\n# 如何验证导出压缩包：以下操作仅用于演示\nunzip -t archive.zip\n\`\`\``,
        wikiText,
        true,
      );
      const [chunk] = semanticChunks("手册", source.text, config);
      expect(chunk.text).not.toContain("unzip");
      const result = selectSemanticEvidence(
        "手册",
        source,
        config,
        [{ ordinal: 0, text: chunk.text, score: 1 }],
        "如何验证导出压缩包",
      );
      if (sameSection) {
        expect(result.semanticSnippet).toBe("unzip -t archive.zip");
        expect(result.semanticEvidence).toMatchObject({
          heading: ["验证导出压缩包"],
          anchor: { kind: "text", quote: "unzip -t archive.zip" },
        });
      } else {
        expect(result.semanticSnippet).not.toContain("unzip");
      }
    },
  );

  test("code blocks require code or an adjacent concrete instruction", () => {
    const config = { ...paragraph, chunkSize: 512 };
    const check = (introduction: string, code: string, language = "sh") => {
      const source = projectSemanticSource(
        `## 验证导出压缩包\n\n${introduction}\n\n\`\`\`${language}\n${code}\n\`\`\``,
        wikiText,
        true,
      );
      const [chunk] = semanticChunks("手册", source.text, config);
      return selectSemanticEvidence(
        "手册",
        source,
        config,
        [{ ordinal: 0, text: chunk.text, score: 1 }],
        "如何验证导出压缩包",
      );
    };

    const headingOnly = check("", "rm -rf archive.zip");
    expect(headingOnly.direct).not.toBe(true);

    const genericIntroduction = check("请参考下面示例：", "unzip -t archive.zip");
    expect(genericIntroduction.direct).not.toBe(true);

    const negatedIntroduction = check("不要运行以下命令：", "rm -rf archive.zip");
    expect(negatedIntroduction.direct).not.toBe(true);

    const proseBlock = check("运行以下命令验证导出压缩包：", "先打开设置，再选择导出");
    expect(proseBlock.direct).not.toBe(true);

    const concreteIntroduction = check("运行以下命令验证导出压缩包：", "unzip -t archive.zip");
    expect(concreteIntroduction.direct).toBe(true);
    expect(concreteIntroduction.semanticSnippet).toBe("unzip -t archive.zip");

    const shellLineComment = check("", 'echo "done" # 如何验证导出压缩包');
    expect(shellLineComment.direct).not.toBe(true);

    const javascriptLineComment = check("", 'console.log("hello"); // 如何验证导出压缩包', "js");
    expect(javascriptLineComment.direct).not.toBe(true);

    const javascriptBlockComment = check(
      "",
      'console.log("hello"); /* 如何验证导出压缩包 */',
      "js",
    );
    expect(javascriptBlockComment.direct).not.toBe(true);

    const shellBetweenCommands = check(
      "",
      'echo "done"\n# 如何验证导出压缩包\nunzip -t archive.zip',
    );
    expect(shellBetweenCommands.direct).not.toBe(true);

    const realCommandWithComment = check("", "unzip -t 导出压缩包.zip # 如何验证导出压缩包");
    expect(realCommandWithComment.direct).toBe(true);
  });

  test("keeps the command after a line comment when matching code evidence", () => {
    const config = { ...fixed, chunkSize: 512 };
    const source = projectSemanticSource(
      [
        "## 安装",
        "",
        "运行以下命令安装：",
        "",
        "```sh",
        'echo "准备开始" # 初始化',
        "bun install",
        "```",
      ].join("\n"),
      wikiText,
      true,
    );
    const [chunk] = semanticChunks("安装手册", source.text, config);
    const result = selectSemanticEvidence(
      "安装手册",
      source,
      config,
      [{ ordinal: 0, score: 1, text: chunk.text }],
      "如何安装 Bun",
    );
    expect(result.direct).toBe(true);
    expect(result.codeText).toContain("bun install");
  });

  test("assesses all shortlisted chunks even without a recognized question pattern", () => {
    const distractors = Array.from(
      { length: 5 },
      (_, index) => `## 归档 ${index}\n一般审计说明。${"供后续人工核对。".repeat(6)}`,
    );
    const answer = "每次变更都写入独立的审计记录。";
    const source = projectSemanticSource(
      [...distractors, "## 留存\n" + answer].join("\n\n"),
      wikiText,
      true,
    );
    const chunks = [...semanticChunks("变更管理", source.text, paragraph)];
    const shortlist = chunks
      .map(({ text }, ordinal) => ({ ordinal, text, score: 1 - ordinal / 200 }))
      .filter(({ text }) => text.includes("一般审计说明") || text.includes(answer));
    expect(shortlist).toHaveLength(6);
    const result = selectSemanticEvidence("变更管理", source, paragraph, shortlist, "变更审计记录");
    expect(result.semanticSnippet).toBe(answer);
    expect(result.ordinal).toBe(shortlist[5].ordinal);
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

  test("does not reject a real answer because the note is labelled as a test record", () => {
    const config = { ...fixed, chunkSize: 512 };
    const source = projectSemanticSource(
      ["## 测试记录", "测试记录：Ctrl+w → q 关闭当前窗口。", "测试记录：已通过，不能回归。"].join(
        "\n",
      ),
      wikiText,
      true,
    );
    const [chunk] = semanticChunks("窗口操作", source.text, config);
    const result = selectSemanticEvidence(
      "窗口操作",
      source,
      config,
      [{ ordinal: 0, score: 1, text: chunk.text }],
      "如何关闭当前窗口",
    );
    expect(result.direct).toBe(true);
    expect(result.semanticSnippet).toContain("Ctrl+w → q 关闭当前窗口");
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
