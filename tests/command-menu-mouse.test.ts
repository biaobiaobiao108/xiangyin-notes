import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { CommandMenu, isCommandDialogBackdropClick } from "../app/command-menu";

describe("CommandMenu 外部点击关闭", () => {
  const bounds = { top: 100, right: 500, bottom: 600, left: 100 };
  const dialog = { getBoundingClientRect: () => bounds };

  it("点击对话框外的遮罩时关闭", () => {
    expect(
      isCommandDialogBackdropClick({
        target: dialog,
        currentTarget: dialog,
        clientX: 20,
        clientY: 20,
      }),
    ).toBe(true);
  });

  it("点击对话框内部或其子元素时不关闭", () => {
    const child = {};
    expect(
      isCommandDialogBackdropClick({
        target: dialog,
        currentTarget: dialog,
        clientX: 200,
        clientY: 200,
      }),
    ).toBe(false);
    expect(
      isCommandDialogBackdropClick({
        target: child,
        currentTarget: dialog,
        clientX: 20,
        clientY: 20,
      }),
    ).toBe(false);
  });
});

describe("CommandMenu 键盘优先与鼠标防干扰契约", () => {
  it("未选中笔记时也可找到整库导出命令", () => {
    const html = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: false,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        initialQuery: "整库",
        themePreference: "system",
      }),
    );
    expect(html).toContain("导出全部笔记和随记");
  });
  it("触屏布局不渲染键盘活动项高亮，但保留命令选择语义", () => {
    const html = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        isMobileViewport: true,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(html).toContain('aria-selected="true"');
  });

  it("打开时只有选中项带有 is-selected，其他项无高亮干扰", () => {
    const html = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );

    expect(html).toContain("command-row");
    expect(html).toContain("is-selected");
  });

  it("输入普通搜索文本时不自动添加全局搜索命令选项", () => {
    const html = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        initialQuery: "自定义文本",
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );

    expect(html).not.toContain("在全部笔记中搜索“自定义文本”");
    expect(html).toContain("没有匹配的命令");
  });

  it("输入全局搜索前缀时正确显示全局搜索命令选项", () => {
    const html = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        initialQuery: "全局搜索 架构设计",
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );

    expect(html).toContain("在全部笔记中搜索“架构设计”");
  });

  it("仅在打开笔记时显示替换命令", () => {
    const selectedNoteHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        hasSelectedNote: true,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(selectedNoteHtml).toContain("在当前笔记中替换");

    const noNoteHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        hasSelectedNote: false,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(noNoteHtml).not.toContain("在当前笔记中替换");
  });

  it("仅在打开笔记时提供自动阅读命令，并反映当前阅读状态", () => {
    const readingOffHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        hasSelectedNote: true,
        autoReadingMode: false,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(readingOffHtml).toContain("开启自动阅读");

    const readingOnHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        hasSelectedNote: true,
        autoReadingMode: true,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(readingOnHtml).toContain("退出自动阅读");

    const noNoteHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        hasSelectedNote: false,
        autoReadingMode: false,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(noNoteHtml).not.toContain("开启自动阅读");
    expect(noNoteHtml).not.toContain("退出自动阅读");

    const splitHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        hasSelectedNote: true,
        autoReadingMode: false,
        canAutoRead: false,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(splitHtml).not.toContain("开启自动阅读");
  });

  it("仅在卡片视图下提供分屏显示命令，三栏视图下不显示", () => {
    const cardsHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        viewLayout: "cards",
        isMobileViewport: false,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(cardsHtml).toContain("分屏显示笔记");

    const threeColumnHtml = renderToString(
      React.createElement(CommandMenu, {
        open: true,
        viewLayout: "three-column",
        isMobileViewport: false,
        onClose: () => {},
        onCommand: () => {},
        onCreateNoteInNotebook: () => {},
        canRestore: false,
        canMoveToTrash: true,
        notebooks: [],
        canInstallApp: false,
        showIosInstallHint: false,
        standalone: false,
        themePreference: "system",
      }),
    );
    expect(threeColumnHtml).not.toContain("分屏显示笔记");
  });
});
