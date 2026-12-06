import { expect, test } from "bun:test";
import type { KanbanCard, KanbanStatus } from "../shared/types";
import { applyKanbanDrop } from "../app/workspace/panels/kanban-drag";

function card(id: string, status: KanbanStatus): KanbanCard {
  return {
    noteId: id,
    userId: "user",
    status,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    note: {
      id,
      title: id,
      preview: "",
      thumbnail: null,
      notebookId: "inbox",
      notebookName: "收件箱",
      isFavorite: false,
      deletedAt: null,
      version: 1,
      createdAt: 0,
      updatedAt: 0,
      tags: [],
    },
  };
}

function column(cards: KanbanCard[]) {
  return {
    cards,
    total: cards.length,
    hasMore: false,
    nextCursor: null,
    isLoadingMore: false,
    loadMoreError: null,
  };
}

test("a pending cross-column drop stays visible exactly once as either column refreshes", () => {
  const moving = card("moving", "inbox");
  const saved = { ...moving, status: "doing" as const, updatedAt: 1 };
  const anchor = card("anchor", "doing");
  const before = { inbox: column([moving]), doing: column([anchor]), done: column([]) };
  const confirmed = { ...before, inbox: column([]), doing: column([saved, anchor]) };
  const drop = {
    card: moving,
    targetStatus: "doing" as const,
    placement: { beforeNoteId: anchor.noteId },
  };

  for (const columns of [
    before,
    { ...before, inbox: confirmed.inbox },
    { ...before, doing: confirmed.doing },
    confirmed,
  ]) {
    const result = applyKanbanDrop(columns, drop);
    expect(result.inbox.cards).toEqual([]);
    expect(result.inbox.total).toBe(0);
    expect(result.doing.cards.map((item) => item.noteId)).toEqual(["moving", "anchor"]);
    expect(result.doing.total).toBe(2);
  }
});
