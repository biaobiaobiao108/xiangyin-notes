import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import {
  applySavedTaskToggle,
  createTaskNavigationPlugin,
  findTaskPosition,
  taskNavigationPluginKey,
} from "../app/editor/task-navigation";
import { createMarkdownExtension } from "../app/editor/markdown-config";
import { extractMarkdownTasks } from "../shared/tasks";

describe("task navigation", () => {
  test("highlighting and clearing a task do not change the document, selection or emit an update", () => {
    let updates = 0;
    const markdown = "- [ ] 任务\n  - [x] 子任务";
    const editor = new Editor({
      element: null,
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        createMarkdownExtension(),
      ],
      content: markdown,
      contentType: "markdown",
      onUpdate: () => updates++,
    });
    editor.registerPlugin(createTaskNavigationPlugin());
    try {
      const original = editor.state.doc;
      const originalSelection = editor.state.selection;
      const position = findTaskPosition(original, 1, "子任务")!;
      editor.view.dispatch(editor.state.tr.setMeta(taskNavigationPluginKey, position));
      expect(taskNavigationPluginKey.getState(editor.state)?.find()).toHaveLength(1);
      expect(editor.state.selection.eq(originalSelection)).toBe(true);
      expect(editor.state.doc.eq(original)).toBe(true);
      editor.view.dispatch(editor.state.tr.setMeta(taskNavigationPluginKey, { type: "fade" }));
      expect(taskNavigationPluginKey.getState(editor.state)?.find()).toHaveLength(1);
      editor.view.dispatch(editor.state.tr.setMeta(taskNavigationPluginKey, null));
      expect(taskNavigationPluginKey.getState(editor.state)?.find()).toHaveLength(0);
      expect(editor.state.selection.eq(originalSelection)).toBe(true);
      expect(editor.state.doc.eq(original)).toBe(true);
      expect(updates).toBe(0);
    } finally {
      editor.destroy();
    }
  });
  test("matches extracted tasks against the editor document in order", () => {
    const markdown =
      "> - [ ] **父任务**\n>   - [x] 子任务\n\n- [ ] 重复\n- [ ] 重复\n\n```md\n- [ ] 示例\n```";
    const editor = new Editor({
      element: null,
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        createMarkdownExtension(),
      ],
      content: markdown,
      contentType: "markdown",
    });
    try {
      const tasks = extractMarkdownTasks(markdown);
      expect(tasks).toHaveLength(4);
      for (const task of tasks) {
        expect(findTaskPosition(editor.state.doc, task.ordinal, task.text)).not.toBeNull();
      }
    } finally {
      editor.destroy();
    }
  });

  test("matches multiline book tasks against legacy indexed text with Markdown marks", () => {
    const markdown = [
      "- [ ] **《李诞脱口秀工作手册》｜李诞**  ",
      "  **主练：幽默与稳定创作。** 从日常素材提炼观点，写逐字稿，修改笑点和表演。  ",
      "  **应用：**给手头的视频写 5 个不同角度的吐槽，最终选出最好的 1—2 个。",
      "",
      "- [ ] **《喜剧这回事》｜史蒂夫·卡普兰**  ",
      "  **主练：喜剧人物与荒诞。** 研究为什么人物不讲笑话，观众仍会觉得好笑。  ",
      "  **应用：**选一位网红，分析其最突出的性格特征。",
      "",
      "- [ ] **《俗世奇人》｜冯骥才**  ",
      "  **主练：中文人物叙事。** 看作者如何用极短篇幅，把市井人物写活。  ",
      "  **应用：**用 300 字写出一个网络人物的特点。",
      "",
      "- [ ] **《故事》｜罗伯特·麦基**  ",
      "  **主练：故事结构与冲突。** 研究事件如何发展、人物如何抉择。  ",
      "  **应用：**为一条人物视频时间线标记关键转折。",
      "",
      "- [ ] **《写作法宝》｜威廉·津瑟**  ",
      "  **主练：非虚构写作与文字精炼。** 清楚、简洁、准确。  ",
      "  **应用：**将一段解说稿压缩至约 350 字。",
    ].join("\n");
    const editor = new Editor({
      element: null,
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        createMarkdownExtension(),
      ],
      content: markdown,
      contentType: "markdown",
    });
    try {
      const tasks = extractMarkdownTasks(markdown);
      expect(tasks).toHaveLength(5);
      const positions = tasks.map((task) =>
        findTaskPosition(editor.state.doc, task.ordinal, task.text),
      );
      expect(positions.every((position) => position !== null)).toBe(true);

      const legacyIndexText =
        "《李诞脱口秀工作手册》｜李诞 主练：幽默与稳定创作。 从日常素材提炼观点，写逐字稿，修改笑点和表演。 **应用：**给手头的视频写 5 个不同角度的吐槽，最终选出最好的 1—2 个。";
      expect(findTaskPosition(editor.state.doc, 0, legacyIndexText)).toBe(positions[0]);
    } finally {
      editor.destroy();
    }
  });

  test("distinguishes duplicate tasks and refuses a stale position", () => {
    const editor = new Editor({
      element: null,
      extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true })],
      content: {
        type: "doc",
        content: [
          {
            type: "taskList",
            content: [
              {
                type: "taskItem",
                attrs: { checked: false },
                content: [{ type: "paragraph", content: [{ type: "text", text: "重复任务" }] }],
              },
              {
                type: "taskItem",
                attrs: { checked: true },
                content: [{ type: "paragraph", content: [{ type: "text", text: "重复任务" }] }],
              },
            ],
          },
        ],
      },
    });
    try {
      const first = findTaskPosition(editor.state.doc, 0, "重复任务");
      const second = findTaskPosition(editor.state.doc, 1, "重复任务");
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      expect(findTaskPosition(editor.state.doc, 1, "已修改的任务")).toBeNull();
      expect(findTaskPosition(editor.state.doc, 2, "重复任务")).toBeNull();
    } finally {
      editor.destroy();
    }
  });

  test("finds a unique task after earlier items change the ordinal", () => {
    const editor = new Editor({
      element: null,
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        createMarkdownExtension(),
      ],
      content: "- [ ] 新任务\n- [ ] 目标任务",
      contentType: "markdown",
    });
    try {
      expect(findTaskPosition(editor.state.doc, 0, "目标任务")).toBe(
        findTaskPosition(editor.state.doc, 1, "目标任务"),
      );
    } finally {
      editor.destroy();
    }
  });
});

test("applies a saved checkbox change at its exact position without changing selection or saving again", () => {
  let updates = 0;
  const editor = new Editor({
    element: null,
    extensions: [
      StarterKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      createMarkdownExtension(),
    ],
    content: "- [ ] 重复任务\n- [ ] 重复任务\n- [ ] 其他任务",
    contentType: "markdown",
    onUpdate: () => updates++,
  });
  try {
    const position = findTaskPosition(editor.state.doc, 1, "重复任务")!;
    editor.commands.setTextSelection(position + 4);
    const selection = editor.state.selection;
    const task = { ordinal: 1, text: "重复任务", done: false };
    expect(applySavedTaskToggle(editor, { ...task, ordinal: 2 })).toBe(false);
    expect(applySavedTaskToggle(editor, task)).toBe(true);
    expect(extractMarkdownTasks(editor.getMarkdown()).map((item) => item.completed)).toEqual([
      false,
      true,
      false,
    ]);
    expect(editor.state.selection.eq(selection)).toBe(true);
    expect(applySavedTaskToggle(editor, task)).toBe(false);
    expect(editor.commands.undo()).toBe(false);
    expect(updates).toBe(0);
  } finally {
    editor.destroy();
  }
});
