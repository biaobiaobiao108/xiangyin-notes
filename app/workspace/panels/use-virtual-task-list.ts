import {
  buildVisibleVirtualRows,
  getCachedVirtualRowStyle,
  pruneRetainedVirtualRows,
  createVirtualRowsResizeObserver,
  observeListViewport,
  getOrCreateVirtualRefCallback,
  indexAtVirtualOffset,
} from "../../core/virtual-list";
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
import { stickyGroupOffset } from "./group-layout";
import {
  VIRTUALIZE_TASKS_AFTER,
  VIRTUAL_TASK_OVERSCAN_PX,
  estimatedTaskRowHeight,
  offsetsForTaskRows,
  resolveTaskTabFocusStep,
  type TaskVirtualRow,
} from "./virtual-task-list-layout";

export {
  flattenTaskGroups,
  taskGroupRowId,
  taskGroupRowIds,
  taskRowId,
  type TaskVirtualRow,
} from "./virtual-task-list-layout";

type Viewport = { top: number; height: number };
type PendingFocus = { rowId: string; tabIndex: number };

export function useVirtualTaskList(
  rows: readonly TaskVirtualRow[],
  retainedRowIds: ReadonlySet<string>,
  scrollRef: RefObject<HTMLDivElement | null>,
  scope: string,
  taskCount: number,
) {
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: 800 });
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const [groupHeaderHeight, setGroupHeaderHeight] = useState(40);
  const [pinnedRowId, setPinnedRowId] = useState<string | null>(null);
  const heightsRef = useRef(new Map<string, number>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const rowElementsRef = useRef(new Map<string, HTMLLIElement>());
  const rowRefCallbacksRef = useRef(new Map<string, (element: HTMLLIElement | null) => void>());
  const rowStylesRef = useRef(new Map<string, CSSProperties>());
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const contentInsetRef = useRef(0);
  const scopeRef = useRef(scope);
  const indexById = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const indexByIdRef = useRef(indexById);
  indexByIdRef.current = indexById;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const layoutOffsets = useMemo(() => {
    void measurementRevision;
    return offsetsForTaskRows(rows, heightsRef.current, groupHeaderHeight);
  }, [groupHeaderHeight, measurementRevision, rows]);
  const offsetsRef = useRef<readonly number[]>(layoutOffsets);
  offsetsRef.current = layoutOffsets;
  const isVirtualized = taskCount > VIRTUALIZE_TASKS_AFTER && typeof ResizeObserver !== "undefined";

  useLayoutEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    heightsRef.current.clear();
    rowRefCallbacksRef.current.clear();
    rowStylesRef.current.clear();
    pendingFocusRef.current = null;
    setPinnedRowId(null);
    const container = scrollRef.current;
    if (container) container.scrollTop = 0;
    setViewport((current) => ({ ...current, top: -contentInsetRef.current }));
    setMeasurementRevision((revision) => revision + 1);
  }, [scope, scrollRef]);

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
    const container = scrollRef.current;
    if (!container || !isVirtualized) return;
    const header = container.querySelector<HTMLElement>(".tasks-virtual-sticky-header");
    return observeListViewport({
      container: container,
      extraElement: header,
      readTop: () => container.scrollTop - contentInsetRef.current,
      onViewport: (next) =>
        setViewport((current) =>
          current.top === next.top && current.height === next.height ? current : next,
        ),
      updateGeometry: () => {
        const height =
          container
            .querySelector<HTMLElement>(".tasks-virtual-sticky-header")
            ?.getBoundingClientRect().height ?? 0;
        contentInsetRef.current = height;
        if (height > 0)
          setGroupHeaderHeight((current) => (Math.abs(current - height) < 0.5 ? current : height));
      },
    });
  }, [isVirtualized, scrollRef]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!isVirtualized || !container) return;
    const observer = createVirtualRowsResizeObserver({
      container: container,
      offsetsRef,
      indexByIdRef,
      rowsRef,
      heightsRef,
      readTop: () => container.scrollTop - contentInsetRef.current,
      rowAttribute: "data-task-row-id",
      estimate: (row) => estimatedTaskRowHeight(row, groupHeaderHeight),
      onAdjustedViewport: () =>
        setViewport((current) => ({
          ...current,
          top: container.scrollTop - contentInsetRef.current,
        })),
      onMeasured: () => setMeasurementRevision((revision) => revision + 1),
    });
    observerRef.current = observer;
    for (const element of rowElementsRef.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [groupHeaderHeight, isVirtualized, scope, scrollRef]);

  const startIndex = isVirtualized
    ? indexAtVirtualOffset(layoutOffsets, Math.max(0, viewport.top - VIRTUAL_TASK_OVERSCAN_PX))
    : 0;
  const endIndex = isVirtualized
    ? Math.min(
        rows.length,
        indexAtVirtualOffset(
          layoutOffsets,
          viewport.top + viewport.height + VIRTUAL_TASK_OVERSCAN_PX,
        ) + 1,
      )
    : rows.length;
  const visibleRows = useMemo(
    () =>
      buildVisibleVirtualRows(
        rows,
        startIndex,
        endIndex,
        pinnedRowId ? indexById.get(pinnedRowId) : undefined,
        layoutOffsets,
      ),
    [layoutOffsets, endIndex, indexById, pinnedRowId, rows, startIndex],
  );
  const topVisibleIndex = rows.length
    ? Math.min(indexAtVirtualOffset(layoutOffsets, viewport.top), rows.length - 1)
    : -1;
  const nextGroupTop = visibleRows.find(
    ({ row, index }) => index > topVisibleIndex && row.kind === "group",
  )?.top;

  const getRowRef = useCallback(
    (rowId: string) =>
      getOrCreateVirtualRefCallback(
        rowId,
        rowRefCallbacksRef.current,
        rowElementsRef.current,
        observerRef,
      ),
    [],
  );

  const rowStyle = useCallback(
    (top: number, inset = 12) =>
      isVirtualized ? getCachedVirtualRowStyle(rowStylesRef.current, top, inset) : undefined,
    [isVirtualized],
  );

  const onFocusCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const rowId = (event.target as HTMLElement).closest<HTMLElement>("[data-task-row-id]")?.dataset
      .taskRowId;
    setPinnedRowId(rowId ?? null);
  }, []);
  const onBlurCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const target = event.relatedTarget;
    const rowId =
      target instanceof HTMLElement
        ? target.closest<HTMLElement>("[data-task-row-id]")?.dataset.taskRowId
        : undefined;
    setPinnedRowId(rowId ?? null);
  }, []);

  useLayoutEffect(() => {
    const pendingFocus = pendingFocusRef.current;
    if (!pendingFocus) return;
    const control = scrollRef.current?.querySelector<HTMLElement>(
      `[data-task-row-id="${CSS.escape(pendingFocus.rowId)}"] [data-task-tab-index="${pendingFocus.tabIndex}"]`,
    );
    if (!control) return;
    pendingFocusRef.current = null;
    control.focus({ preventScroll: true });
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
      const container = scrollRef.current;
      if (!container) return;
      const step = resolveTaskTabFocusStep({
        rows,
        indexById: indexByIdRef.current,
        target: event.target,
        shiftKey: event.shiftKey,
        offsets: layoutOffsets,
        container,
      });
      if (!step) return;
      event.preventDefault();
      pendingFocusRef.current = { rowId: step.rowId, tabIndex: step.tabIndex };
      setPinnedRowId(step.rowId);
      container.scrollTop = step.targetTop + contentInsetRef.current;
      setViewport({ top: step.targetTop, height: container.clientHeight || viewport.height });
    },
    [isVirtualized, layoutOffsets, rows, scrollRef, viewport.height],
  );

  return {
    isVirtualized,
    visibleRows,
    topVisibleRow: topVisibleIndex < 0 ? undefined : rows[topVisibleIndex],
    stickyOffset: stickyGroupOffset(nextGroupTop, viewport.top, groupHeaderHeight),
    totalHeight: layoutOffsets[layoutOffsets.length - 1] ?? 0,
    rowStyle,
    getRowRef,
    onFocusCapture,
    onBlurCapture,
    moveTabFocus,
  };
}
