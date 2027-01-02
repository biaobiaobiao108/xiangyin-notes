import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Marked } from "marked";
import { createXiangyingMarked, lexXiangyingMarkdown } from "../shared/markdown-lexer";
import { countMarkdownStats } from "../shared/markdown-stats";
import { countTextStats } from "../shared/text-stats";
import { preserveEscapedHashtagsForEditor } from "../shared/tags";
import { formatWikiLink } from "../shared/wiki-links";
import { countEditorText } from "../app/editor-metrics";
import { countEditorDocumentText } from "../app/editor-text-stats";
import { createMarkdownExtension } from "../app/editor/markdown-config";
import { CalloutNode } from "../app/editor/callout-node";
import { WikiLinkNode } from "../app/editor/wiki-link-node";
import { ImageNode } from "../app/editor/image-node";
import { createTableExtensions } from "../app/editor/table-extensions";

function countHeadlessDocument(markdown: string) {
  const editor = new Editor({
    element: null,
    extensions: [
      StarterKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      ...createTableExtensions(),
      createMarkdownExtension(),
      CalloutNode,
      WikiLinkNode,
      ImageNode,
    ],
    content: markdown.trim()
      ? preserveEscapedHashtagsForEditor(markdown)
      : { type: "doc", content: [{ type: "paragraph" }] },
    contentType: "markdown",
  });
  try {
    return countEditorDocumentText(editor.state.doc, new WeakMap());
  } finally {
    editor.destroy();
  }
}

describe("shared text counting", () => {
  test("keeps grapheme boundaries and word runs across long simple spans", () => {
    const run = "abcdefghij";
    expect(countTextStats("é" + run + "\u0301" + run + "\u2060x")).toEqual({
      wordCount: 1,
      characterCount: 22,
    });
    expect(countTextStats("\u0600" + run + "1️⃣" + run + "👨‍👩‍👧‍👦")).toEqual({
      wordCount: 4,
      characterCount: 22,
    });
  });

  test("preserves the editor export and existing grapheme rules", () => {
    expect(countEditorText).toBe(countTextStats);
    expect(countTextStats("你好，cafe\u0301 42 👨‍👩‍👧‍👦！")).toEqual({
      wordCount: 5,
      characterCount: 11,
    });
    expect(countTextStats("  \n\t")).toEqual({ wordCount: 0, characterCount: 0 });
    expect(countTextStats("#\u2060标签 word\u2060run")).toEqual(countTextStats("#标签 wordrun"));
    expect(countTextStats("🇨🇳🇺🇸1️⃣2️⃣")).toEqual({ wordCount: 4, characterCount: 4 });
  });
});

test("list tokens agree with Marked for simple lists and ambiguous continuations", () => {
  const standard = new Marked();
  for (const source of [
    "- 甲\n- 乙\n\n## 标题",
    "* a **strong**\n* b [link][ref]\n\n[ref]: https://example.org",
    "+ a\n+ b\n",
    "- a\n\n- b",
    "- a\n  - child\n- b",
    "- a\n- [x] done",
    "- a\n- b\ncontinuation",
    "- a  \n- b\n\n    code",
    "- a\n- b\n\n  more",
    "- a\n- b\n\n1. numbered",
  ])
    expect(lexXiangyingMarkdown(source)).toEqual(standard.lexer(source));
});

test("extension boundaries leave GFM email addresses and escaped quotes intact", () => {
  expect(createXiangyingMarked().parse("联系 a_b@example.org")).toContain(
    'href="mailto:a_b@example.org"',
  );
  const escaped = "\\> [!TIP]\n> 正文";
  expect(countMarkdownStats(escaped).wordCount).toBe(3);
  expect(countHeadlessDocument(escaped).wordCount).toBe(3);
});

describe("Markdown statistics", () => {
  test.each([
    "",
    " \n\t ",
    "# 标题\n\n正文 **判断：**已知人物。",
    "你好 cafe\u0301 👨‍👩‍👧‍👦 ✨ 123",
    "one**two**three\n\nfour",
    "- 第一项\n  - 子项\n- [x] done\n- [ ] pending",
    "> 引用\n>\n> 第二段\n\n> [!TIP]\n> **提示：**中文\n>\n> - 列表",
    "`**bold** &amp; <div>`\n\n```md\n# literal\n![alt](url)\n&lt; &amp;\n```",
    "    indented **code**\n    <span>literal</span>",
    "| 表头 | Second |\n| --- | --- |\n| **内容** | [label](https://example.com/path) |",
    '[显示文字](https://example.com/very-long-url "标题") [引用][ref]\n\n[ref]: https://example.com/reference',
    "[[11111111-1111-4111-8111-111111111111|目标]] [[11111111-1111-4111-8111-111111111111|目标|显示别名]] [[22222222-2222-4222-8222-222222222222|目标|别名]]",
    formatWikiLink("11111111-1111-4111-8111-111111111111", "含]分隔符", "含]别名"),
    "![图片说明不计](https://example.com/image.png)",
    "before ![alt](https://example.com/image.png) after",
    "&lt; &gt; &quot; &amp; &amp;lt; &#65; &nbsp;",
    "\\#标签 \\*文字\\* #真实标签",
    "one  \ntwo\nthree\n\n---",
  ])("agrees with the editor document for %j", (markdown) => {
    const actual = countMarkdownStats(markdown);
    const editor = countHeadlessDocument(markdown);
    expect(actual.textCharacterCount).toBe(editor.characterCount);
    expect(actual.wordCount).toBe(editor.wordCount);
    expect(actual).not.toHaveProperty("markdownCharacterCount");
  });

  test("counts rendered graphemes and words while excluding syntax and whitespace", () => {
    const markdown = "# e\u0301 😀\n";
    expect(countMarkdownStats(markdown)).toEqual({
      textCharacterCount: 2,
      wordCount: 2,
    });
  });

  test("counts wiki-link display names and excludes image descriptions and URLs", () => {
    expect(
      countMarkdownStats(
        "[[11111111-1111-4111-8111-111111111111|long target|别名]]\n\n![说明](https://example.com/p.png)",
      ),
    ).toMatchObject({ textCharacterCount: 2, wordCount: 2 });
  });

  // Browser HTML uses a DOM parser; a headless Tiptap editor deliberately keeps
  // HTML literal. These test the server HTML parser policy independently.
  test.each([
    ["<p>Hello <b>world</b></p><p>你好</p>", "Hello world\n你好"],
    ["<span>A &amp; B &#65; &nbsp; &copy; &amp;lt;</span>", "A & B A \u00a0 © &lt;"],
    ['<p>a<img src="x" alt="description">b</p>', "a\nb"],
    ["<div>before<script>not counted</script><style>.hidden{}</style>after</div>", "beforeafter"],
    ["<span>a<!-- comment -->b</span>", "ab"],
    ["<enter foo bar>", "<enter foo bar>"],
    ["<p>**literal markup**</p>", "**literal markup**"],
    ["<span>e\u0301 &quot;quoted&quot;</span>", 'e\u0301 "quoted"'],
  ])("extracts text from HTML token %j", (markdown, text) => {
    const expected = countTextStats(text);
    expect(countMarkdownStats(markdown)).toMatchObject({
      textCharacterCount: expected.characterCount,
      wordCount: expected.wordCount,
    });
  });

  test("keeps inline HTML adjacent text in the same word", () => {
    expect(countMarkdownStats("one<b>two</b>three")).toMatchObject({
      textCharacterCount: 11,
      wordCount: 1,
    });
  });

  test("handles runs of unclosed inline tags without counting their markup", () => {
    expect(countMarkdownStats(`text${"<span>".repeat(1000)}`)).toMatchObject({
      textCharacterCount: 4,
      wordCount: 1,
    });
  });

  test("handles unclosed strong delimiters with many backslashes in linear time", () => {
    const startedAt = performance.now();
    const markdown = "**" + "\\\\".repeat(32) + "a";
    const stats = countMarkdownStats(markdown);
    expect(performance.now() - startedAt).toBeLessThan(100);
    expect(stats.wordCount).toBe(1);
  });
});

test("saved body counts match independent Markdown statistics", () => {
  for (const source of [
    "中文 English 123，。\n\n## 标题\n\n**内容**",
    "> [!NOTE]\n> 测试",
    "[[12345678-1234-1234-1234-123456789abc|标题|别名]]",
    "\\#tag 👩‍💻 e\u0301",
    "- [x] 完成\n- [ ] 进行中",
    "|甲|乙|\n|-|-|\n|a|b|",
  ]) {
    expect(countMarkdownStats(source, lexXiangyingMarkdown(source))).toEqual(
      countMarkdownStats(source),
    );
  }
});

test("common prose counts match grapheme segmentation at punctuation and script boundaries", () => {
  for (const text of [
    "ABC123中文：A-b2！ 0_0",
    "一鿿，。！？、；：“”‘’（）《》",
    "\t  \nword\r\n2名 #标签",
    Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join(""),
  ]) {
    expect(countTextStats(text)).toEqual(countTextStats(text + "\u2060"));
  }
});
