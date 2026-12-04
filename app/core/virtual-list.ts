export function indexAtVirtualOffset(offsets: readonly number[], offset: number) {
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
