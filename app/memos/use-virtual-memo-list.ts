import {
  getOrCreateVirtualRefCallback,
  indexAtVirtualOffset,
  buildVisibleVirtualRows,
  getCachedVirtualRowStyle,
  pruneRetainedVirtualRows,
  createVirtualRowsResizeObserver,
  observeListViewport,
  virtualRowOffsets,
} from "../core/virtual-list";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import type { Memo } from "../../shared/types";

const VIRTUALIZE_AFTER = 24;
const ESTIMATED_DAY_HEIGHT = 44;
const ESTIMATED_MEMO_HEIGHT = 160;
const OVERSCAN_PX = 720;

export function shouldVirtualizeMemoList(
  memoCount: number,
  hasResizeObserver: boolean,
  virtualizationOverride: boolean | null = null,
) {
  return hasResizeObserver && (virtualizationOverride ?? memoCount > VIRTUALIZE_AFTER);
}

export type MemoVirtualRow =
  | { id: string; kind: "day"; date: string; first: boolean }
  | { id: string; kind: "memo"; memo: Memo };

type MemoGroup = { date: string; items: Memo[] };
type Viewport = { top: number; height: number };

export function includePinnedMemo(memos: readonly Memo[], pinnedMemo: Memo | null) {
  if (!pinnedMemo || memos.some((memo) => memo.id === pinnedMemo.id)) return [...memos];
  return [...memos, pinnedMemo].sort((left, right) => right.createdAt - left.createdAt);
}

export function memoDayRowId(date: string) {
  return `day:${date}`;
}

export function memoRowId(id: string) {
  return `memo:${id}`;
}

export function memoUsesPageScroller(_viewportWidth: number) {
  return true;
}

export function useMemoPageScroller() {
  return true;
}

export function flattenMemoGroups(groups: readonly MemoGroup[]) {
  const rows: MemoVirtualRow[] = [];
  for (const group of groups) {
    if (group.items.length === 0) continue;
    rows.push({
      id: memoDayRowId(group.date),
      kind: "day",
      date: group.date,
      first: rows.length === 0,
    });
    for (const memo of group.items) rows.push({ id: memoRowId(memo.id), kind: "memo", memo });
  }
  return rows;
}

function estimatedRowHeight(row: MemoVirtualRow) {
  return row.kind === "day"
    ? row.first
      ? ESTIMATED_DAY_HEIGHT - 24
      : ESTIMATED_DAY_HEIGHT
    : ESTIMATED_MEMO_HEIGHT;
}

export function memoRowOffsets(rows: readonly MemoVirtualRow[], heights: Map<string, number>) {
  return virtualRowOffsets(rows, (row) => heights.get(row.id) ?? estimatedRowHeight(row));
}

function memoViewportTop(container: HTMLElement, list: HTMLElement | null) {
  return Math.max(
    0,
    list
      ? container.getBoundingClientRect().top - list.getBoundingClientRect().top
      : container.scrollTop,
  );
}
export function useVirtualMemoList(
  rows: readonly MemoVirtualRow[],
  scrollRef: RefObject<HTMLDivElement | null>,
  pageScrollRef: RefObject<HTMLElement | null>,
  pageScroller: boolean,
  scope: string,
  memoCount: number,
  pinnedRowId: string | null,
  virtualizationOverride: boolean | null = null,
) {
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: 800 });
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const heightsRef = useRef(new Map<string, number>());
  const elementsRef = useRef(new Map<string, HTMLElement>());
  const refCallbacksRef = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const listElementRef = useRef<HTMLDivElement | null>(null);
  const rowStylesRef = useRef(new Map<string, CSSProperties>());
  const indexById = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const indexByIdRef = useRef(indexById);
  indexByIdRef.current = indexById;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const isVirtualized = shouldVirtualizeMemoList(
    memoCount,
    typeof ResizeObserver !== "undefined",
    virtualizationOverride,
  );
  const offsets = useMemo(() => {
    // Measurements live in a mutable ref; the revision deliberately invalidates this layout.
    void measurementRevision;
    return memoRowOffsets(rows, heightsRef.current);
  }, [measurementRevision, rows]);
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const container = pageScroller ? pageScrollRef.current : scrollRef.current;

  useLayoutEffect(() => {
    heightsRef.current.clear();
    rowStylesRef.current.clear();
    if (container) container.scrollTop = 0;
    setViewport((current) => (current.top === 0 ? current : { ...current, top: 0 }));
    setMeasurementRevision((revision) => revision + 1);
  }, [container, scope]);

  useLayoutEffect(() => {
    const presentIds = new Set(rows.map((row) => row.id));
    pruneRetainedVirtualRows(
      presentIds,
      heightsRef.current,
      refCallbacksRef.current,
      elementsRef.current,
      observerRef.current,
    );
  }, [rows]);

  useLayoutEffect(() => {
    if (!container || !isVirtualized) return;
    return observeListViewport({
      container,
      readTop: () => memoViewportTop(container, listElementRef.current),
      onViewport: (next) =>
        setViewport((current) =>
          current.top === next.top && current.height === next.height ? current : next,
        ),
    });
  }, [container, isVirtualized, scope]);

  useLayoutEffect(() => {
    if (!container || !isVirtualized || typeof ResizeObserver === "undefined") return;
    const observer = createVirtualRowsResizeObserver({
      container,
      readTop: () => memoViewportTop(container, listElementRef.current),
      rowAttribute: "data-memo-row-id",
      estimate: estimatedRowHeight,
      offsetsRef,
      indexByIdRef,
      rowsRef,
      heightsRef,
      onMeasured: () => setMeasurementRevision((revision) => revision + 1),
    });
    observerRef.current = observer;
    for (const element of elementsRef.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [container, isVirtualized, scope]);

  const getRowRef = useCallback((rowId: string) => {
    return getOrCreateVirtualRefCallback(
      rowId,
      refCallbacksRef.current,
      elementsRef.current,
      observerRef,
    );
  }, []);

  const rowStyle = useCallback(
    (top: number) => {
      if (!isVirtualized) return undefined;
      return getCachedVirtualRowStyle(rowStylesRef.current, top, 0);
    },
    [isVirtualized],
  );

  const startIndex = isVirtualized
    ? indexAtVirtualOffset(offsets, Math.max(0, viewport.top - OVERSCAN_PX))
    : 0;
  const endIndex = isVirtualized
    ? Math.min(
        rows.length,
        indexAtVirtualOffset(offsets, viewport.top + viewport.height + OVERSCAN_PX) + 1,
      )
    : rows.length;
  const visibleRows = useMemo(() => {
    return buildVisibleVirtualRows(
      rows,
      startIndex,
      endIndex,
      pinnedRowId ? indexById.get(pinnedRowId) : undefined,
      offsets,
    );
  }, [endIndex, indexById, offsets, pinnedRowId, rows, startIndex]);

  return {
    isVirtualized,
    visibleRows,
    totalHeight: offsets[offsets.length - 1] ?? 0,
    rowStyle,
    getRowRef,
    listRef: listElementRef,
  };
}
