import type { KanbanCard, KanbanPlacement, KanbanStatus } from "../../../shared/types";
import type { KanbanColumnData } from "./kanban-column";

type KanbanColumns = Record<KanbanStatus, KanbanColumnData>;

type KanbanDrop = {
  card: KanbanCard;
  targetStatus: KanbanStatus;
  placement: KanbanPlacement;
};

export function applyKanbanDrop(columns: KanbanColumns, drop: KanbanDrop): KanbanColumns {
  const { card, targetStatus, placement } = drop;
  const { noteId } = card;
  const source = columns[card.status];
  const target = columns[targetStatus];
  const currentIndex = target.cards.findIndex((candidate) => candidate.noteId === noteId);
  const cards = target.cards.filter((candidate) => candidate.noteId !== noteId);
  const anchorId = placement.afterNoteId ?? placement.beforeNoteId;
  const anchorIndex = cards.findIndex((candidate) => candidate.noteId === anchorId);
  let index = cards.length;
  if (anchorIndex >= 0) index = anchorIndex + (placement.afterNoteId ? 1 : 0);
  else if (anchorId && currentIndex >= 0) index = currentIndex;
  if (source === target && index === currentIndex) return columns;

  const currentCard =
    target.cards[currentIndex] ?? source.cards.find((candidate) => candidate.noteId === noteId);
  const latestCard = currentCard ?? card;
  cards.splice(
    index,
    0,
    latestCard.status === targetStatus ? latestCard : { ...latestCard, status: targetStatus },
  );
  const nextTarget = { ...target, cards, total: target.total + cards.length - target.cards.length };
  if (source === target) return { ...columns, [targetStatus]: nextTarget };

  // The source and destination queries can finish refreshing in either order.
  const sourceCards = source.cards.filter((candidate) => candidate.noteId !== noteId);
  return {
    ...columns,
    [card.status]: {
      ...source,
      cards: sourceCards,
      total: source.total + sourceCards.length - source.cards.length,
    },
    [targetStatus]: nextTarget,
  };
}

export const KANBAN_DRAG_MIME_TYPE = "application/x-xiangying-kanban-card";

export type KanbanDragPayload = {
  noteId: string;
};

export function parseKanbanDragPayload(
  dataTransfer: DataTransfer | null,
): KanbanDragPayload | null {
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(KANBAN_DRAG_MIME_TYPE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { noteId?: unknown }).noteId === "string"
    ) {
      return parsed as KanbanDragPayload;
    }
  } catch {
    return null;
  }
  return null;
}
