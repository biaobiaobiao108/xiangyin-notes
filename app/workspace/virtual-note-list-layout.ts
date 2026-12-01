import type { CSSProperties } from "react";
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
  const baseOffsets = new Array<number>(rows.length + 1);
  baseOffsets[0] = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    baseOffsets[index + 1] =
      baseOffsets[index]! +
      (row.kind === "group" && row.firstGroup
        ? 0
        : (heights.get(row.id) ?? estimatedNoteRowHeight(row)));
  }
  return baseOffsets;
}

export function indexAtNoteOffset(offsets: readonly number[], offset: number) {
  const count = offsets.length - 1;
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.min(low, count);
}

export function readResizedElementHeight(entry: ResizeObserverEntry, element: HTMLElement) {
  const borderBox = entry.borderBoxSize as unknown as
    ResizeObserverSize | readonly ResizeObserverSize[] | undefined;
  const measuredHeight = borderBox
    ? "blockSize" in borderBox
      ? borderBox.blockSize
      : borderBox[0]?.blockSize
    : undefined;
  return measuredHeight ?? element.getBoundingClientRect().height;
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

export function observeNoteListContainer(options: {
  container: HTMLDivElement;
  contentInsetRef: { current: number };
  onViewport: (next: { top: number; height: number }) => void;
  onStickyHeaderHeight: (height: number) => void;
}) {
  const { container, contentInsetRef, onViewport, onStickyHeaderHeight } = options;
  let scrollFrame = 0;
  let viewportHeight = container.clientHeight || 800;
  const updateViewport = () => {
    onViewport({
      top: Math.max(0, container.scrollTop - contentInsetRef.current),
      height: viewportHeight,
    });
  };
  const updateGeometry = () => {
    contentInsetRef.current = Number.parseFloat(getComputedStyle(container).paddingTop) || 0;
    const header = container.querySelector<HTMLElement>(
      ".note-list-group-header.is-virtual-sticky",
    );
    onStickyHeaderHeight(header?.getBoundingClientRect().height ?? 0);
    viewportHeight = container.clientHeight || viewportHeight;
    updateViewport();
  };
  const onScroll = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      updateViewport();
    });
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateGeometry);
  resizeObserver?.observe(container);
  const header = container.querySelector<HTMLElement>(".note-list-group-header.is-virtual-sticky");
  if (header) resizeObserver?.observe(header);
  container.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", updateGeometry, { passive: true });
  updateGeometry();
  return () => {
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    container.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", updateGeometry);
    resizeObserver?.disconnect();
  };
}

export function createNoteRowsResizeObserver(options: {
  container: HTMLDivElement;
  contentInsetRef: { current: number };
  offsetsRef: { current: readonly number[] };
  indexByIdRef: { current: ReadonlyMap<string, number> };
  rowsRef: { current: readonly VirtualNoteListRow[] };
  heightsRef: { current: Map<string, number> };
  onMeasured: () => void;
}) {
  const { container, contentInsetRef, offsetsRef, indexByIdRef, rowsRef, heightsRef, onMeasured } =
    options;
  return new ResizeObserver((entries) => {
    const anchorIndex = indexAtNoteOffset(
      offsetsRef.current,
      Math.max(0, container.scrollTop - contentInsetRef.current),
    );
    let anchorAdjustment = 0;
    let changed = false;
    for (const entry of entries) {
      const element = entry.target as HTMLLIElement;
      const noteId = element.dataset.noteId;
      const index = noteId ? indexByIdRef.current.get(noteId) : undefined;
      if (!noteId || index === undefined) continue;
      const nextHeight = readResizedElementHeight(entry, element);
      if (!Number.isFinite(nextHeight) || nextHeight <= 0) continue;
      const previousHeight =
        heightsRef.current.get(noteId) ?? estimatedNoteRowHeight(rowsRef.current[index]!);
      if (Math.abs(previousHeight - nextHeight) < 0.75) continue;
      heightsRef.current.set(noteId, nextHeight);
      if (index < anchorIndex) anchorAdjustment += nextHeight - previousHeight;
      changed = true;
    }
    if (!changed) return;
    if (anchorAdjustment !== 0) container.scrollTop += anchorAdjustment;
    onMeasured();
  });
}

export function buildVisibleVirtualRows<T>(
  rows: readonly T[],
  startIndex: number,
  endIndex: number,
  pinnedIndex: number | undefined | null,
  offsets: readonly number[],
) {
  const indices = new Set<number>();
  for (let index = startIndex; index < endIndex; index += 1) indices.add(index);
  if (
    pinnedIndex !== null &&
    pinnedIndex !== undefined &&
    pinnedIndex >= 0 &&
    pinnedIndex < rows.length
  ) {
    indices.add(pinnedIndex);
  }
  return [...indices]
    .sort((left, right) => left - right)
    .flatMap((index) => {
      const row = rows[index];
      return row ? [{ row, index, top: offsets[index]! }] : [];
    });
}

export function getCachedVirtualRowStyle(
  cache: Map<string, CSSProperties>,
  top: number,
  inset: number,
) {
  const key = `${inset}:${top}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const style: CSSProperties = {
    position: "absolute",
    insetInline: inset,
    top: 0,
    transform: `translateY(${top}px)`,
  };
  if (cache.size > 512) cache.clear();
  cache.set(key, style);
  return style;
}

export function pruneRetainedVirtualRows(
  retainedRowIds: ReadonlySet<string>,
  heights: Map<string, number>,
  callbacks: Map<string, (element: HTMLLIElement | null) => void>,
  elements: Map<string, HTMLLIElement>,
  observer: ResizeObserver | null,
) {
  for (const rowId of heights.keys()) {
    if (!retainedRowIds.has(rowId)) heights.delete(rowId);
  }
  for (const rowId of callbacks.keys()) {
    if (retainedRowIds.has(rowId)) continue;
    const element = elements.get(rowId);
    if (element) observer?.unobserve(element);
    elements.delete(rowId);
    callbacks.delete(rowId);
  }
}

export function getOrCreateVirtualRefCallback<T extends HTMLElement>(
  id: string,
  callbacks: Map<string, (element: T | null) => void>,
  elements: Map<string, T>,
  observerRef: { current: ResizeObserver | null },
  deleteCallbackOnUnmount = false,
) {
  let callback = callbacks.get(id);
  if (!callback) {
    callback = (element) => {
      const previous = elements.get(id);
      if (element) {
        if (previous && previous !== element) observerRef.current?.unobserve(previous);
        if (previous !== element) {
          elements.set(id, element);
          observerRef.current?.observe(element);
        }
      } else if (previous) {
        observerRef.current?.unobserve(previous);
        elements.delete(id);
        if (deleteCallbackOnUnmount) callbacks.delete(id);
      }
    };
    callbacks.set(id, callback);
  }
  return callback;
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
    ? indexAtNoteOffset(offsets, Math.max(0, viewportTop - VIRTUAL_NOTE_OVERSCAN_PX))
    : 0;
  const topVisibleIndex = rowCount
    ? Math.min(indexAtNoteOffset(offsets, viewportTop - stickyHeaderHeight), rowCount - 1)
    : -1;
  const endIndex = isVirtualized
    ? Math.min(
        rowCount,
        indexAtNoteOffset(offsets, viewportTop + viewportHeight + VIRTUAL_NOTE_OVERSCAN_PX) + 1,
      )
    : rowCount;
  return { startIndex, topVisibleIndex, endIndex };
}
