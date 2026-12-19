import { indexAtVirtualOffset, virtualRowOffsets } from "../core/virtual-list";

import type { NoteSummary } from "../../shared/types";
import type { NoteGroup } from "./helpers";

export const VIRTUAL_NOTE_OVERSCAN_PX = 720;
export const VIRTUALIZE_NOTES_AFTER = 140;
export const ESTIMATED_NOTE_ROW_HEIGHT = 120;
const GROUP_HEADER_HEIGHT = 30;

export type VirtualNoteListRow =
  | { id: string; kind: "note"; note: NoteSummary; groupId?: string }
  | { id: string; kind: "group"; group: NoteGroup; firstGroup: boolean };

export function noteGroupRowId(groupId: string) {
  return `group-marker:${groupId}`;
}

export function flattenNoteGroups(groups: readonly NoteGroup[]) {
  const rows: VirtualNoteListRow[] = [];
  for (const group of groups) {
    if (group.notes.length === 0) continue;
    rows.push({
      id: noteGroupRowId(group.id),
      kind: "group",
      group,
      firstGroup: rows.length === 0,
    });
    for (const note of group.notes) {
      rows.push({ id: note.id, kind: "note", note, groupId: group.id });
    }
  }
  return rows;
}

export function estimatedNoteRowHeight(row: VirtualNoteListRow) {
  if (row.kind === "group") return row.firstGroup ? 0 : GROUP_HEADER_HEIGHT;
  return ESTIMATED_NOTE_ROW_HEIGHT;
}

export function offsetsForRows(rows: readonly VirtualNoteListRow[], heights: Map<string, number>) {
  return virtualRowOffsets(rows, (row) =>
    row.kind === "group" && row.firstGroup
      ? 0
      : (heights.get(row.id) ?? estimatedNoteRowHeight(row)),
  );
}

export function resolveNoteTabFocusStep(options: {
  rows: readonly VirtualNoteListRow[];
  indexById: ReadonlyMap<string, number>;
  currentId: string;
  shiftKey: boolean;
  startIndex: number;
  endIndex: number;
  offsets: readonly number[];
  clientHeight: number;
}) {
  const { rows, indexById, currentId, shiftKey, startIndex, endIndex, offsets, clientHeight } =
    options;
  const currentIndex = indexById.get(currentId);
  if (currentIndex === undefined) return null;
  const direction = shiftKey ? -1 : 1;
  const isFocusableRow = (index: number) => rows[index]?.kind === "note";
  let nextIndex = currentIndex + direction;
  while (nextIndex >= 0 && nextIndex < rows.length && !isFocusableRow(nextIndex)) {
    nextIndex += direction;
  }
  let boundaryIndex: number | null = null;
  if (shiftKey) {
    for (let index = startIndex; index < endIndex; index += 1) {
      if (!isFocusableRow(index)) continue;
      boundaryIndex = index;
      break;
    }
  } else {
    for (let index = endIndex - 1; index >= startIndex; index -= 1) {
      if (!isFocusableRow(index)) continue;
      boundaryIndex = index;
      break;
    }
  }
  const focusedOutsideWindow = currentIndex < startIndex || currentIndex >= endIndex;
  if (
    (!focusedOutsideWindow && currentIndex !== boundaryIndex) ||
    nextIndex < 0 ||
    nextIndex >= rows.length
  ) {
    return null;
  }
  const nextTop = offsets[nextIndex]!;
  const nextHeight = offsets[nextIndex + 1]! - nextTop;
  const targetScrollTop = shiftKey
    ? Math.max(0, nextTop - clientHeight + nextHeight + 80)
    : Math.max(0, nextTop - 80);
  return { nextIndex, focusId: rows[nextIndex]!.id, targetScrollTop };
}

export function computeNoteRowScrollTarget(options: {
  index: number;
  offsets: readonly number[];
  rows: readonly VirtualNoteListRow[];
  container: HTMLDivElement;
  contentInset: number;
}) {
  const { index, offsets, rows, container, contentInset } = options;
  const top = offsets[index] ?? 0;
  const row = rows[index];
  const bottom =
    offsets[index + 1] ?? top + (row ? estimatedNoteRowHeight(row) : ESTIMATED_NOTE_ROW_HEIGHT);
  const visibleTop = container.scrollTop - contentInset;
  if (top >= visibleTop && bottom <= visibleTop + container.clientHeight) return null;
  return Math.max(0, top - 80);
}

export function computeVirtualNoteWindowIndices(options: {
  offsets: readonly number[];
  viewportTop: number;
  viewportHeight: number;
  stickyHeaderHeight: number;
  rowCount: number;
  isVirtualized: boolean;
}) {
  const { offsets, viewportTop, viewportHeight, stickyHeaderHeight, rowCount, isVirtualized } =
    options;
  const startIndex = isVirtualized
    ? indexAtVirtualOffset(offsets, Math.max(0, viewportTop - VIRTUAL_NOTE_OVERSCAN_PX))
    : 0;
  const topVisibleIndex = rowCount
    ? Math.min(indexAtVirtualOffset(offsets, viewportTop - stickyHeaderHeight), rowCount - 1)
    : -1;
  const endIndex = isVirtualized
    ? Math.min(
        rowCount,
        indexAtVirtualOffset(offsets, viewportTop + viewportHeight + VIRTUAL_NOTE_OVERSCAN_PX) + 1,
      )
    : rowCount;
  return { startIndex, topVisibleIndex, endIndex };
}
