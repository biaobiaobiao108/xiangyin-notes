import {
  buildVisibleVirtualRows,
  getCachedVirtualRowStyle,
  pruneRetainedVirtualRows,
  createVirtualRowsResizeObserver,
  observeListViewport,
  getOrCreateVirtualRefCallback,
} from "../core/virtual-list";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { stickyGroupOffset } from "./panels/group-layout";
import {
  VIRTUALIZE_NOTES_AFTER,
  computeNoteRowScrollTarget,
  computeVirtualNoteWindowIndices,
  estimatedNoteRowHeight,
  offsetsForRows,
  resolveNoteTabFocusStep,
  type VirtualNoteListRow,
} from "./virtual-note-list-layout";

export {
  flattenNoteGroups,
  noteGroupRowId,
  offsetsForRows,
  type VirtualNoteListRow,
} from "./virtual-note-list-layout";

type Viewport = { top: number; height: number };

export function useVirtualNoteList(
  rows: readonly VirtualNoteListRow[],
  retainedRowIds: ReadonlySet<string>,
  scrollRef: RefObject<HTMLDivElement | null>,
  scrollElement: HTMLDivElement | null,
  scope: string,
  virtualizationCount = rows.length,
) {
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: 800 });
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const [pinnedIndex, setPinnedIndex] = useState<number | null>(null);
  const [stickyHeaderHeight, setStickyHeaderHeight] = useState(0);
  const heightsRef = useRef(new Map<string, number>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const rowElementsRef = useRef(new Map<string, HTMLLIElement>());
  const rowRefCallbacksRef = useRef(new Map<string, (element: HTMLLIElement | null) => void>());
  const rowStylesRef = useRef(new Map<string, CSSProperties>());
  const pendingFocusIdRef = useRef<string | null>(null);
  const contentInsetRef = useRef(0);
  const indexById = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const indexByIdRef = useRef(indexById);
  indexByIdRef.current = indexById;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const layoutOffsets = useMemo(() => {
    void measurementRevision;
    return offsetsForRows(rows, heightsRef.current);
  }, [rows, measurementRevision]);
  const offsetsRef = useRef<readonly number[]>(layoutOffsets);
  offsetsRef.current = layoutOffsets;
  const isVirtualized = virtualizationCount > VIRTUALIZE_NOTES_AFTER;
  const hasGroupRows = rows[0]?.kind === "group";

  useLayoutEffect(() => {
    heightsRef.current.clear();
    rowRefCallbacksRef.current.clear();
    rowStylesRef.current.clear();
    if (scrollElement) scrollElement.scrollTop = 0;
    setViewport((current) => ({ ...current, top: 0 }));
    setPinnedIndex(null);
    setMeasurementRevision((revision) => revision + 1);
  }, [scope, scrollElement]);

  useLayoutEffect(() => {
    pruneRetainedVirtualRows(
      retainedRowIds,
      heightsRef.current,
      rowRefCallbacksRef.current,
      rowElementsRef.current,
      observerRef.current,
    );
  }, [retainedRowIds]);

  useLayoutEffect(() => {
    if (!scrollElement || !isVirtualized) return;
    const header = scrollElement.querySelector<HTMLElement>(
      ".note-list-group-header.is-virtual-sticky",
    );
    return observeListViewport({
      container: scrollElement,
      extraElement: header,
      readTop: () => Math.max(0, scrollElement.scrollTop - contentInsetRef.current),
      onViewport: (next) =>
        setViewport((current) =>
          current.top === next.top && current.height === next.height ? current : next,
        ),
      updateGeometry: () => {
        const height =
          scrollElement
            .querySelector<HTMLElement>(".note-list-group-header.is-virtual-sticky")
            ?.getBoundingClientRect().height ?? 0;
        contentInsetRef.current =
          Number.parseFloat(getComputedStyle(scrollElement).paddingTop) || 0;
        setStickyHeaderHeight((current) => (Math.abs(current - height) < 0.5 ? current : height));
      },
    });
  }, [hasGroupRows, isVirtualized, scrollElement, scrollRef]);

  useLayoutEffect(() => {
    if (!scrollElement || !isVirtualized || typeof ResizeObserver === "undefined") return;
    const observer = createVirtualRowsResizeObserver({
      container: scrollElement,
      offsetsRef,
      indexByIdRef,
      rowsRef,
      heightsRef,
      readTop: () => scrollElement.scrollTop - contentInsetRef.current,
      rowAttribute: "data-note-id",
      estimate: estimatedNoteRowHeight,

      onMeasured: () => setMeasurementRevision((revision) => revision + 1),
    });
    observerRef.current = observer;
    for (const element of rowElementsRef.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [isVirtualized, scrollElement, scrollRef]);

  const { startIndex, topVisibleIndex, endIndex } = computeVirtualNoteWindowIndices({
    offsets: layoutOffsets,
    viewportTop: viewport.top,
    viewportHeight: viewport.height,
    stickyHeaderHeight,
    rowCount: rows.length,
    isVirtualized,
  });
  const visibleRows = useMemo(
    () => buildVisibleVirtualRows(rows, startIndex, endIndex, pinnedIndex, layoutOffsets),
    [endIndex, layoutOffsets, pinnedIndex, rows, startIndex],
  );
  const nextGroupTop = visibleRows.find(
    ({ row, index }) => index > topVisibleIndex && row.kind === "group",
  )?.top;

  const getRowRef = useCallback(
    (noteId: string) =>
      getOrCreateVirtualRefCallback(
        noteId,
        rowRefCallbacksRef.current,
        rowElementsRef.current,
        observerRef,
      ),
    [],
  );

  const rowStyle = useCallback(
    (top: number) =>
      isVirtualized ? getCachedVirtualRowStyle(rowStylesRef.current, top, 0) : undefined,
    [isVirtualized],
  );

  const onFocusCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const noteId = (event.target as HTMLElement).closest<HTMLElement>("[data-note-id]")?.dataset
      .noteId;
    setPinnedIndex(noteId ? (indexByIdRef.current.get(noteId) ?? null) : null);
  }, []);
  const onBlurCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof HTMLElement && nextTarget.closest("[data-note-id]")) return;
    setPinnedIndex(null);
  }, []);

  useLayoutEffect(() => {
    const focusId = pendingFocusIdRef.current;
    if (!focusId) return;
    const row = scrollRef.current?.querySelector<HTMLButtonElement>(
      `[data-note-id="${CSS.escape(focusId)}"] .note-row`,
    );
    if (row) {
      pendingFocusIdRef.current = null;
      row.focus();
    }
  }, [scrollRef, visibleRows]);

  const moveTabFocus = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (
        !isVirtualized ||
        event.key !== "Tab" ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        !(event.target instanceof HTMLElement)
      )
        return;
      const currentId = event.target.closest<HTMLElement>("[data-note-id]")?.dataset.noteId;
      const container = scrollRef.current;
      if (!currentId || !container) return;
      const step = resolveNoteTabFocusStep({
        rows,
        indexById: indexByIdRef.current,
        currentId,
        shiftKey: event.shiftKey,
        startIndex,
        endIndex,
        offsets: layoutOffsets,
        clientHeight: container.clientHeight,
      });
      if (!step) return;
      event.preventDefault();
      pendingFocusIdRef.current = step.focusId;
      setPinnedIndex(step.nextIndex);
      container.scrollTop = step.targetScrollTop + contentInsetRef.current;
      setViewport({ top: step.targetScrollTop, height: container.clientHeight || viewport.height });
    },
    [endIndex, isVirtualized, layoutOffsets, rows, scrollRef, startIndex, viewport.height],
  );

  const focusRow = useCallback(
    (noteId: string) => {
      const index = indexByIdRef.current.get(noteId);
      const container = scrollRef.current;
      if (index === undefined || !container) return;
      pendingFocusIdRef.current = noteId;
      setPinnedIndex(index);
      const target = computeNoteRowScrollTarget({
        index,
        offsets: offsetsRef.current,
        rows: rowsRef.current,
        container,
        contentInset: contentInsetRef.current,
      });
      if (target === null) return;
      container.scrollTop = target + contentInsetRef.current;
      setViewport({ top: target, height: container.clientHeight || viewport.height });
    },
    [scrollRef, viewport.height],
  );

  return {
    isVirtualized,
    visibleRows,
    topVisibleRow: topVisibleIndex < 0 ? undefined : rows[topVisibleIndex],
    stickyOffset: stickyGroupOffset(
      nextGroupTop,
      viewport.top - stickyHeaderHeight,
      stickyHeaderHeight,
    ),
    totalHeight: layoutOffsets[layoutOffsets.length - 1] ?? 0,
    rowStyle,
    getRowRef,
    moveTabFocus,
    focusRow,
    onFocusCapture,
    onBlurCapture,
  };
}
