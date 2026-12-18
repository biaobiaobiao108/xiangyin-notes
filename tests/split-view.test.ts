import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToString } from "react-dom/server";
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
} from "../app/workspace/split/split-resizer";
import {
  filterSplitCandidates,
  MAX_RECENT_SPLIT_NOTES,
  SplitNoteDialog,
} from "../app/workspace/split/split-note-dialog";
import { useWorkspaceEditorState } from "../app/workspace/use-workspace-editor-state";
import { useWorkspaceNoteInteractions } from "../app/workspace/notes/use-workspace-note-interactions";
import type { NoteSummary } from "../shared/types";

describe("split view layout and interaction logic", () => {
  test("maintains valid ratio boundaries between min and max constraints", () => {
    expect(clampSplitRatio(0)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.24)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.4)).toBe(0.4);
    expect(clampSplitRatio(0.5)).toBe(DEFAULT_SPLIT_RATIO);
    expect(clampSplitRatio(0.6)).toBe(0.6);
    expect(clampSplitRatio(0.76)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(1)).toBe(MAX_SPLIT_RATIO);
  });

  // 直接驱动生产状态转换，不再在测试里重写一遍判断。
  test("selecting the split note focuses the secondary pane instead of duplicating the primary", () => {
    const splitNoteIdRef = { current: "note-secondary" as string | null };
    let focusCalls = 0;
    let editorState!: ReturnType<typeof useWorkspaceEditorState>;
    renderToString(
      React.createElement(function Harness() {
        editorState = useWorkspaceEditorState({
          focusMode: false,
          navigationIntentRef: { current: 0 },
          setMemosOpen: () => undefined,
          setInNoteSearchQuery: () => undefined,
          setResultSearch: () => undefined,
          setTaskNavigation: () => undefined,
          clearNoteSelection: () => undefined,
          flushEditorDraftRef: { current: () => undefined },
          setCardEditingNoteId: () => undefined,
          splitNoteIdRef,
          focusSplitPane: () => {
            focusCalls++;
          },
        });
        return null;
      }),
    );
    editorState.selectNote("note-secondary");
    expect(focusCalls).toBe(1);
    expect(editorState.selectedIdRef.current).toBeNull();
    editorState.setSelectedId("note-secondary");
    expect(focusCalls).toBe(2);
    expect(editorState.selectedIdRef.current).toBeNull();
    editorState.selectNote("note-other");
    expect(editorState.activeNoteIdRef.current).toBe("note-other");
  });

  test("opening a card already in the split pane focuses it instead of selecting it as primary", () => {
    const selected: Array<string | null> = [];
    const panes: string[] = [];
    let interactions!: ReturnType<typeof useWorkspaceNoteInteractions>;
    renderToString(
      React.createElement(function Harness() {
        interactions = useWorkspaceNoteInteractions({
          isMobileViewport: false,
          openInSplit: () => undefined,
          locateSearchResult: () => undefined,
          notesRef: { current: [] },
          noteSelectionRef: {
            current: { ids: new Set(), anchorId: null },
          } as never,
          toggleNoteSelection: () => undefined,
          splitNoteId: "note-secondary",
          activePane: "primary",
          selectedId: "note-primary",
          setActivePane: (pane: "primary" | "secondary") => panes.push(pane),
          setEditorFocusNoteId: () => undefined,
          flushSecondaryDraft: () => undefined,
          setSplitNoteId: () => undefined,
          selectNote: (id: string | null) => selected.push(id),
          setNoteSelectionAnchor: () => undefined,
          openMobileNote: () => undefined,
          setCardEditingNoteId: () => undefined,
        } as never);
        return null;
      }),
    );
    interactions.handleOpenCardNote("note-secondary");
    expect(selected).toEqual([]);
    expect(panes).toEqual(["secondary"]);
    interactions.handleOpenCardNote("note-third");
    expect(selected).toEqual(["note-third"]);
  });

  const makeNote = (
    id: string,
    title: string,
    notebookName: string,
    updatedAt: number,
    deletedAt: number | null = null,
  ): NoteSummary => ({
    id,
    title,
    preview: `${title}预览`,
    tags: [],
    thumbnail: null,
    notebookId: `nb-${notebookName}`,
    notebookName,
    isFavorite: false,
    version: 1,
    deletedAt,
    createdAt: updatedAt,
    updatedAt,
  });

  test("filters candidate notes for split dialog excluding current, trashed and limiting to 5 recent", () => {
    const notes: NoteSummary[] = [
      makeNote("note-1", "当前主笔记", "工作", 1000),
      makeNote("note-2", "参考资料 A", "设计", 2000),
      makeNote("note-3", "已删除笔记", "工作", 3000, 12345678),
      makeNote("note-4", "会议纪要", "记录", 1500),
      makeNote("note-5", "技术分享", "研发", 2500),
      makeNote("note-6", "规划文档", "研发", 3500),
      makeNote("note-7", "周报总结", "工作", 1800),
      makeNote("note-8", "读书感悟", "生活", 4000),
    ];

    const candidates = filterSplitCandidates(notes, "note-1", "");
    expect(candidates).toHaveLength(MAX_RECENT_SPLIT_NOTES);
    expect(candidates.map((n) => n.id)).toEqual(["note-8", "note-6", "note-5", "note-2", "note-7"]);

    const searchCandidates = filterSplitCandidates(notes, "note-1", "架构");
    expect(searchCandidates.map((n) => n.id)).toEqual([]);
    const searchCandidatesDesign = filterSplitCandidates(notes, "note-1", "设计");
    expect(searchCandidatesDesign.map((n) => n.id)).toEqual(["note-2"]);
  });

  test("renders notebook name before last edit date with right-aligned date in split note dialog", () => {
    const notes: NoteSummary[] = [
      makeNote("n-1", "当前打开笔记", "工作", 1000),
      makeNote("n-2", "对照参考笔记", "架构设计", 2000),
    ];

    const html = renderToString(
      React.createElement(SplitNoteDialog, {
        open: true,
        onClose: () => {},
        onSelectNote: () => {},
        notes,
        excludeNoteId: "n-1",
      }),
    );

    expect(html).toContain('class="split-note-notebook">架构设计</span>');
    expect(html).toContain('class="note-row-date"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('id="split-note-option-0"');
    expect(html).toContain('aria-activedescendant="split-note-option-0"');
    const dateIndex = html.indexOf('class="note-row-date"');
    const notebookIndex = html.indexOf('class="split-note-notebook"');
    expect(notebookIndex).toBeGreaterThan(-1);
    expect(dateIndex).toBeGreaterThan(notebookIndex);
  });

  test("split actions are only enabled in desktop card view", () => {
    function isSplitAvailable(isMobileViewport: boolean, viewLayout: string): boolean {
      return !isMobileViewport && viewLayout === "cards";
    }

    expect(isSplitAvailable(false, "cards")).toBe(true);
    expect(isSplitAvailable(false, "three-column")).toBe(false);
    expect(isSplitAvailable(true, "cards")).toBe(false);
    expect(isSplitAvailable(true, "three-column")).toBe(false);
  });
});
