import {
  visibleCardIndexes,
  type CardMasonryLane,
  type CardMasonryPlacement,
  type MeasuredCardHeight,
} from "./card-masonry";
import { readResizedElementHeight } from "./virtual-note-list-layout";

export const CARD_OVERSCAN_PX = 900;
const TAB_STOP_SELECTOR =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

export type ViewportMetrics = {
  scrollTop: number;
  paddingTop: number;
  visibleHeight: number;
  contentWidth: number;
  viewportWidth: number;
};

export type ScrollAnchor = { noteId: string; top: number };
export type PendingFocus = { noteId: string; backwards: boolean };

export function initialMasonryViewport(isMobileViewport: boolean): ViewportMetrics {
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  return {
    scrollTop: 0,
    paddingTop: isMobileViewport ? 76 : 28,
    visibleHeight: typeof window === "undefined" ? 800 : window.innerHeight,
    contentWidth: Math.max(1, viewportWidth - (isMobileViewport ? 28 : 64)),
    viewportWidth,
  };
}

export function readMasonryViewportMetrics(element: HTMLDivElement): ViewportMetrics {
  const styles = getComputedStyle(element);
  const paddingTop = Number.parseFloat(styles.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(styles.paddingBottom) || 0;
  const paddingLeft = Number.parseFloat(styles.paddingLeft) || 0;
  const paddingRight = Number.parseFloat(styles.paddingRight) || 0;
  const viewportWidth = typeof window === "undefined" ? element.clientWidth : window.innerWidth;
  return {
    scrollTop: element.scrollTop,
    paddingTop,
    visibleHeight: Math.max(0, element.clientHeight - paddingTop - paddingBottom),
    contentWidth: Math.max(1, element.clientWidth - paddingLeft - paddingRight),
    viewportWidth,
  };
}

export function masonryViewportChanged(current: ViewportMetrics, next: ViewportMetrics) {
  return (
    Math.abs(current.scrollTop - next.scrollTop) >= 1 ||
    Math.abs(current.paddingTop - next.paddingTop) >= 1 ||
    Math.abs(current.visibleHeight - next.visibleHeight) >= 1 ||
    Math.abs(current.contentWidth - next.contentWidth) >= 1 ||
    current.viewportWidth !== next.viewportWidth
  );
}

export function captureCardScrollAnchor(
  root: HTMLDivElement | null,
  cardNodes: ReadonlyMap<string, HTMLDivElement>,
): ScrollAnchor | null {
  if (!root) return null;
  const rootRect = root.getBoundingClientRect();
  let anchor: ScrollAnchor | null = null;
  let anchorTop = Number.POSITIVE_INFINITY;
  for (const [noteId, element] of cardNodes) {
    const rect = element.getBoundingClientRect();
    if (rect.bottom <= rootRect.top || rect.top >= rootRect.bottom) continue;
    if (rect.top < anchorTop) {
      anchor = { noteId, top: rect.top };
      anchorTop = rect.top;
    }
  }
  return anchor;
}

export function collectCardTabStops(slot: HTMLElement | undefined) {
  const article = slot?.querySelector<HTMLElement>(".note-card");
  if (!article) return [];
  return [
    ...(article.tabIndex >= 0 ? [article] : []),
    ...Array.from(article.querySelectorAll<HTMLElement>(TAB_STOP_SELECTOR)).filter(
      (element) => element.tabIndex >= 0 && !element.closest("[inert]"),
    ),
  ];
}

export function readCardEntryHeight(entry: ResizeObserverEntry) {
  return readResizedElementHeight(entry, entry.target as HTMLElement);
}

export function observeCardMasonryContainer(options: {
  root: HTMLDivElement;
  widthKey: number;
  cardNodesRef: { current: Map<string, HTMLDivElement> };
  measuredHeightsRef: { current: Map<string, MeasuredCardHeight> };
  pendingMeasurementsRef: { current: Map<string, number> };
  resizeObserverRef: { current: ResizeObserver | null };
  measurementFrameRef: { current: number };
  viewportFrameRef: { current: number };
  scrollAnchorRef: { current: ScrollAnchor | null };
  captureAnchor: () => ScrollAnchor | null;
  refreshViewport: () => void;
  scheduleViewportRefresh: () => void;
  onMeasured: () => void;
}) {
  const {
    root,
    widthKey,
    cardNodesRef,
    measuredHeightsRef,
    pendingMeasurementsRef,
    resizeObserverRef,
    measurementFrameRef,
    viewportFrameRef,
    scrollAnchorRef,
    captureAnchor,
    refreshViewport,
    scheduleViewportRefresh,
    onMeasured,
  } = options;
  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.target === root) {
              scheduleViewportRefresh();
              continue;
            }
            const noteId = (entry.target as HTMLElement).dataset.cardMasonryNoteId;
            const height = noteId ? readCardEntryHeight(entry) : 0;
            if (!noteId || !height || !Number.isFinite(height)) continue;
            const previous = measuredHeightsRef.current.get(noteId);
            if (previous?.widthKey === widthKey && Math.abs(previous.height - height) < 0.75) {
              continue;
            }
            pendingMeasurementsRef.current.set(noteId, height);
          }
          if (!pendingMeasurementsRef.current.size || measurementFrameRef.current) return;
          measurementFrameRef.current = requestAnimationFrame(() => {
            measurementFrameRef.current = 0;
            if (!pendingMeasurementsRef.current.size) return;
            scrollAnchorRef.current ??= captureAnchor();
            for (const [noteId, height] of pendingMeasurementsRef.current) {
              measuredHeightsRef.current.set(noteId, { widthKey, height });
            }
            pendingMeasurementsRef.current.clear();
            onMeasured();
          });
        });
  resizeObserverRef.current = resizeObserver;
  resizeObserver?.observe(root);
  for (const node of cardNodesRef.current.values()) resizeObserver?.observe(node);
  root.addEventListener("scroll", scheduleViewportRefresh, { passive: true });
  window.addEventListener("resize", scheduleViewportRefresh, { passive: true });
  refreshViewport();
  return () => {
    root.removeEventListener("scroll", scheduleViewportRefresh);
    window.removeEventListener("resize", scheduleViewportRefresh);
    resizeObserver?.disconnect();
    if (resizeObserverRef.current === resizeObserver) resizeObserverRef.current = null;
    if (measurementFrameRef.current) cancelAnimationFrame(measurementFrameRef.current);
    if (viewportFrameRef.current) cancelAnimationFrame(viewportFrameRef.current);
    measurementFrameRef.current = 0;
    viewportFrameRef.current = 0;
  };
}

export function resolveCardMasonryTabIndex(options: {
  target: Element;
  shiftKey: boolean;
  indexById: ReadonlyMap<string, number>;
  notes: readonly { id: string }[];
  cardNodes: ReadonlyMap<string, HTMLDivElement>;
}) {
  const { target, shiftKey, indexById, notes, cardNodes } = options;
  const slot = target.closest<HTMLElement>("[data-card-masonry-note-id]");
  const noteId = slot?.dataset.cardMasonryNoteId;
  const currentIndex = noteId ? indexById.get(noteId) : undefined;
  if (!slot || currentIndex === undefined) return null;
  const tabStops = collectCardTabStops(slot);
  const targetIndex = tabStops.indexOf(target as HTMLElement);
  const crossesCardBoundary =
    tabStops.length > 0 && (shiftKey ? targetIndex === 0 : targetIndex === tabStops.length - 1);
  if (!crossesCardBoundary) return null;
  const nextIndex = currentIndex + (shiftKey ? -1 : 1);
  if (nextIndex < 0 || nextIndex >= notes.length || cardNodes.has(notes[nextIndex]!.id)) {
    return null;
  }
  return nextIndex;
}

export function restoreMasonryScrollAndFocus(options: {
  scrollAnchorRef: { current: ScrollAnchor | null };
  pendingFocusRef: { current: PendingFocus | null };
  root: HTMLDivElement | null;
  cardNodes: ReadonlyMap<string, HTMLDivElement>;
  visibleIndexes: ReadonlySet<number>;
  indexById: ReadonlyMap<string, number>;
}) {
  const { scrollAnchorRef, pendingFocusRef, root, cardNodes, visibleIndexes, indexById } = options;
  const anchor = scrollAnchorRef.current;
  if (anchor) {
    const element = cardNodes.get(anchor.noteId);
    if (root && element) {
      const delta = element.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) > 0.5 && (root.scrollTop > 1 || delta < 0)) root.scrollTop += delta;
    }
    scrollAnchorRef.current = null;
  }
  const pendingFocus = pendingFocusRef.current;
  if (!pendingFocus || !visibleIndexes.has(indexById.get(pendingFocus.noteId) ?? -1)) return;
  const tabStops = collectCardTabStops(cardNodes.get(pendingFocus.noteId));
  const target = pendingFocus.backwards ? tabStops.at(-1) : tabStops[0];
  target?.focus({ preventScroll: true });
  pendingFocusRef.current = null;
}

export function computeMasonryVisibility(options: {
  lanes: CardMasonryLane[];
  noteCount: number;
  viewport: ViewportMetrics;
  focusedNoteId: string | null;
  indexById: ReadonlyMap<string, number>;
  virtualizationSupported: boolean;
}) {
  const { lanes, noteCount, viewport, focusedNoteId, indexById, virtualizationSupported } = options;
  const placements = new Array<CardMasonryPlacement>(noteCount);
  for (const lane of lanes) for (const card of lane.cards) placements[card.index] = card;
  const visibleIndexes = virtualizationSupported
    ? visibleCardIndexes(
        lanes,
        Math.max(0, viewport.scrollTop - viewport.paddingTop - CARD_OVERSCAN_PX),
        viewport.scrollTop - viewport.paddingTop + viewport.visibleHeight + CARD_OVERSCAN_PX,
      )
    : new Set(Array.from({ length: noteCount }, (_, index) => index));
  const focusedIndex = focusedNoteId ? indexById.get(focusedNoteId) : undefined;
  if (focusedIndex !== undefined) visibleIndexes.add(focusedIndex);
  const visibleCards = [...visibleIndexes]
    .sort((left, right) => left - right)
    .map((index) => placements[index])
    .filter((placement): placement is CardMasonryPlacement => Boolean(placement));
  return {
    placements,
    visibleIndexes,
    visibleCards,
    totalHeight: Math.max(0, ...lanes.map((lane) => lane.height)),
  };
}
