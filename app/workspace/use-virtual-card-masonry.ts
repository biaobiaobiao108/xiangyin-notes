import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefCallback,
  type RefObject,
} from "react";
import type { NoteSummary } from "../../shared/types";
import {
  assignCardMasonryLanes,
  cardLaneConfig,
  positionCardMasonryLanes,
  type MeasuredCardHeight,
} from "./card-masonry";
import { getOrCreateVirtualRefCallback } from "./virtual-note-list-layout";
import {
  CARD_OVERSCAN_PX,
  captureCardScrollAnchor,
  computeMasonryVisibility,
  initialMasonryViewport,
  masonryViewportChanged,
  observeCardMasonryContainer,
  readMasonryViewportMetrics,
  resolveCardMasonryTabIndex,
  restoreMasonryScrollAndFocus,
  type PendingFocus,
  type ScrollAnchor,
  type ViewportMetrics,
} from "./virtual-card-masonry-dom";

export function useVirtualCardMasonry(
  notes: NoteSummary[],
  scrollRootRef: RefObject<HTMLDivElement | null>,
  isMobileViewport: boolean,
) {
  const [viewport, setViewport] = useState(() => initialMasonryViewport(isMobileViewport));
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null);
  const [focusRevision, setFocusRevision] = useState(0);
  const viewportRef = useRef(viewport);
  const measuredHeightsRef = useRef(new Map<string, MeasuredCardHeight>());
  const cardNodesRef = useRef(new Map<string, HTMLDivElement>());
  const cardRefCallbacksRef = useRef(new Map<string, RefCallback<HTMLDivElement>>());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const pendingMeasurementsRef = useRef(new Map<string, number>());
  const measurementFrameRef = useRef(0);
  const viewportFrameRef = useRef(0);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const pendingFocusRef = useRef<PendingFocus | null>(null);

  const config = useMemo(
    () => cardLaneConfig(viewport.contentWidth, viewport.viewportWidth, isMobileViewport),
    [isMobileViewport, viewport.contentWidth, viewport.viewportWidth],
  );
  const widthKey = Math.round(config.laneWidth);
  const assignments = useMemo(
    () => assignCardMasonryLanes(notes, config, isMobileViewport),
    [config, isMobileViewport, notes],
  );
  const lanes = useMemo(() => {
    void measurementRevision;
    return positionCardMasonryLanes(assignments, measuredHeightsRef.current, widthKey, config.gap);
  }, [assignments, config.gap, measurementRevision, widthKey]);
  const indexById = useMemo(() => new Map(notes.map((note, index) => [note.id, index])), [notes]);
  const virtualizationSupported = typeof ResizeObserver !== "undefined";
  const { placements, visibleIndexes, visibleCards, totalHeight } = useMemo(
    () =>
      computeMasonryVisibility({
        lanes,
        noteCount: notes.length,
        viewport,
        focusedNoteId,
        indexById,
        virtualizationSupported,
      }),
    [focusedNoteId, indexById, lanes, notes.length, viewport, virtualizationSupported],
  );

  const captureAnchor = useCallback(
    () => captureCardScrollAnchor(scrollRootRef.current, cardNodesRef.current),
    [scrollRootRef],
  );

  const applyViewport = useCallback(
    (next: ViewportMetrics) => {
      const current = viewportRef.current;
      const widthChanged =
        Math.abs(current.contentWidth - next.contentWidth) >= 1 ||
        current.viewportWidth !== next.viewportWidth;
      if (widthChanged) scrollAnchorRef.current ??= captureAnchor();
      if (!masonryViewportChanged(current, next)) return;
      viewportRef.current = next;
      setViewport(next);
    },
    [captureAnchor],
  );

  const refreshViewport = useCallback(() => {
    const root = scrollRootRef.current;
    if (root) applyViewport(readMasonryViewportMetrics(root));
  }, [applyViewport, scrollRootRef]);

  const scheduleViewportRefresh = useCallback(() => {
    if (viewportFrameRef.current) return;
    viewportFrameRef.current = requestAnimationFrame(() => {
      viewportFrameRef.current = 0;
      refreshViewport();
    });
  }, [refreshViewport]);

  useEffect(() => {
    const root = scrollRootRef.current;
    if (!root) return;
    return observeCardMasonryContainer({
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
      onMeasured: () => setMeasurementRevision((revision) => revision + 1),
    });
  }, [
    captureAnchor,
    isMobileViewport,
    refreshViewport,
    scheduleViewportRefresh,
    scrollRootRef,
    widthKey,
  ]);

  const getCardRef = useCallback(
    (noteId: string): RefCallback<HTMLDivElement> =>
      getOrCreateVirtualRefCallback(
        noteId,
        cardRefCallbacksRef.current,
        cardNodesRef.current,
        resizeObserverRef,
        true,
      ),
    [],
  );

  const onFocusCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const slot =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-card-masonry-note-id]")
        : null;
    setFocusedNoteId(slot?.dataset.cardMasonryNoteId ?? null);
  }, []);

  const onBlurCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const slot =
      event.relatedTarget instanceof Element
        ? event.relatedTarget.closest<HTMLElement>("[data-card-masonry-note-id]")
        : null;
    setFocusedNoteId(slot?.dataset.cardMasonryNoteId ?? null);
  }, []);

  const focusCardAtIndex = useCallback(
    (index: number, backwards = false) => {
      const placement = placements[index];
      const root = scrollRootRef.current;
      if (!placement || !root) return;
      pendingFocusRef.current = { noteId: placement.note.id, backwards };
      const paddingTop = viewportRef.current.paddingTop;
      const margin = Math.max(
        0,
        Math.min(CARD_OVERSCAN_PX / 2, viewportRef.current.visibleHeight / 2),
      );
      root.scrollTop = Math.max(0, placement.top + paddingTop - margin);
      refreshViewport();
      setFocusRevision((revision) => revision + 1);
    },
    [placements, refreshViewport, scrollRootRef],
  );

  const onKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (
        event.key !== "Tab" ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        !(event.target instanceof Element)
      ) {
        return;
      }
      const nextIndex = resolveCardMasonryTabIndex({
        target: event.target,
        shiftKey: event.shiftKey,
        indexById,
        notes,
        cardNodes: cardNodesRef.current,
      });
      if (nextIndex === null) return;
      event.preventDefault();
      focusCardAtIndex(nextIndex, event.shiftKey);
    },
    [focusCardAtIndex, indexById, notes],
  );

  useLayoutEffect(() => {
    restoreMasonryScrollAndFocus({
      scrollAnchorRef,
      pendingFocusRef,
      root: scrollRootRef.current,
      cardNodes: cardNodesRef.current,
      visibleIndexes,
      indexById,
    });
  }, [focusRevision, indexById, lanes, scrollRootRef, visibleIndexes]);

  useLayoutEffect(() => {
    for (const noteId of measuredHeightsRef.current.keys()) {
      if (!indexById.has(noteId)) measuredHeightsRef.current.delete(noteId);
    }
  }, [indexById]);

  return {
    config,
    widthKey,
    totalHeight,
    visibleCards,
    getCardRef,
    refreshViewport,
    focusCardAtIndex,
    onFocusCapture,
    onBlurCapture,
    onKeyDownCapture,
  };
}
