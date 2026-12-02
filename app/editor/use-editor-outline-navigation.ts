import { useCallback, useEffect } from "react";
import type { Editor } from "@tiptap/core";
import { shouldUpdateActiveOutlineFromViewport, type OutlineItem } from "../editor-metrics";
import { cancelScrollIntent } from "../ui/scroll-intent";
import {
  getOutlineHeadingElements,
  getOutlineHeadingScrollTop,
  OUTLINE_HEADING_SELECTOR,
  reconcileOutlineScrollAnchor,
  type OutlineScrollAnchor,
} from "./outline-headings";

type Ref<T> = { current: T };

export function useEditorOutlineNavigation({
  editor,
  editorScrollRef,
  documentRef,
  outlineFallbackSyncRef,
  outlineItemsRef,
  outlineHeadingElementsRef,
  outlineSelectionSynchronizedRef,
  outlineScrollAnchorRef,
  outlineScrollAnimRef,
  outlineItems,
  outlineStructureKey,
  cancelOutlineSmoothScroll,
  onOutlineActiveChange,
}: {
  editor: Editor | null;
  editorScrollRef: Ref<HTMLDivElement | null>;
  documentRef: Ref<HTMLDivElement | null>;
  outlineFallbackSyncRef: Ref<(() => void) | null>;
  outlineItemsRef: Ref<OutlineItem[]>;
  outlineHeadingElementsRef: Ref<Map<string, HTMLElement>>;
  outlineSelectionSynchronizedRef: Ref<boolean>;
  outlineScrollAnchorRef: Ref<OutlineScrollAnchor | null>;
  outlineScrollAnimRef: Ref<number | null>;
  outlineItems: OutlineItem[];
  outlineStructureKey: string;
  cancelOutlineSmoothScroll: () => void;
  onOutlineActiveChange: (id: string | null) => void;
}) {
  useEffect(() => {
    const root = editorScrollRef.current;
    outlineFallbackSyncRef.current = null;
    if (!root || outlineItemsRef.current.length === 0) {
      onOutlineActiveChange(null);
      return;
    }

    let activeFrame: number | null = null;
    const getCurrentHeadings = () => {
      // 元素映射有效时直接复用；缺失或被替换后才扫描正文补齐。
      let domHeadings: HTMLElement[] | undefined;
      const headings = new Map<string, HTMLElement>();
      for (const [index, item] of outlineItemsRef.current.entries()) {
        const mappedElement = outlineHeadingElementsRef.current.get(item.id);
        const element =
          mappedElement && root.contains(mappedElement)
            ? mappedElement
            : (domHeadings ??= getOutlineHeadingElements(root))[index];
        if (element) {
          headings.set(item.id, element);
          if (mappedElement !== element) outlineHeadingElementsRef.current.set(item.id, element);
        }
      }
      return headings;
    };
    const updateActiveHeading = () => {
      if (outlineScrollAnimRef.current !== null) return;
      const anchor = outlineScrollAnchorRef.current;
      if (anchor && reconcileOutlineScrollAnchor(root, anchor)) return;
      outlineScrollAnchorRef.current = null;
      const editorFocused = Boolean(editor && !editor.isDestroyed && editor.view.hasFocus());
      if (
        !shouldUpdateActiveOutlineFromViewport(
          editorFocused,
          outlineSelectionSynchronizedRef.current,
        )
      )
        return;
      const currentHeadings = getCurrentHeadings();
      const rootTop = root.getBoundingClientRect().top;
      const activationLine = rootTop + 32;
      let currentId: string | null = null;
      const maxScrollTop = Math.max(0, root.scrollHeight - root.clientHeight);
      const items = outlineItemsRef.current;
      for (const item of items) {
        const element = currentHeadings.get(item.id);
        if (element && element.getBoundingClientRect().top <= activationLine) currentId = item.id;
        else if (currentId) break;
      }
      if (!currentId && root.scrollTop >= maxScrollTop - 1) {
        currentId = items[items.length - 1]?.id ?? null;
      }
      const nextId = currentId ?? items[0]?.id ?? null;
      onOutlineActiveChange(nextId);
    };
    const scheduleActiveHeading = () => {
      if (activeFrame !== null) return;
      activeFrame = requestAnimationFrame(() => {
        activeFrame = null;
        updateActiveHeading();
      });
    };
    outlineFallbackSyncRef.current = scheduleActiveHeading;

    const handleUserScroll = (event?: Event) => {
      cancelOutlineSmoothScroll();
      cancelScrollIntent(root);
      if (
        event?.type === "pointerdown" &&
        event.target instanceof Element &&
        event.target.closest(OUTLINE_HEADING_SELECTOR)
      )
        return;
      outlineSelectionSynchronizedRef.current = false;
      scheduleActiveHeading();
    };

    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(scheduleActiveHeading, {
            root,
            rootMargin: "-12% 0px -68% 0px",
            threshold: [0, 1],
          });
    for (const element of getCurrentHeadings().values()) {
      observer?.observe(element);
    }
    const documentObserver = new ResizeObserver(() => {
      if (outlineScrollAnchorRef.current) scheduleActiveHeading();
    });
    documentObserver.observe(root);
    if (documentRef.current) documentObserver.observe(documentRef.current);
    root.addEventListener("scroll", scheduleActiveHeading, { passive: true });
    root.addEventListener("wheel", handleUserScroll, { passive: true });
    root.addEventListener("touchstart", handleUserScroll, { passive: true });
    root.addEventListener("pointerdown", handleUserScroll, { passive: true });
    scheduleActiveHeading();
    return () => {
      observer?.disconnect();
      documentObserver.disconnect();
      root.removeEventListener("scroll", scheduleActiveHeading);
      root.removeEventListener("wheel", handleUserScroll);
      root.removeEventListener("touchstart", handleUserScroll);
      root.removeEventListener("pointerdown", handleUserScroll);
      if (activeFrame !== null) cancelAnimationFrame(activeFrame);
      if (outlineFallbackSyncRef.current === scheduleActiveHeading)
        outlineFallbackSyncRef.current = null;
      cancelOutlineSmoothScroll();
    };
  }, [
    cancelOutlineSmoothScroll,
    documentRef,
    editor,
    editorScrollRef,
    onOutlineActiveChange,
    outlineFallbackSyncRef,
    outlineHeadingElementsRef,
    outlineItemsRef,
    outlineSelectionSynchronizedRef,
    outlineStructureKey,
    outlineScrollAnchorRef,
    outlineScrollAnimRef,
  ]);

  const scrollToOutlineItem = useCallback(
    (id: string) => {
      const scrollRoot = editorScrollRef.current;
      if (!scrollRoot) return;

      const mappedElement = outlineHeadingElementsRef.current.get(id);
      const element =
        mappedElement && scrollRoot.contains(mappedElement)
          ? mappedElement
          : getOutlineHeadingElements(scrollRoot)[outlineItems.findIndex((item) => item.id === id)];
      if (!element) return;

      cancelOutlineSmoothScroll();
      cancelScrollIntent(scrollRoot);

      onOutlineActiveChange(id);

      const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const startTop = scrollRoot.scrollTop;
      const targetTop = getOutlineHeadingScrollTop(scrollRoot, element);
      const distance = targetTop - startTop;

      const finishScroll = (top: number) => {
        scrollRoot.scrollTop = top;
        outlineScrollAnimRef.current = null;
        outlineScrollAnchorRef.current = {
          heading: element,
          targetTop: top,
          scrollTop: scrollRoot.scrollTop,
        };
      };

      if (prefersReducedMotion || Math.abs(distance) < 2) {
        finishScroll(targetTop);
        return;
      }

      const duration = Math.min(240, Math.max(160, Math.round(Math.abs(distance) * 0.08 + 140)));
      const startTime = performance.now();
      const easeOutQuart = (t: number) => 1 - Math.pow(1 - t, 4);

      const step = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / duration);
        const top = getOutlineHeadingScrollTop(scrollRoot, element);

        if (progress < 1) {
          scrollRoot.scrollTop = Math.round(startTop + (top - startTop) * easeOutQuart(progress));
          outlineScrollAnimRef.current = requestAnimationFrame(step);
        } else {
          finishScroll(top);
        }
      };

      outlineScrollAnimRef.current = requestAnimationFrame(step);
    },
    [
      cancelOutlineSmoothScroll,
      editorScrollRef,
      onOutlineActiveChange,
      outlineHeadingElementsRef,
      outlineItems,
      outlineScrollAnimRef,
      outlineScrollAnchorRef,
    ],
  );

  return scrollToOutlineItem;
}
