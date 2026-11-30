import type { InfiniteData } from "@tanstack/react-query";
import type { KanbanCardsResponse, KanbanStatus } from "../../../shared/types";

export type KanbanPage = KanbanCardsResponse & { status: KanbanStatus };
export type KanbanPages = InfiniteData<KanbanPage, string | undefined>;

export function removeCardFromKanbanPages(current: KanbanPages, noteId: string): KanbanPages {
  const pages = current.pages.map((page) => {
    const cards = page.cards.filter((card) => card.noteId !== noteId);
    const removed = page.cards.length - cards.length;
    return removed ? { ...page, cards, total: Math.max(0, page.total - removed) } : page;
  });
  return { ...current, pages };
}
