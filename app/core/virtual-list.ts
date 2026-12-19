import type { CSSProperties } from "react";
export function indexAtVirtualOffset(offsets: readonly number[], offset: number) {
  const count = Math.max(0, offsets.length - 1);
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.min(low, count);
}

export function readResizedElementHeight(entry: ResizeObserverEntry, element: Element) {
  const borderBox = entry.borderBoxSize as unknown as
    ResizeObserverSize | readonly ResizeObserverSize[] | undefined;
  const measuredHeight = borderBox
    ? "blockSize" in borderBox
      ? borderBox.blockSize
      : borderBox[0]?.blockSize
    : undefined;
  return measuredHeight ?? element.getBoundingClientRect().height;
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

export function observeVirtualViewport(
  container: HTMLElement,
  updateViewport: () => void,
  updateGeometry: () => void,
  extraElement?: HTMLElement | null,
) {
  let frame = 0;
  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      updateViewport();
    });
  };
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateGeometry);
  observer?.observe(container);
  if (extraElement) observer?.observe(extraElement);
  container.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", updateGeometry, { passive: true });
  updateGeometry();
  return () => {
    if (frame) cancelAnimationFrame(frame);
    container.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", updateGeometry);
    observer?.disconnect();
  };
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

export function pruneRetainedVirtualRows<T extends HTMLElement>(
  retainedRowIds: ReadonlySet<string>,
  heights: Map<string, number>,
  callbacks: Map<string, (element: T | null) => void>,
  elements: Map<string, T>,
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

export function virtualRowOffsets<T>(rows: readonly T[], height: (row: T) => number) {
  const offsets = new Array<number>(rows.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < rows.length; index++)
    offsets[index + 1] = offsets[index]! + height(rows[index]!);
  return offsets;
}

export function observeListViewport(options: {
  container: HTMLElement;
  readTop: () => number;
  onViewport: (next: { top: number; height: number }) => void;
  updateGeometry?: () => void;
  extraElement?: HTMLElement | null;
}) {
  const { container, readTop, onViewport } = options;
  let height = container.clientHeight || 800;
  const update = () => onViewport({ top: readTop(), height });
  return observeVirtualViewport(
    container,
    update,
    () => {
      options.updateGeometry?.();
      height = container.clientHeight || height;
      update();
    },
    options.extraElement,
  );
}
export function createVirtualRowsResizeObserver<T>(options: {
  container: HTMLElement;
  readTop: () => number;
  rowAttribute: string;
  estimate: (row: T) => number;
  onAdjustedViewport?: () => void;
  offsetsRef: { current: readonly number[] };
  indexByIdRef: { current: ReadonlyMap<string, number> };
  rowsRef: { current: readonly T[] };
  heightsRef: { current: Map<string, number> };
  onMeasured: () => void;
}) {
  const {
    container,
    readTop,
    estimate,
    rowAttribute,
    offsetsRef,
    indexByIdRef,
    rowsRef,
    heightsRef,
    onMeasured,
  } = options;
  return new ResizeObserver((entries) => {
    const anchorIndex = indexAtVirtualOffset(offsetsRef.current, Math.max(0, readTop()));
    let anchorAdjustment = 0;
    let changed = false;
    for (const entry of entries) {
      const element = entry.target;
      const rowId = element.getAttribute(rowAttribute);
      const index = rowId ? indexByIdRef.current.get(rowId) : undefined;
      if (!rowId || index === undefined) continue;
      const nextHeight = readResizedElementHeight(entry, element);
      if (!Number.isFinite(nextHeight) || nextHeight <= 0) continue;
      const previousHeight = heightsRef.current.get(rowId) ?? estimate(rowsRef.current[index]!);
      if (Math.abs(previousHeight - nextHeight) < 0.75) continue;
      heightsRef.current.set(rowId, nextHeight);
      if (index < anchorIndex) anchorAdjustment += nextHeight - previousHeight;
      changed = true;
    }
    if (!changed) return;
    if (anchorAdjustment !== 0) {
      container.scrollTop += anchorAdjustment;
      options.onAdjustedViewport?.();
    }
    onMeasured();
  });
}
