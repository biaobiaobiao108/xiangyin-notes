import { useLayoutEffect, useRef } from "react";
import { createVirtualRowsResizeObserver, observeListViewport } from "../core/virtual-list";

type Viewport = { top: number; height: number };

type VirtualListObserversOptions<Row, Element extends HTMLElement> = {
  containerRef: { current: HTMLElement | null };
  // 容器元素更换时变化的值（如元素 state），让观察随新容器重建；省略时只随 enabled 与 resetKey 重建。
  containerKey?: unknown;
  enabled: boolean;
  // 容器结构变化时重建观察，例如分组头出现或消失。
  resetKey?: unknown;
  headerSelector: string;
  rowAttribute: string;
  readTop: (container: HTMLElement) => number;
  updateGeometry: (container: HTMLElement, headerHeight: number) => void;
  onViewport: (viewport: Viewport) => void;
  estimate: (row: Row) => number;
  onAdjustedViewport?: (container: HTMLElement) => void;
  onMeasured: () => void;
  offsetsRef: { current: readonly number[] };
  indexByIdRef: { current: ReadonlyMap<string, number> };
  rowsRef: { current: readonly Row[] };
  heightsRef: { current: Map<string, number> };
  rowElementsRef: { current: Map<string, Element> };
  observerRef: { current: ResizeObserver | null };
};

export function useVirtualListObservers<Row, Element extends HTMLElement = HTMLElement>(
  options: VirtualListObserversOptions<Row, Element>,
) {
  const {
    containerRef,
    containerKey,
    enabled,
    resetKey,
    headerSelector,
    rowAttribute,
    offsetsRef,
    indexByIdRef,
    rowsRef,
    heightsRef,
    rowElementsRef,
    observerRef,
  } = options;
  // 回调每次渲染都可能是新函数；观察器只随容器与启用状态重建，回调始终读最新值。
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;
    const header = container.querySelector<HTMLElement>(headerSelector);
    return observeListViewport({
      container,
      extraElement: header,
      readTop: () => callbacksRef.current.readTop(container),
      onViewport: (next) => callbacksRef.current.onViewport(next),
      updateGeometry: () => {
        const height =
          container.querySelector<HTMLElement>(headerSelector)?.getBoundingClientRect().height ?? 0;
        callbacksRef.current.updateGeometry(container, height);
      },
    });
  }, [containerRef, containerKey, enabled, headerSelector, resetKey]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled || typeof ResizeObserver === "undefined") return;
    const observer = createVirtualRowsResizeObserver({
      container,
      offsetsRef,
      indexByIdRef,
      rowsRef,
      heightsRef,
      readTop: () => callbacksRef.current.readTop(container),
      rowAttribute,
      estimate: (row) => callbacksRef.current.estimate(row),
      onAdjustedViewport: () => callbacksRef.current.onAdjustedViewport?.(container),
      onMeasured: () => callbacksRef.current.onMeasured(),
    });
    observerRef.current = observer;
    for (const element of rowElementsRef.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [
    containerRef,
    containerKey,
    enabled,
    resetKey,
    rowAttribute,
    offsetsRef,
    indexByIdRef,
    rowsRef,
    heightsRef,
    rowElementsRef,
    observerRef,
  ]);
}
