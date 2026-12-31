import { useCallback, useEffect, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { cancelScrollIntent, hasScrollIntent, startScrollIntent } from "../ui/scroll-intent";
import { computeElementScrollTop } from "./document-navigation";

type EditorScrollEffectsParams = {
  editor: Editor | null;
  editorScrollRef: RefObject<HTMLDivElement | null>;
  documentRef: RefObject<HTMLDivElement | null>;
  noteId: string;
  reloadToken: number;
  autoReadingMode: boolean;
  typewriterMode: boolean;
  beginExternalScroll: () => void;
  alignTypewriterRef: RefObject<(editor: Editor) => void>;
};

export function useEditorScrollEffects({
  editor,
  editorScrollRef,
  documentRef,
  noteId,
  reloadToken,
  autoReadingMode,
  typewriterMode,
  beginExternalScroll,
  alignTypewriterRef,
}: EditorScrollEffectsParams) {
  useEffect(() => {
    const container = editorScrollRef.current;
    return () => {
      if (container) cancelScrollIntent(container);
    };
  }, [editorScrollRef, noteId, reloadToken]);

  useEffect(() => {
    if (!autoReadingMode) return;
    beginExternalScroll();
    cancelScrollIntent(editorScrollRef.current);
  }, [autoReadingMode, beginExternalScroll, editorScrollRef]);

  useEffect(() => {
    if (!editor || !typewriterMode) return;
    const content = documentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const container = editorScrollRef.current;
        if (!container || editor.isDestroyed || hasScrollIntent(container)) return;
        alignTypewriterRef.current(editor);
      });
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [alignTypewriterRef, editor, editorScrollRef, documentRef, typewriterMode]);
}

export function useEditorScrollCallbacks({
  editor,
  editorScrollRef,
  documentRef,
  cancelOutlineSmoothScroll,
  typewriterAnimRef,
  cancelTypewriterAnimation,
}: {
  editor: Editor | null;
  editorScrollRef: RefObject<HTMLDivElement | null>;
  documentRef: RefObject<HTMLDivElement | null>;
  cancelOutlineSmoothScroll: () => void;
  typewriterAnimRef: RefObject<number | null>;
  cancelTypewriterAnimation: () => void;
}) {
  const beginExternalScroll = useCallback(() => {
    cancelOutlineSmoothScroll();
    if (typewriterAnimRef.current !== null) cancelTypewriterAnimation();
  }, [cancelOutlineSmoothScroll, cancelTypewriterAnimation, typewriterAnimRef]);

  const scrollToEditorMatch = useCallback(
    (behavior: ScrollBehavior) => {
      const container = editorScrollRef.current;
      if (!container || !editor || editor.isDestroyed) return;
      beginExternalScroll();
      startScrollIntent({
        container,
        content: documentRef.current,
        behavior,
        resolveTop: () => {
          const element = editor.view.dom.querySelector<HTMLElement>(
            ".editor-search-match--active",
          );
          return element && container.contains(element)
            ? computeElementScrollTop(container, element)
            : null;
        },
      });
    },
    [beginExternalScroll, editor, editorScrollRef, documentRef],
  );

  const scrollToEditorTop = useCallback(
    (behavior: ScrollBehavior) => {
      const container = editorScrollRef.current;
      if (!container) return;
      beginExternalScroll();
      cancelScrollIntent(container);
      container.scrollTo({ top: 0, behavior });
    },
    [beginExternalScroll, editorScrollRef],
  );

  return { beginExternalScroll, scrollToEditorMatch, scrollToEditorTop };
}
