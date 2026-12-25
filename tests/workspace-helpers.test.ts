import { describe, expect, test } from "bun:test";
import type { Note, NoteSummary, Notebook } from "../shared/types";
import {
  getNotebookIconComponent,
  mergeRemoteSummary,
  mergeWikiNoteSummary,
  preserveNewerNoteSummaries,
  searchResultLabel,
  notebookColorOptions,
  notebookIconOptions,
  shouldInjectActiveNote,
  shouldKeepActiveNoteInList,
  shouldShowCardsGrid,
} from "../app/workspace/helpers";

const notebooks: Notebook[] = [
  {
    id: "inbox",
    name: "收件箱",
    color: "#718077",
    icon: "folder",
    isSystem: true,
    count: 1,
    updatedAt: 1,
  },
  {
    id: "work",
    name: "工作",
    color: "#d96245",
    icon: "folder",
    isSystem: false,
    count: 1,
    updatedAt: 1,
  },
];

const note: Note = {
  id: "note-1",
  title: "测试笔记",
  contentMarkdown: "正文",
  preview: "正文",
  tags: [],
  thumbnail: null,
  notebookId: "work",
  notebookName: "工作",
  isFavorite: false,
  deletedAt: null,
  version: 1,
  createdAt: 1,
  updatedAt: 1,
};

test("labels search results with the total note count", () => {
  expect(searchResultLabel("良子", 6)).toBe("包含“良子”的笔记 · 共 6 篇");
});

describe("active note list membership", () => {
  test("never injects an active note into search results", () => {
    expect(shouldKeepActiveNoteInList(note, notebooks, "all", "不存在的关键词")).toBe(false);
  });

  test("only keeps notes that match favorites and trash state", () => {
    expect(shouldKeepActiveNoteInList(note, notebooks, "favorites", "")).toBe(false);
    expect(
      shouldKeepActiveNoteInList({ ...note, isFavorite: true }, notebooks, "favorites", ""),
    ).toBe(true);
    expect(shouldKeepActiveNoteInList(note, notebooks, "trash", "")).toBe(false);
    expect(shouldKeepActiveNoteInList({ ...note, deletedAt: 2 }, notebooks, "trash", "")).toBe(
      true,
    );
  });

  test("keeps an optimistic move only in its actual destination", () => {
    expect(shouldKeepActiveNoteInList(note, notebooks, "all", "", "work")).toBe(true);
    expect(shouldKeepActiveNoteInList(note, notebooks, "all", "", "inbox")).toBe(false);
    expect(
      shouldKeepActiveNoteInList({ ...note, notebookId: "inbox" }, notebooks, "inbox", ""),
    ).toBe(true);
  });

  test("does not inject a previous selection after deletion moves to the next note", () => {
    const base = {
      active: note,
      presentInList: false,
      missingDraft: false,
      inCurrentScope: true,
    };
    expect(shouldInjectActiveNote({ ...base, activeNoteId: note.id })).toBe(true);
    expect(shouldInjectActiveNote({ ...base, activeNoteId: "note-2" })).toBe(false);
    expect(shouldInjectActiveNote({ ...base, activeNoteId: note.id, presentInList: true })).toBe(
      false,
    );
  });
});

describe("wiki target list membership", () => {
  test("does not insert targets from another notebook or outside favorites and search", () => {
    const rows = [{ ...note, id: "source", notebookId: "inbox" }];
    expect(mergeWikiNoteSummary(rows, note, notebooks, "all", "", "inbox")).toBeNull();
    expect(mergeWikiNoteSummary(rows, note, notebooks, "favorites", "")).toBeNull();
    expect(mergeWikiNoteSummary(rows, note, notebooks, "all", "正文")).toBeNull();
    expect(rows.map((row) => row.id)).toEqual(["source"]);
  });

  test("inserts matching targets once and refreshes existing targets without duplicates", () => {
    const rows = [{ ...note, id: "source" }];
    const merged = mergeWikiNoteSummary(rows, note, notebooks, "all", "", "work")!;
    expect(merged.map((row) => row.id)).toEqual([note.id, "source"]);
    expect(
      mergeWikiNoteSummary(merged, { ...note, version: 2 }, notebooks, "all", "", "work"),
    ).toEqual([{ ...note, version: 2 }, ...rows]);
    expect(
      mergeWikiNoteSummary(rows, { ...note, isFavorite: true }, notebooks, "favorites", "")?.[0]
        ?.id,
    ).toBe(note.id);
  });
});

describe("remote summary merging", () => {
  const summary = (
    id: string,
    updatedAt: number,
    overrides: Partial<NoteSummary> = {},
  ): NoteSummary => ({
    id,
    title: `笔记 ${id}`,
    preview: "",
    tags: [],
    thumbnail: null,
    notebookId: "work",
    notebookName: "工作",
    isFavorite: false,
    deletedAt: null,
    version: 1,
    createdAt: updatedAt,
    updatedAt,
    ...overrides,
  });

  test("patches one row and moves it to the top under the updated sort", () => {
    const rows = [summary("a", 30), summary("b", 20), summary("c", 10)];
    const merged = mergeRemoteSummary(rows, summary("c", 40, { title: "改过" }));
    expect(merged?.map((row) => row.id)).toEqual(["c", "a", "b"]);
    expect(merged?.[0]?.title).toBe("改过");
    // 原数组不被就地修改。
    expect(rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  test("keeps the position when a newer version only changes note state", () => {
    const rows = [summary("a", 30), summary("b", 20), summary("c", 10)];
    const merged = mergeRemoteSummary(rows, summary("c", 10, { version: 2, isFavorite: true }));
    expect(merged?.map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(merged?.[2]).toMatchObject({ version: 2, isFavorite: true, updatedAt: 10 });
  });

  test("does not insert unfamiliar rows without a page boundary", () => {
    expect(mergeRemoteSummary([summary("a", 1)], summary("missing", 2))).toBeNull();
  });

  test("promotes an unloaded note above the page boundary for updated sort only", () => {
    const boundary = summary("b", 20);
    const rows = [summary("a", 30), boundary];
    const newer = summary("newer", 40);
    expect(mergeRemoteSummary(rows, newer, boundary)).toEqual([newer, ...rows]);
    expect(mergeRemoteSummary(rows, summary("older", 10), boundary)).toBeNull();
    const sameSecond = summary("c", 20);
    expect(mergeRemoteSummary(rows, sameSecond, boundary)).toEqual([
      rows[0]!,
      sameSecond,
      boundary,
    ]);
    expect(mergeRemoteSummary(rows, summary("aa", 20), boundary)).toBeNull();
  });

  test("ignores a delayed summary after a newer save without changing row order", () => {
    const latest = summary("b", 40, { title: "保存后的标题", preview: "新正文", version: 2 });
    const rows = [summary("a", 50), latest];
    const stale = summary("b", 20, { title: "旧标题", version: 1 });
    expect(mergeRemoteSummary(rows, stale)).toBe(rows);
    expect(rows[1]).toBe(latest);
  });

  test("keeps newer saved rows when a delayed list snapshot arrives", () => {
    const latest = summary("b", 40, { title: "新标题", version: 3 });
    const response = [summary("a", 30, { version: 2 }), summary("b", 20)];
    const current = [summary("a", 10), latest, summary("c", 5)];
    const merged = preserveNewerNoteSummaries(response, current);
    expect(merged).toEqual([response[0]!, latest]);
    expect(merged[1]).toBe(latest);
    expect(response[1]!.version).toBe(1);
  });
});

describe("notebook color options", () => {
  test("offers nine unique preset colors", () => {
    expect(notebookColorOptions).toHaveLength(9);
    expect(new Set(notebookColorOptions).size).toBe(9);
    expect(notebookColorOptions).toEqual([
      "#d96245",
      "#718077",
      "#5b7899",
      "#9c765f",
      "#aa6f8e",
      "#8b7c54",
      "#4f8a78",
      "#c18a3d",
      "#c45b73",
    ]);
  });
});

describe("notebook icon options", () => {
  test("offers 16 unique preset icons arranged in two rows of eight", () => {
    expect(notebookIconOptions).toHaveLength(16);
    expect(new Set(notebookIconOptions.map((opt) => opt.id)).size).toBe(16);
  });

  test("resolves icon components and falls back to folder", () => {
    expect(getNotebookIconComponent("book")).toBeDefined();
    expect(getNotebookIconComponent("unknown-id")).toBe(getNotebookIconComponent("folder"));
  });
});

test("cards grid never mounts during an exclusive workspace panel", () => {
  const visible = {
    home: false,
    tasksOpen: false,
    kanbanOpen: false,
    memosOpen: false,
    isCardsLayout: true,
    cardEditingNoteId: null,
  };
  expect(shouldShowCardsGrid(visible)).toBe(true);
  expect(shouldShowCardsGrid({ ...visible, memosOpen: true })).toBe(false);
  expect(shouldShowCardsGrid({ ...visible, tasksOpen: true })).toBe(false);
  expect(shouldShowCardsGrid({ ...visible, kanbanOpen: true })).toBe(false);
  expect(shouldShowCardsGrid({ ...visible, home: true })).toBe(false);
  expect(shouldShowCardsGrid({ ...visible, cardEditingNoteId: "note-1" })).toBe(false);
});
