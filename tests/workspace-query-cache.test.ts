import { queryKeys } from "../app/core/query-keys";
import { describe, expect, test } from "bun:test";
import type { KanbanCard, TaskSummary } from "../shared/types";
import {
  applyTaskToggleToPages,
  type TaskPage,
  type TaskPages,
} from "../app/workspace/panels/task-cache";
import { removeCardFromKanbanPages, type KanbanPages } from "../app/workspace/panels/kanban-cache";

function task(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    noteId: "note-1",
    noteTitle: "笔记",
    notebookId: "book-1",
    notebookName: "笔记本",
    version: 1,
    text: "任务",
    done: false,
    ordinal: 0,
    depth: 0,
    ...overrides,
  };
}

function taskPages(
  status: TaskPage["status"],
  rows: TaskSummary[],
  total = rows.length,
): TaskPages {
  return {
    pages: [{ status, tasks: rows, total, nextCursor: null }],
    pageParams: [undefined],
  };
}

function card(noteId: string, sortOrder: number): KanbanCard {
  return {
    noteId,
    userId: "user-1",
    status: "inbox",
    sortOrder,
    createdAt: 1,
    updatedAt: 1,
    note: {
      id: noteId,
      title: noteId,
      preview: "",
      tags: [],
      thumbnail: null,
      notebookId: "book-1",
      notebookName: "笔记本",
      isFavorite: false,
      deletedAt: null,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
    },
  };
}

function kanbanPages(cards: KanbanCard[]): KanbanPages {
  return {
    pages: [
      {
        status: "inbox",
        cards,
        total: cards.length,
        hasMore: false,
        nextCursor: null,
      },
    ],
    pageParams: [undefined],
  };
}

describe("task query cache updates", () => {
  test("removes a completed task from the open list and decreases total", () => {
    const current = taskPages("open", [task()]);
    const next = applyTaskToggleToPages(current, task(), 2);
    expect(next.pages[0]?.tasks).toEqual([]);
    expect(next.pages[0]?.total).toBe(0);
  });

  test("removes a reopened task from the done list", () => {
    const current = taskPages("done", [task({ done: true })]);
    const next = applyTaskToggleToPages(current, task({ done: true }), 2);
    expect(next.pages[0]?.tasks).toEqual([]);
  });

  test("toggles the done flag in the all list without removing the row", () => {
    const current = taskPages("all", [task()]);
    const next = applyTaskToggleToPages(current, task(), 2);
    expect(next.pages[0]?.tasks).toEqual([task({ done: true, version: 2 })]);
  });

  test("updates only the version when the task text moved to another ordinal", () => {
    const current = taskPages("all", [task()]);
    const next = applyTaskToggleToPages(current, task({ ordinal: 3 }), 2);
    expect(next.pages[0]?.tasks).toEqual([task({ version: 2 })]);
  });
});

describe("kanban query cache updates", () => {
  test("removes a card from every page and keeps page totals consistent", () => {
    const first = card("note-1", 1);
    const second = card("note-2", 2);
    const third = card("note-3", 3);
    const current: KanbanPages = {
      pages: [
        { status: "inbox", cards: [first, second], total: 3, hasMore: true, nextCursor: "a" },
        { status: "inbox", cards: [third], total: 3, hasMore: false, nextCursor: null },
      ],
      pageParams: [undefined, "a"],
    };
    const next = removeCardFromKanbanPages(current, "note-2");
    expect(next.pages[0]?.cards.map((entry) => entry.noteId)).toEqual(["note-1"]);
    expect(next.pages[0]?.total).toBe(2);
    expect(next.pages[1]?.cards.map((entry) => entry.noteId)).toEqual(["note-3"]);
    expect(next.pages[1]?.total).toBe(3);
  });

  test("leaves columns untouched when the card is absent", () => {
    const current = kanbanPages([card("note-1", 1)]);
    expect(removeCardFromKanbanPages(current, "missing")).toEqual(current);
  });
});

test("search mode shares the ordinary list cache until a semantic query is submitted", () => {
  const base = { view: "all" as const, query: "" };
  expect(queryKeys.notes.list("user", { ...base, searchMode: "keyword" })).toEqual(
    queryKeys.notes.list("user", { ...base, searchMode: "semantic" }),
  );
  expect(queryKeys.notes.list("user", { ...base, query: "   ", searchMode: "keyword" })).toEqual(
    queryKeys.notes.list("user", { ...base, query: "   ", searchMode: "semantic" }),
  );
  expect(
    queryKeys.notes.list("user", { ...base, query: "想法", searchMode: "keyword" }),
  ).not.toEqual(queryKeys.notes.list("user", { ...base, query: "想法", searchMode: "semantic" }));
  expect(
    queryKeys.notes.list("user", { view: "trash", query: "想法", searchMode: "keyword" }),
  ).toEqual(queryKeys.notes.list("user", { view: "trash", query: "想法", searchMode: "semantic" }));
});
