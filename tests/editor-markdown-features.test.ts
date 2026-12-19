import { createCommonEditorExtensions } from "../app/editor/common-extensions";
import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Markdown } from "@tiptap/markdown";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { createMarkdownExtension } from "../app/editor/markdown-config";
import { normalizeChineseMarkdownBlockMarkers } from "../app/editor-metrics";
import { Info, Table2 } from "lucide-react";
import { formatPreview } from "../server/core";
import { extractTags, preserveEscapedHashtagsForEditor } from "../shared/tags";
import {
  CalloutNode,
  CALLOUT_TYPES,
  handleCalloutEnter,
  shouldExitCalloutOnEnter,
} from "../app/editor/callout-node";
import {
  CodeBlockDoubleEnter,
  handleCodeBlockDoubleEnter,
  shouldExitCodeBlockOnEnter,
} from "../app/editor/code-block-enter";
import { handleInlineMarkExitOnEnter, InlineMarkExitOnEnter } from "../app/editor/inline-mark-exit";
import { ImageNode } from "../app/editor/image-node";
import {
  createSearchHighlightPlugin,
  findEditorSearchMatchSummary,
  MAX_SEARCH_HIGHLIGHTS,
  searchHighlightPluginKey,
} from "../app/editor-search";
import { isAllowedNoteUri, NoteLink } from "../app/editor/note-link";
import { validNoteLinkDestination } from "../server/note-assets";
import { pastePlainTextIntoCodeBlock } from "../app/editor/code-block-paste";
import { copyPlainText } from "../app/ui/clipboard";
import {
  adjustActiveTableSize,
  getActiveTableContext,
  getActiveTableSnapshot,
  getTableEdgeDragDelta,
  hasTableEdgeDragMoved,
  previewActiveTableSize,
  restoreActiveTableSnapshot,
  snapTableEdgeDrag,
} from "../app/editor/table-edge-commands";
import {
  filterSlashCommandItems,
  findSlashCommandMatch,
  getNextGroupedSlashCommandIndex,
  getNextSlashCommandIndex,
  groupSlashCommandItems,
  insertSlashCommand,
  isSlashCommandImeEscape,
  isSlashCommandImeEvent,
} from "../app/editor/slash-command-menu";
import { createTableExtensions } from "../app/editor/table-extensions";
import { TagDecorationExtension, tagDecorationPluginKey } from "../app/editor/tag-decoration";
import { LongTextWrap, longTextWrapKey } from "../app/editor/long-text-wrap";

function createMarkdownEditor(content: string) {
  return new Editor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        codeBlock: { exitOnTripleEnter: false },
      }),
      CodeBlockDoubleEnter,
      InlineMarkExitOnEnter,
      ...createTableExtensions(),
      createMarkdownExtension(),
      CalloutNode,
      TagDecorationExtension,
      LongTextWrap,
    ],
    content,
    contentType: "markdown",
  });
}

function createSearchState(text: string) {
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { content: "inline*", group: "block" },
      text: { group: "inline" },
    },
    marks: {},
  });
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(text)])]);
  return EditorState.create({ doc, plugins: [createSearchHighlightPlugin()] });
}

describe("escaped hashtag Markdown", () => {
  test("keeps escaped hashtags out of tag metadata after editor round-tripping", () => {
    const source = "C\\#Sharp，话题 \\#技术，标签 #真实标签";
    const editor = createMarkdownEditor(preserveEscapedHashtagsForEditor(source));
    try {
      const serialized = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(serialized).toContain(`#\u2060Sharp`);
      expect(serialized).toContain(`#\u2060技术`);
      expect(extractTags(serialized)).toEqual(["真实标签"]);
    } finally {
      editor.destroy();
    }
  });

  test("preserves escaped hashtag semantics when Markdown text is prepared for paste", () => {
    const pastedText = "话题 \\#技术，标签 #真实标签";
    const editor = createMarkdownEditor(preserveEscapedHashtagsForEditor(pastedText));
    try {
      const serialized = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(serialized).toContain("#\u2060技术");
      expect(extractTags(serialized)).toEqual(["真实标签"]);
    } finally {
      editor.destroy();
    }
  });
});

describe("Chinese Markdown block markers", () => {
  test("parses normalized Chinese markers as native Markdown blocks", () => {
    const source = "＃ 标题\n\n－ 列表\n\n１． 有序\n\n＞ 引用\n\n【　】 待办";
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
        TaskList,
        TaskItem.configure({ nested: true }),
        createMarkdownExtension(),
      ],
      content: normalizeChineseMarkdownBlockMarkers(source),
      contentType: "markdown",
    });

    try {
      expect(editor.state.doc.content.content.map((node) => node.type.name)).toEqual([
        "heading",
        "bulletList",
        "orderedList",
        "blockquote",
        "taskList",
      ]);
    } finally {
      editor.destroy();
    }
  });
});

describe("hashtag editor decorations", () => {
  test("keeps end hashtags decorated across repeated Enter and edits in the new final paragraph", () => {
    const editor = createMarkdownEditor("正文 #Git #Codex #Worktree");
    try {
      const plugin = editor.extensionManager.plugins.find(
        ({ spec }) => spec.key === tagDecorationPluginKey,
      );
      expect(plugin).toBeDefined();
      let state = EditorState.create({
        schema: editor.schema,
        doc: editor.state.doc,
        plugins: [plugin!],
      });
      const decoratedTags = () =>
        (tagDecorationPluginKey.getState(state)?.find() ?? []).map(({ from, to }) =>
          state.doc.textBetween(from, to),
        );
      const expectedTags = ["#Git", "#Codex", "#Worktree"];

      for (let index = 0; index < 2; index += 1) {
        const position = state.doc.content.size - 1;
        state = state.apply(
          state.tr.setSelection(TextSelection.create(state.doc, position)).split(position),
        );
        expect(decoratedTags()).toEqual(expectedTags);
      }

      const newParagraphStart = state.doc.content.size - 1;
      state = state.apply(state.tr.insertText("#After", newParagraphStart));
      expect(decoratedTags()).toEqual([...expectedTags, "#After"]);

      const addedTag = tagDecorationPluginKey.getState(state)!.find().at(-1)!;
      state = state.apply(state.tr.delete(addedTag.from, addedTag.to));
      expect(decoratedTags()).toEqual(expectedTags);
    } finally {
      editor.destroy();
    }
  });
});

describe("long text wrapping", () => {
  test("applies display-only wrapping to long runs and updates it after editing", () => {
    const ordinary = "computeTotalPrice()";
    const identifier = "DashboardConfigurationSettings";
    const longRun = "a".repeat(40);
    const markdown = `${ordinary} \`${identifier}\` ${longRun}`;
    const editor = createMarkdownEditor(markdown);
    try {
      const plugin = editor.extensionManager.plugins.find(
        ({ spec }) => spec.key === longTextWrapKey,
      )!;
      let state = EditorState.create({ doc: editor.state.doc, plugins: [plugin] });
      const wrappedRuns = () =>
        longTextWrapKey
          .getState(state)!
          .find()
          .map(({ from, to }) => state.doc.textBetween(from, to));

      expect(wrappedRuns()).toEqual([identifier, longRun]);
      expect(editor.getMarkdown()).toBe(markdown);

      const { to } = longTextWrapKey.getState(state)!.find().at(-1)!;
      state = state.apply(state.tr.delete(to - 1, to));
      expect(wrappedRuns()).toEqual([identifier]);
      state = state.apply(state.tr.insertText("b", to - 1));
      expect(wrappedRuns()).toEqual([identifier, `${longRun.slice(1)}b`]);
    } finally {
      editor.destroy();
    }
  });
});

describe("slash command inline formatting", () => {
  test.each([
    ["bold", "bold"],
    ["italic", "italic"],
    ["strike", "strike"],
    ["underline", "underline"],
    ["inlineCode", "code"],
  ] as const)("exits %s input mode after Enter", (action, markName) => {
    const editor = createMarkdownEditor("/");
    try {
      const item = filterSlashCommandItems("").find((candidate) => candidate.action === action)!;
      editor.commands.setTextSelection(2);
      insertSlashCommand(editor, { from: 1, to: 2 }, item);

      expect(editor.isActive(markName)).toBe(true);
      editor.view.dispatch(editor.state.tr.insertText("formatted text"));
      expect(
        editor.state.doc.firstChild?.firstChild?.marks.some((mark) => mark.type.name === markName),
      ).toBe(true);

      expect(
        handleInlineMarkExitOnEnter(editor, { key: "Enter", keyCode: 13 } as KeyboardEvent),
      ).toBe(true);
      expect(editor.state.doc.childCount).toBe(2);
      expect(editor.state.storedMarks).toBeNull();
      expect(editor.isActive(markName)).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("does not intercept Enter while an IME is composing", () => {
    const editor = createMarkdownEditor("/");
    try {
      const item = filterSlashCommandItems("").find((candidate) => candidate.action === "bold")!;
      editor.commands.setTextSelection(2);
      insertSlashCommand(editor, { from: 1, to: 2 }, item);

      expect(
        handleInlineMarkExitOnEnter(editor, {
          key: "Enter",
          keyCode: 13,
          isComposing: true,
        } as KeyboardEvent),
      ).toBe(false);
      expect(editor.state.doc.childCount).toBe(1);
      expect(editor.isActive("bold")).toBe(true);
    } finally {
      editor.destroy();
    }
  });

  test("keeps list structure while exiting inline formatting on Enter", () => {
    const editor = createMarkdownEditor("- /");
    try {
      let slashPosition = -1;
      editor.state.doc.descendants((node, position) => {
        if (slashPosition < 0 && node.isText && node.text === "/") slashPosition = position;
      });
      expect(slashPosition).toBeGreaterThan(0);

      const item = filterSlashCommandItems("").find((candidate) => candidate.action === "bold")!;
      editor.commands.setTextSelection(slashPosition + 1);
      insertSlashCommand(editor, { from: slashPosition, to: slashPosition + 1 }, item);
      editor.view.dispatch(editor.state.tr.insertText("formatted text"));

      expect(
        handleInlineMarkExitOnEnter(editor, { key: "Enter", keyCode: 13 } as KeyboardEvent),
      ).toBe(true);
      expect(editor.state.doc.firstChild?.type.name).toBe("bulletList");
      expect(editor.state.doc.firstChild?.childCount).toBe(2);
      expect(editor.state.doc.firstChild?.firstChild?.textContent).toBe("formatted text");
      expect(editor.state.doc.firstChild?.lastChild?.textContent).toBe("");
      expect(editor.isActive("bold")).toBe(false);
    } finally {
      editor.destroy();
    }
  });
});

describe("editor search decorations", () => {
  test("retains an end-of-document match after repeated Enter", () => {
    let state = createSearchState("正文 hit");
    state = state.apply(
      state.tr.setMeta(searchHighlightPluginKey, { type: "query", query: "hit" }),
    );

    for (let index = 0; index < 2; index += 1) {
      const position = state.doc.content.size - 1;
      state = state.apply(
        state.tr.setSelection(TextSelection.create(state.doc, position)).split(position),
      );
    }

    const searchState = searchHighlightPluginKey.getState(state);
    expect(searchState?.totalMatchCount).toBe(1);
    expect(searchState?.matches.map(({ from, to }) => state.doc.textBetween(from, to))).toEqual([
      "hit",
    ]);
    expect(searchState?.decorations.find()).toHaveLength(1);
  });

  test("caps editor search decorations while retaining the total match count", () => {
    const totalMatchCount = MAX_SEARCH_HIGHLIGHTS + 25;
    let state = createSearchState("hit ".repeat(totalMatchCount));
    state = state.apply(
      state.tr.setMeta(searchHighlightPluginKey, { type: "query", query: "hit" }),
    );
    const searchState = searchHighlightPluginKey.getState(state);
    expect(searchState?.matches).toHaveLength(MAX_SEARCH_HIGHLIGHTS);
    expect(searchState?.totalMatchCount).toBe(totalMatchCount);
    expect(searchState?.decorations.find()).toHaveLength(MAX_SEARCH_HIGHLIGHTS);
  });

  test("keeps the first 500 navigable results accurate after an early match is removed", () => {
    const totalMatchCount = MAX_SEARCH_HIGHLIGHTS + 25;
    let state = createSearchState("hit ".repeat(totalMatchCount));
    state = state.apply(
      state.tr.setMeta(searchHighlightPluginKey, { type: "query", query: "hit" }),
    );
    state = state.apply(state.tr.delete(1, 4));
    const searchState = searchHighlightPluginKey.getState(state);
    const expected = findEditorSearchMatchSummary(state.doc, "hit", MAX_SEARCH_HIGHLIGHTS);

    expect(searchState?.matches).toEqual(expected.matches);
    expect(searchState?.matches).toHaveLength(MAX_SEARCH_HIGHLIGHTS);
    expect(searchState?.totalMatchCount).toBe(totalMatchCount - 1);
  });
});

describe("GFM table markdown integration", () => {
  test("does not render Markdown link or image titles as hover tooltips", () => {
    const source =
      '[链接](https://example.com "链接说明")\n\n![图片](https://example.com/image.png "图片说明")';
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ link: false }),
        NoteLink.configure({ openOnClick: false }),
        Markdown,
        ImageNode,
      ],
      content: source,
      contentType: "markdown",
    });
    try {
      const linkTitle = editor.extensionManager.attributes.find(
        (attribute) => attribute.type === "link" && attribute.name === "title",
      );
      expect(linkTitle?.attribute.rendered).toBe(false);
      const renderImageHTML = ImageNode.config.renderHTML as (props: {
        HTMLAttributes: Record<string, unknown>;
      }) => unknown;
      const imageHTML = renderImageHTML({
        HTMLAttributes: { src: "https://example.com/image.png", alt: "图片", title: "图片说明" },
      });
      expect(JSON.stringify(imageHTML)).not.toContain("title");
      const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(markdown).toContain('[链接](https://example.com "链接说明")');
      expect(markdown).toContain('![图片](https://example.com/image.png "图片说明")');
    } finally {
      editor.destroy();
    }
  });

  test("matches the server link policy for protocols Tiptap allows by default", () => {
    for (const destination of [
      "https://example.com/a",
      "http://example.com",
      "HTTPS://example.com",
      "mailto:a@example.com",
      "tel:+8613800000000",
      "#section",
      "/api/notes",
      "../note",
      "//example.com/path",
    ])
      expect(isAllowedNoteUri(destination)).toBe(validNoteLinkDestination(destination));
    for (const destination of [
      "ftp://example.com/file",
      "ftps://example.com/file",
      "callto:+8613800000000",
      "sms:+8613800000000",
      "cid:abc@example.com",
      "xmpp:a@example.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "\u0001javascript:alert(1)",
      " javascript:alert(1)",
    ])
      expect(isAllowedNoteUri(destination)).toBe(validNoteLinkDestination(destination));

    const editor = new Editor({
      extensions: [
        StarterKit.configure({ link: false }),
        NoteLink.configure({ openOnClick: false }),
        Markdown,
      ],
      content:
        "[安全](https://example.com) [文件](ftp://example.com/file) [危险](javascript:alert(1)) [相对](/notes) [邮件](mailto:a@example.com)",
      contentType: "markdown",
    });
    try {
      const doc = JSON.stringify(editor.getJSON());
      expect(doc).toContain('"href":"https://example.com"');
      expect(doc).toContain('"href":"mailto:a@example.com"');
      expect(doc).toContain('"href":"/notes"');
      expect(doc).not.toContain("ftp://example.com");
      expect(doc).not.toContain("javascript:");
      const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(markdown).toContain("[安全](https://example.com)");
      expect(markdown).not.toContain("ftp://example.com");
      expect(markdown).not.toContain("javascript:");
    } finally {
      editor.destroy();
    }
  });

  test("parses and serializes table headers, cells, inline formatting, and alignment", () => {
    const source = "| 名称 | 状态 |\n| :--- | ---: |\n| **阅读** | 待办 |";
    const editor = createMarkdownEditor(source);

    try {
      const table = editor.state.doc.firstChild;
      expect(table?.type.name).toBe("table");
      expect(table?.childCount).toBe(2);
      expect(table?.firstChild?.childCount).toBe(2);
      expect(table?.firstChild?.firstChild?.attrs.align).toBe("left");
      expect(table?.firstChild?.lastChild?.attrs.align).toBe("right");

      const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(markdown.replace(/[ \t]+/gu, " ")).toContain("| 名称 | 状态 |");
      expect(markdown).toContain("**阅读**");
      expect(markdown).toContain(":---");
      expect(markdown).toContain("---:");

      const roundTrip = createMarkdownEditor(markdown);
      try {
        expect(roundTrip.state.doc.firstChild?.type.name).toBe("table");
        expect(roundTrip.state.doc.firstChild?.textContent).toBe(table?.textContent);
      } finally {
        roundTrip.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  test("uses compact default columns and preserves resized widths in Markdown", () => {
    const tableExtension = createTableExtensions().find(
      (extension) => extension.name === "table",
    ) as { options: { resizable: boolean; handleWidth: number; cellMinWidth: number } } | undefined;
    expect(tableExtension?.options.resizable).toBe(true);
    expect(tableExtension?.options.handleWidth).toBe(8);
    expect(tableExtension?.options.cellMinWidth).toBe(96);

    const editor = createMarkdownEditor(
      "| 项目 | 状态 |\n| --- | --- |\n| 一个较长的项目名称 | 已修 |\n| 短项 | 进行中 |\n",
    );
    try {
      let headerCellPosition: number | null = null;
      editor.state.doc.descendants((node, position) => {
        if (headerCellPosition === null && node.type.name === "tableHeader")
          headerCellPosition = position;
      });
      expect(headerCellPosition).not.toBeNull();
      const headerCell = editor.state.doc.nodeAt(headerCellPosition!)!;
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(headerCellPosition!, undefined, {
          ...headerCell.attrs,
          colwidth: [360],
        }),
      );

      const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      const separatorCells = markdown
        .trim()
        .split("\n")[1]
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.replaceAll(":", "").trim());
      expect(separatorCells[0].length).toBe(35);
      expect(separatorCells[1].length).toBe(13);

      const roundTrip = createMarkdownEditor(markdown);
      try {
        const firstRow = roundTrip.state.doc.firstChild?.firstChild;
        expect(firstRow?.firstChild?.attrs.colwidth).toEqual([360]);
        expect(firstRow?.lastChild?.attrs.colwidth).toEqual([96]);
      } finally {
        roundTrip.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  test("keeps previously saved long separator widths when loading Markdown", () => {
    const editor = createMarkdownEditor(
      "| 项目 | 状态 |\n| ----------------------------------- | -------------------- |\n| 内容 | 空 |\n",
    );
    try {
      const firstRow = editor.state.doc.firstChild?.firstChild;
      expect(firstRow?.firstChild?.attrs.colwidth).toEqual([360]);
      expect(firstRow?.lastChild?.attrs.colwidth).toEqual([180]);
    } finally {
      editor.destroy();
    }
  });

  test("table commands insert a header table and mutate rows and columns", () => {
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
        ...createTableExtensions(),
        Markdown,
        CalloutNode,
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    try {
      expect(editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true })).toBe(true);
      expect(editor.state.doc.firstChild?.type.name).toBe("table");
      expect(editor.commands.addRowAfter()).toBe(true);
      expect(editor.state.doc.firstChild?.childCount).toBe(3);
      expect(editor.commands.addColumnAfter()).toBe(true);
      expect(editor.state.doc.firstChild?.firstChild?.childCount).toBe(3);
      const beforeNextCell = editor.state.selection.$from.pos;
      expect(editor.commands.goToNextCell()).toBe(true);
      expect(editor.state.selection.$from.pos).not.toBe(beforeNextCell);
      expect(editor.commands.goToPreviousCell()).toBe(true);
      expect(editor.state.selection.$from.pos).toBe(beforeNextCell);
    } finally {
      editor.destroy();
    }
  });

  test("keeps each table cell to one paragraph with inline content", () => {
    const editor = createMarkdownEditor("| A |\n| --- |\n| B |");
    try {
      const cell = editor.schema.nodes.tableCell;
      const paragraph = editor.schema.nodes.paragraph;
      const heading = editor.schema.nodes.heading;
      const afterParagraph = cell.contentMatch.matchType(paragraph);

      expect(afterParagraph?.validEnd).toBe(true);
      expect(afterParagraph?.matchType(paragraph)).toBeNull();
      expect(cell.contentMatch.matchType(heading)).toBeNull();
    } finally {
      editor.destroy();
    }
  });

  test.each([
    [4, "#### 四级标题"],
    [5, "##### 五级标题"],
    [6, "###### 六级标题"],
  ] as const)("parses and serializes H%i headings", (level, source) => {
    const editor = createMarkdownEditor(source);
    try {
      expect(editor.state.doc.firstChild?.type.name).toBe("heading");
      expect(editor.state.doc.firstChild?.attrs.level).toBe(level);
      expect((editor as Editor & { getMarkdown: () => string }).getMarkdown()).toBe(source);
    } finally {
      editor.destroy();
    }
  });

  test("preserves code blocks and Markdown language labels as plain text", () => {
    const source = "```ts\nconst answer: number = 42;\n```";
    const editor = createMarkdownEditor(source);
    try {
      const codeBlock = editor.state.doc.firstChild;
      expect(codeBlock?.type.name).toBe("codeBlock");
      expect(codeBlock?.attrs.language).toBe("ts");
      expect((editor as Editor & { getMarkdown: () => string }).getMarkdown()).toBe(source);
    } finally {
      editor.destroy();
    }
  });
});

describe("code block paste behavior", () => {
  test("pastes Markdown-looking text literally inside a code block", () => {
    const editor = createMarkdownEditor("```ts\noriginal\n```");
    try {
      const codeBlock = editor.state.doc.firstChild!;
      editor.commands.setTextSelection(1 + codeBlock.content.size);
      expect(pastePlainTextIntoCodeBlock(editor.view, "\n# heading\n> quote\n```")).toBe(true);
      expect(editor.state.doc.childCount).toBe(1);
      expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");
      expect(editor.state.doc.firstChild?.textContent).toBe("original\n# heading\n> quote\n```");
    } finally {
      editor.destroy();
    }
  });

  test("does not intercept text pasted outside a code block", () => {
    const editor = createMarkdownEditor("ordinary paragraph");
    try {
      editor.commands.setTextSelection(5);
      expect(pastePlainTextIntoCodeBlock(editor.view, "literal text")).toBe(false);
      expect(editor.state.doc.firstChild?.textContent).toBe("ordinary paragraph");
    } finally {
      editor.destroy();
    }
  });
});

describe("code block copy", () => {
  test("copies the exact code text including line breaks", async () => {
    let copiedText = "";
    await copyPlainText("first line\nsecond line\n", {
      writeText: async (text) => {
        copiedText = text;
      },
    });
    expect(copiedText).toBe("first line\nsecond line\n");
  });
});

describe("table edge controls", () => {
  test("keeps a returned pointer classified as a drag after its preview resets", () => {
    const start = { x: 40, y: 60 };
    let moved = false;
    const previewDeltas = [96, 0].map((distance) => {
      moved = hasTableEdgeDragMoved(start, { x: start.x + distance, y: start.y }, moved);
      return getTableEdgeDragDelta(distance, 3, 96);
    });

    expect(previewDeltas).toEqual([1, 0]);
    moved = hasTableEdgeDragMoved(start, { x: 40, y: 60 }, moved);
    expect(moved).toBe(true);
    expect(hasTableEdgeDragMoved(start, { x: 43, y: 62 })).toBe(false);
  });

  test("snaps to the nearest row or column boundary without crossing one", () => {
    expect(getTableEdgeDragDelta(13, 3)).toBe(0);
    expect(getTableEdgeDragDelta(14, 3)).toBe(1);
    expect(getTableEdgeDragDelta(9, 3, 20)).toBe(0);
    expect(getTableEdgeDragDelta(10, 3, 20)).toBe(1);
    expect(getTableEdgeDragDelta(84, 3)).toBe(3);
    expect(getTableEdgeDragDelta(-56, 3)).toBe(-2);
    expect(getTableEdgeDragDelta(-140, 3)).toBe(-2);
  });

  test("maps drag distance to actual row or column size", () => {
    expect(getTableEdgeDragDelta(59, 3, 120)).toBe(0);
    expect(getTableEdgeDragDelta(60, 3, 120)).toBe(1);
    expect(getTableEdgeDragDelta(-239, 3, 120)).toBe(-2);
    expect(getTableEdgeDragDelta(-240, 3, 120)).toBe(-2);
  });

  test("uses each existing row or column size when shrinking", () => {
    const existingItemSizes = [40, 120, 80];
    expect(getTableEdgeDragDelta(-40, 3, 96, existingItemSizes)).toBe(0);
    expect(getTableEdgeDragDelta(-41, 3, 96, existingItemSizes)).toBe(-1);
    expect(getTableEdgeDragDelta(-141, 3, 96, existingItemSizes)).toBe(-2);
    expect(snapTableEdgeDrag(-141, 3, 96, existingItemSizes)).toEqual({
      delta: -2,
      snappedDistance: -200,
    });
  });

  test("snaps the edge handle to the nearest row or column step", () => {
    expect(snapTableEdgeDrag(59, 3, 120)).toEqual({ delta: 0, snappedDistance: 0 });
    expect(snapTableEdgeDrag(60, 3, 120)).toEqual({ delta: 1, snappedDistance: 120 });
    expect(snapTableEdgeDrag(239, 3, 120)).toEqual({ delta: 2, snappedDistance: 240 });
    expect(snapTableEdgeDrag(240, 3, 120)).toEqual({ delta: 2, snappedDistance: 240 });
    expect(snapTableEdgeDrag(-240, 2, 120)).toEqual({ delta: -1, snappedDistance: -120 });
  });

  test("rebuilds each drag preview from the original table snapshot", () => {
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ heading: { levels: [1, 2, 3, 4] } }),
        ...createTableExtensions(),
        Markdown,
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    try {
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
      const snapshot = getActiveTableSnapshot(editor)!;
      expect(previewActiveTableSize(editor, snapshot, "columns", 1)).toBe(true);
      expect(getActiveTableContext(editor, snapshot.position)?.columns).toBe(3);
      expect(previewActiveTableSize(editor, snapshot, "columns", 2)).toBe(true);
      expect(getActiveTableContext(editor, snapshot.position)?.columns).toBe(4);
      expect(previewActiveTableSize(editor, snapshot, "columns", 0)).toBe(true);
      expect(getActiveTableContext(editor, snapshot.position)?.columns).toBe(2);
    } finally {
      editor.destroy();
    }
  });

  test("restores a canceled table edge preview without moving the selection", () => {
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ heading: { levels: [1, 2, 3, 4] } }),
        ...createTableExtensions(),
        Markdown,
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    try {
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
      const context = getActiveTableContext(editor)!;
      editor.commands.setTextSelection(context.position + 4);
      const selectionBefore = editor.state.selection.from;
      const snapshot = getActiveTableSnapshot(editor)!;

      expect(previewActiveTableSize(editor, snapshot, "columns", 1)).toBe(true);
      expect(
        restoreActiveTableSnapshot(editor, snapshot, {
          addToHistory: false,
          emitUpdate: false,
          closeHistory: true,
          preserveSelection: true,
        }),
      ).toBe(true);
      expect(editor.state.selection.from).toBe(selectionBefore);
      expect(getActiveTableContext(editor)?.columns).toBe(2);
    } finally {
      editor.destroy();
    }
  });

  test("adjusts the far edge in a single transaction and preserves one row and column", () => {
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ heading: { levels: [1, 2, 3, 4] } }),
        ...createTableExtensions(),
        Markdown,
      ],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    try {
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
      const context = getActiveTableContext(editor);
      expect(context).not.toBeNull();
      expect(context?.rows).toBe(2);
      expect(context?.columns).toBe(2);
      expect(editor.state.doc.resolve(context!.lastCellTextPosition).parent.type.name).toBe(
        "paragraph",
      );

      const snapshot = getActiveTableSnapshot(editor);
      expect(snapshot).not.toBeNull();
      expect(
        adjustActiveTableSize(editor, "columns", 2, { addToHistory: false, emitUpdate: false }),
      ).toBe(true);
      expect(getActiveTableContext(editor)?.columns).toBe(4);
      expect(
        restoreActiveTableSnapshot(editor, snapshot!, {
          addToHistory: false,
          emitUpdate: false,
          closeHistory: true,
        }),
      ).toBe(true);
      expect(getActiveTableContext(editor)?.columns).toBe(2);

      const table = editor.state.doc.firstChild!;
      const setLastColumnWidth = editor.state.tr;
      table.forEach((row, rowOffset) => {
        const lastCell = row.lastChild!;
        const lastCellOffset = row.content.size - lastCell.nodeSize;
        const position = 2 + rowOffset + lastCellOffset;
        setLastColumnWidth.setNodeMarkup(position, undefined, {
          ...lastCell.attrs,
          colwidth: [192],
        });
      });
      editor.view.dispatch(setLastColumnWidth);

      let transactionCount = 0;
      const countTransaction = () => {
        transactionCount += 1;
      };
      editor.on("transaction", countTransaction);
      expect(adjustActiveTableSize(editor, "columns", 3)).toBe(true);
      editor.off("transaction", countTransaction);
      const tableAfterAdd = editor.state.doc.firstChild!;
      expect(tableAfterAdd.childCount).toBe(2);
      expect(tableAfterAdd.firstChild?.childCount).toBe(5);
      expect(tableAfterAdd.lastChild?.childCount).toBe(5);
      expect(tableAfterAdd.firstChild?.lastChild?.attrs.colwidth).toBeNull();
      expect(tableAfterAdd.lastChild?.lastChild?.attrs.colwidth).toBeNull();
      expect(transactionCount).toBe(1);

      expect(adjustActiveTableSize(editor, "columns", -20)).toBe(true);
      expect(editor.state.doc.firstChild?.firstChild?.childCount).toBe(1);
      expect(editor.state.doc.firstChild?.lastChild?.childCount).toBe(1);
      expect(adjustActiveTableSize(editor, "columns", -1)).toBe(false);

      expect(adjustActiveTableSize(editor, "rows", 2)).toBe(true);
      expect(editor.state.doc.firstChild?.childCount).toBe(4);
      expect(adjustActiveTableSize(editor, "rows", -20)).toBe(true);
      expect(editor.state.doc.firstChild?.childCount).toBe(1);
    } finally {
      editor.destroy();
    }
  });

  test("edge adjustments target a hovered table when the editor selection is elsewhere", () => {
    const editor = createMarkdownEditor("前置正文\n\n| A | B |\n| --- | --- |\n| x | y |");
    try {
      let tablePosition = -1;
      editor.state.doc.descendants((node, position) => {
        if (node.type.name === "table") tablePosition = position;
      });
      expect(tablePosition).toBeGreaterThanOrEqual(0);

      editor.commands.setTextSelection(2);
      expect(getActiveTableContext(editor)).toBeNull();
      expect(getActiveTableContext(editor, tablePosition)?.columns).toBe(2);
      const snapshot = getActiveTableSnapshot(editor, tablePosition);
      expect(snapshot).not.toBeNull();

      expect(adjustActiveTableSize(editor, "columns", 1, {}, tablePosition)).toBe(true);
      expect(getActiveTableContext(editor, tablePosition)?.columns).toBe(3);
      expect(
        restoreActiveTableSnapshot(editor, snapshot!, { addToHistory: false, emitUpdate: false }),
      ).toBe(true);
      expect(getActiveTableContext(editor, tablePosition)?.columns).toBe(2);
    } finally {
      editor.destroy();
    }
  });
});

describe("code block double Enter behavior", () => {
  test("exits on the second Enter at the end after removing the single empty line", () => {
    const editor = createMarkdownEditor("```ts\nconst value = 1;\n```");
    try {
      const codeBlock = editor.state.doc.firstChild!;
      editor.commands.setTextSelection(1 + codeBlock.content.size);
      expect(editor.commands.newlineInCode()).toBe(true);
      expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");
      expect(editor.state.doc.firstChild?.textContent).toBe("const value = 1;\n");
      expect(shouldExitCodeBlockOnEnter(editor.state)).toBe(true);

      expect(
        handleCodeBlockDoubleEnter(editor, { key: "Enter", isComposing: true, keyCode: 229 }),
      ).toBe(false);
      expect(editor.state.doc.firstChild?.textContent).toBe("const value = 1;\n");
      expect(
        handleCodeBlockDoubleEnter(editor, { key: "Enter", isComposing: false, keyCode: 13 }),
      ).toBe(true);
      expect(editor.state.doc.firstChild?.textContent).toBe("const value = 1;");
      expect(editor.state.doc.childCount).toBe(2);
      expect(editor.state.doc.lastChild?.type.name).toBe("paragraph");
    } finally {
      editor.destroy();
    }
  });

  test("keeps ordinary code newlines and does not exit from a non-empty selection", () => {
    const editor = createMarkdownEditor("```\nfirst\nsecond\n```");
    try {
      const codeBlock = editor.state.doc.firstChild!;
      editor.commands.setTextSelection(1 + codeBlock.content.size - 1);
      expect(shouldExitCodeBlockOnEnter(editor.state)).toBe(false);
      expect(editor.commands.newlineInCode()).toBe(true);
      expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");

      editor.commands.setTextSelection({ from: 3, to: 5 });
      expect(shouldExitCodeBlockOnEnter(editor.state)).toBe(false);
    } finally {
      editor.destroy();
    }
  });
});

describe("callout markdown integration", () => {
  test("round-trips every supported type using blockquote syntax", () => {
    for (const type of CALLOUT_TYPES) {
      const editor = createMarkdownEditor(`> [!${type}]\n> 说明正文`);
      try {
        expect(editor.state.doc.firstChild?.type.name).toBe("callout");
        expect(editor.state.doc.firstChild?.attrs.type).toBe(type);
        const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
        expect(markdown).toBe(`> [!${type}]\n> 说明正文`);
        const labels: Record<(typeof CALLOUT_TYPES)[number], string> = {
          NOTE: "说明",
          TIP: "建议",
          IMPORTANT: "重要",
          WARNING: "警告",
          CAUTION: "注意",
        };
        const htmlSpec = editor.schema.nodes.callout.spec.toDOM?.(editor.state.doc.firstChild!);
        const htmlSpecText = JSON.stringify(htmlSpec);
        expect(htmlSpecText).toContain("note-callout-icon");
        expect(htmlSpecText).toContain('aria-label":"' + labels[type] + '提示块"');
        expect(htmlSpecText).not.toContain("note-callout-label");

        const roundTrip = createMarkdownEditor(markdown);
        try {
          expect(roundTrip.state.doc.firstChild?.type.name).toBe("callout");
          expect(roundTrip.state.doc.firstChild?.attrs.type).toBe(type);
          expect(roundTrip.state.doc.firstChild?.textContent).toBe("说明正文");
        } finally {
          roundTrip.destroy();
        }
      } finally {
        editor.destroy();
      }
    }
  });

  test("preserves multiple callout paragraphs and soft line breaks when saving Markdown", () => {
    const source = "> [!TIP]\n> 第一段\n> 第二行\n>\n> 第二段";
    const editor = createMarkdownEditor(source);
    try {
      const callout = editor.state.doc.firstChild;
      expect(callout?.type.name).toBe("callout");
      expect(callout?.childCount).toBe(2);
      const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(markdown).toBe(source);

      const roundTrip = createMarkdownEditor(markdown);
      try {
        expect(roundTrip.state.doc.firstChild?.childCount).toBe(2);
        expect(roundTrip.state.doc.firstChild?.textContent).toContain("第一段");
        expect(roundTrip.state.doc.firstChild?.textContent).toContain("第二行");
        expect(roundTrip.state.doc.firstChild?.textContent).toContain("第二段");
      } finally {
        roundTrip.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  test("omits serialized callout and code blocks from note previews", () => {
    for (const type of CALLOUT_TYPES) {
      const source = `前言。\n\n> [!${type}]\n> 第一段提示。\n>\n> 第二段提示。\n\n\`\`\`ts\nconst hidden = true;\n\`\`\`\n\n后文。`;
      const editor = createMarkdownEditor(source);
      try {
        const markdown = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
        expect(formatPreview(markdown)).toBe("前言。\n后文。");
      } finally {
        editor.destroy();
      }
    }
  });

  test("a second Enter in the final empty callout paragraph lifts it outside the callout", () => {
    const editor = createMarkdownEditor("> [!NOTE]\n> 内容");
    try {
      editor.commands.setTextSelection(5);
      expect(editor.commands.splitBlock()).toBe(true);
      expect(shouldExitCalloutOnEnter(editor.state)).toBe(true);
      expect(editor.commands.liftEmptyBlock()).toBe(true);
      expect(editor.state.doc.childCount).toBe(2);
      expect(editor.state.doc.firstChild?.type.name).toBe("callout");
      expect(editor.state.doc.lastChild?.type.name).toBe("paragraph");
    } finally {
      editor.destroy();
    }
  });

  test("does not exit callout on Enter while an IME is composing", () => {
    const editor = createMarkdownEditor("> [!NOTE]\n> 内容");
    try {
      editor.commands.setTextSelection(5);
      expect(editor.commands.splitBlock()).toBe(true);
      expect(shouldExitCalloutOnEnter(editor.state)).toBe(true);
      expect(handleCalloutEnter(editor, { key: "Enter", keyCode: 13, isComposing: true })).toBe(
        false,
      );
      expect(editor.state.doc.childCount).toBe(1);
      expect(editor.state.doc.firstChild?.type.name).toBe("callout");
    } finally {
      editor.destroy();
    }
  });

  test("keeps unknown callout markers as ordinary blockquotes", () => {
    const editor = createMarkdownEditor("> [!CUSTOM]\n> 保留原文");
    try {
      expect(editor.state.doc.firstChild?.type.name).toBe("blockquote");
      expect(editor.state.doc.textContent).toContain("[!CUSTOM]");
      expect(editor.state.doc.textContent).toContain("保留原文");
    } finally {
      editor.destroy();
    }
  });
});

describe("slash command matching", () => {
  const positionAfter = (text: string) =>
    ({ pos: text.length, nodeBefore: { isText: true, text } }) as any;

  test("inserts a table and places the cursor in its first header cell", () => {
    const editor = createMarkdownEditor("/table");
    try {
      editor.commands.setTextSelection(7);
      insertSlashCommand(
        editor,
        { from: 1, to: 7 },
        {
          id: "table",
          label: "表格",
          description: "插入表格",
          keywords: [],
          icon: Table2,
          action: "table",
          group: "lists",
        },
      );

      expect(editor.state.doc.firstChild?.type.name).toBe("table");
      expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
      expect(editor.state.selection.$from.node(-1).type.name).toBe("tableHeader");
    } finally {
      editor.destroy();
    }
  });

  test("inserts a typed callout and places the cursor in its paragraph", () => {
    const editor = createMarkdownEditor("/warning");
    try {
      editor.commands.setTextSelection(9);
      insertSlashCommand(
        editor,
        { from: 1, to: 9 },
        {
          id: "callout-warning",
          label: "提示块 · 警告",
          description: "插入 WARNING 提示块",
          keywords: [],
          icon: Info,
          action: "callout",
          group: "callouts",
          calloutType: "WARNING",
        },
      );

      expect(editor.state.doc.firstChild?.type.name).toBe("callout");
      expect(editor.state.doc.firstChild?.attrs.type).toBe("WARNING");
      expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
      expect(editor.state.selection.$from.node(-1).type.name).toBe("callout");
    } finally {
      editor.destroy();
    }
  });

  test("inserts an empty Mermaid code block at the cursor", () => {
    const query = "/mermaid";
    const editor = createMarkdownEditor(query);
    try {
      const item = filterSlashCommandItems("mermaid").find(
        (candidate) => candidate.id === "mermaid",
      );
      expect(item).toBeDefined();
      editor.commands.setTextSelection(query.length + 1);
      insertSlashCommand(editor, { from: 1, to: query.length + 1 }, item!);

      expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");
      expect(editor.state.doc.firstChild?.attrs.language).toBe("mermaid");
      expect(editor.state.doc.firstChild?.textContent).toBe("");
      expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");
    } finally {
      editor.destroy();
    }
  });

  test("matches a slash command at paragraph start and after whitespace", () => {
    expect(findSlashCommandMatch({ $position: positionAfter("/表格") })).toEqual({
      range: { from: 0, to: 3 },
      query: "表格",
      text: "/表格",
    });
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /任务 清单") })).toEqual({
      range: { from: 3, to: 9 },
      query: "任务 清单",
      text: "/任务 清单",
    });
  });

  test("typing /一级 and pressing Enter applies the exact H1 suggestion directly", () => {
    const editor = createMarkdownEditor("/一级");
    try {
      const matches = filterSlashCommandItems("一级");
      expect(matches.map((item) => item.id)).toEqual(["heading-1"]);
      editor.commands.setTextSelection(4);
      insertSlashCommand(editor, { from: 1, to: 4 }, matches[0]);
      expect(editor.state.doc.firstChild?.type.name).toBe("heading");
      expect(editor.state.doc.firstChild?.attrs.level).toBe(1);
      expect(editor.state.selection.$from.parent.type.name).toBe("heading");
    } finally {
      editor.destroy();
    }
  });

  test.each([
    [5, "五级标题", "heading-5"],
    [6, "六级标题", "heading-6"],
  ] as const)("inserts H%i through its slash suggestion", (level, label, id) => {
    const query = `/${label}`;
    const editor = createMarkdownEditor(query);
    try {
      const item = filterSlashCommandItems(label).find((candidate) => candidate.id === id);
      expect(item).toBeDefined();
      editor.commands.setTextSelection(query.length + 1);
      insertSlashCommand(editor, { from: 1, to: query.length + 1 }, item!);
      expect(editor.state.doc.firstChild?.type.name).toBe("heading");
      expect(editor.state.doc.firstChild?.attrs.level).toBe(level);
    } finally {
      editor.destroy();
    }
  });

  test("bare slash opens a three-column menu and uses two/three-column spatial navigation", () => {
    const groups = groupSlashCommandItems(filterSlashCommandItems(""));
    expect(groups.map((group) => group.id)).toEqual(["column-1", "column-2", "column-3"]);
    expect(groups.map((group) => group.items.length)).toEqual([9, 9, 9]);
    expect(groups.map((group) => group.startIndex)).toEqual([0, 9, 18]);
    expect(groups.flatMap((group) => group.items).map((item) => item.id)).toEqual(
      filterSlashCommandItems("").map((item) => item.id),
    );
    expect(groups.flatMap((group) => group.items).some((item) => item.id === "table")).toBe(true);
    expect(filterSlashCommandItems("mermaid").map((item) => item.id)).toEqual(["mermaid"]);

    const itemGroups = groups.map((group) => group.items);
    expect(getNextGroupedSlashCommandIndex(0, "ArrowRight", itemGroups, 3)).toBe(9);
    expect(getNextGroupedSlashCommandIndex(9, "ArrowRight", itemGroups, 3)).toBe(18);
    expect(getNextGroupedSlashCommandIndex(18, "ArrowRight", itemGroups, 3)).toBe(0);
    expect(getNextGroupedSlashCommandIndex(0, "ArrowRight", itemGroups, 2)).toBe(9);
    expect(getNextGroupedSlashCommandIndex(8, "ArrowDown", itemGroups, 2)).toBe(18);
    expect(getNextGroupedSlashCommandIndex(26, "ArrowDown", itemGroups, 2)).toBe(0);
  });

  test("suggestion mode keyboard movement is a compact single column", () => {
    expect(getNextSlashCommandIndex(0, "ArrowDown", 3, 1)).toBe(1);
    expect(getNextSlashCommandIndex(2, "ArrowDown", 3, 1)).toBe(0);
    expect(getNextSlashCommandIndex(1, "ArrowUp", 3, 1)).toBe(0);
  });

  test("shows the exact heading suggestion while the full Chinese command is typed", () => {
    expect(filterSlashCommandItems("一级标题").map((item) => item.id)).toEqual(["heading-1"]);
    expect(filterSlashCommandItems("五级标题").map((item) => item.id)).toEqual(["heading-5"]);
    expect(filterSlashCommandItems("六级标题").map((item) => item.id)).toEqual(["heading-6"]);
    const match = findSlashCommandMatch({
      $position: {
        pos: 5,
        parentOffset: 5,
        parent: { textBetween: () => "/一级标题" },
      },
    });
    expect(match?.query).toBe("一级标题");
  });

  test.each([
    ["加粗", "bold"],
    ["斜体", "italic"],
    ["删除线", "strike"],
    ["下划线", "underline"],
    ["行内代码", "inline-code"],
  ])("applies the %s formatting slash command at the cursor", (label, id) => {
    const query = `/${label}`;
    const editor = createMarkdownEditor(query);
    try {
      const item = filterSlashCommandItems(label).find((candidate) => candidate.id === id);
      expect(item).toBeDefined();
      editor.commands.setTextSelection(query.length + 1);
      insertSlashCommand(editor, { from: 1, to: query.length + 1 }, item!);
      expect(
        editor.state.storedMarks?.some(
          (mark) =>
            mark.type.name ===
            (
              {
                bold: "bold",
                italic: "italic",
                strike: "strike",
                underline: "underline",
                "inline-code": "code",
              } as const
            )[id],
        ),
      ).toBe(true);
    } finally {
      editor.destroy();
    }
  });

  test.each(["**加粗**", "*斜体*", "~~删除线~~", "++下划线++", "`行内代码`"])(
    "round-trips Markdown inline formatting %s",
    (source) => {
      const editor = createMarkdownEditor(source);
      try {
        expect((editor as Editor & { getMarkdown: () => string }).getMarkdown()).toBe(source);
      } finally {
        editor.destroy();
      }
    },
  );

  test("does not match slash inside a word or an escaped slash", () => {
    expect(findSlashCommandMatch({ $position: positionAfter("path/to") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 \\/表格") })).toBeNull();
    expect(
      findSlashCommandMatch({
        $position: {
          pos: 7,
          parentOffset: 7,
          parent: { textBetween: () => "正文/path" },
          nodeBefore: { isText: true, text: "/path" },
        },
      }),
    ).toBeNull();
  });

  test("does not match slash followed by whitespace or non-command text", () => {
    // 普通标点用法（如 "A / B"、分类分隔符）斜杠后紧跟空格，不触发斜杠命令状态
    expect(
      findSlashCommandMatch({
        $position: positionAfter("选题类型： 互联网人物 / 网红塌房 / 荒诞事件"),
      }),
    ).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 / ") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /\t") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /\u3000") })).toBeNull();

    // 输入的内容不是任何已知斜杠命令或其关键字前缀时立即退出，避免整行卡在搜索状态
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /网红塌房") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /荒诞事件") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /2026-07-22") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /notacommand") })).toBeNull();
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /path/to") })).toBeNull();

    // 刚输入单独斜杠或有匹配命令时正常触发
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /") })).toEqual({
      range: { from: 3, to: 4 },
      query: "",
      text: "/",
    });
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /h1") })).toEqual({
      range: { from: 3, to: 6 },
      query: "h1",
      text: "/h1",
    });
    expect(findSlashCommandMatch({ $position: positionAfter("正文 /引用") })).toEqual({
      range: { from: 3, to: 6 },
      query: "引用",
      text: "/引用",
    });
  });

  test("does not intercept Chinese input method candidate keys", () => {
    expect(isSlashCommandImeEvent({ isComposing: true, keyCode: 27 })).toBe(true);
    expect(isSlashCommandImeEvent({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isSlashCommandImeEvent({ isComposing: false, keyCode: 13 })).toBe(false);
    expect(isSlashCommandImeEscape({ isComposing: true, key: "Escape" })).toBe(true);
    expect(isSlashCommandImeEscape({ isComposing: false, keyCode: 27, key: "Escape" })).toBe(false);
  });

  test("correctly parses CJK bold ending with punctuation directly preceding text", () => {
    const editor = createMarkdownEditor("**判断：**已知人物检索可以搜到报道");
    try {
      const paragraph = editor.state.doc.firstChild;
      expect(paragraph).toBeDefined();
      expect(paragraph?.childCount).toBe(2);

      const boldNode = paragraph?.child(0);
      expect(boldNode?.text).toBe("判断：");
      expect(boldNode?.marks.some((m) => m.type.name === "bold")).toBe(true);

      const textNode = paragraph?.child(1);
      expect(textNode?.text).toBe("已知人物检索可以搜到报道");
      expect(textNode?.marks.length).toBe(0);

      const serialized = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(serialized).toBe("**判断：**已知人物检索可以搜到报道");
    } finally {
      editor.destroy();
    }
  });

  test("parses underscore italic when CJK text follows without a space", () => {
    const editor = createMarkdownEditor("_斜体_后续中文");
    try {
      const paragraph = editor.state.doc.firstChild;
      expect(paragraph?.childCount).toBe(2);
      expect(paragraph?.child(0).text).toBe("斜体");
      expect(paragraph?.child(0).marks.some((mark) => mark.type.name === "italic")).toBe(true);
      expect(paragraph?.child(1).text).toBe("后续中文");
      expect(paragraph?.child(1).marks.length).toBe(0);
    } finally {
      editor.destroy();
    }
  });

  test("parses underscore italic between Chinese text and punctuation", () => {
    const editor = createMarkdownEditor("前文_斜体_，后续中文");
    try {
      const paragraph = editor.state.doc.firstChild;
      expect(paragraph?.childCount).toBe(3);
      expect(paragraph?.child(0).text).toBe("前文");
      expect(paragraph?.child(1).text).toBe("斜体");
      expect(paragraph?.child(1).marks.some((mark) => mark.type.name === "italic")).toBe(true);
      expect(paragraph?.child(2).text).toBe("，后续中文");
    } finally {
      editor.destroy();
    }
  });

  test("correctly parses multiple CJK bold markers and various punctuation boundaries", () => {
    const editor = createMarkdownEditor(
      "**主线：**技术操作 **支线：**日常 **提示！**注意 **Key:**value",
    );
    try {
      const serialized = (editor as Editor & { getMarkdown: () => string }).getMarkdown();
      expect(serialized).toBe("**主线：**技术操作 **支线：**日常 **提示！**注意 **Key:**value");

      const boldTexts: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((m) => m.type.name === "bold")) {
          boldTexts.push(node.text ?? "");
        }
      });
      expect(boldTexts).toEqual(["主线：", "支线：", "提示！", "Key:"]);
    } finally {
      editor.destroy();
    }
  });

  test("preserves standard markdown bold, italic combinations and escaped asterisks", () => {
    const editor = createMarkdownEditor("**bold** normal ***bold italic*** \\*\\*escaped\\*\\*");
    try {
      const boldTexts: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((m) => m.type.name === "bold")) {
          boldTexts.push(node.text ?? "");
        }
      });
      expect(boldTexts).toContain("bold");
      expect(boldTexts).toContain("bold italic");

      const plainTexts: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.length === 0) {
          plainTexts.push(node.text ?? "");
        }
      });
      expect(plainTexts.join(" ")).toContain("**escaped**");
    } finally {
      editor.destroy();
    }
  });
});

test("bounded task tokenization keeps nested continuations and following blocks intact", () => {
  const optimized = new Editor({
    extensions: createCommonEditorExtensions(),
    content: "seed",
    contentType: "markdown",
  });
  const reference = new Editor({
    extensions: [
      StarterKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      createMarkdownExtension(),
    ],
    content: "seed",
    contentType: "markdown",
  });
  try {
    for (const text of [
      "- [ ] task\n  continuation\n\n  - [x] inner\n- [x] next\n\n## Heading",
      "* [ ] item\n+ [X] next\n- ordinary\n\nfollowing",
      "- [x] done\n\n  paragraph\n\n- [ ] again\n1. numbered",
      "- [ ] 事项\n\n# 中文标题\n\n- [X] 已完成",
      "- [ ] a\n> quote\n\n~~~js\ncode\n~~~",
      "- [x] end",
    ]) {
      expect(optimized.markdown?.parse(text)).toEqual(reference.markdown?.parse(text));
    }
  } finally {
    optimized.destroy();
    reference.destroy();
  }
});
