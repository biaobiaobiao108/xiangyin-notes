import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { AnnotationBubble, CompactAnnotationCard } from "./annotation-card";
import { COMPACT_CARD_WIDTH } from "./annotation-shared";
import type { AnnotationRecord } from "./highlight-annotation";

export { AnnotationComposer, type ComposerState } from "./annotation-composer";
export { RAIL_CARD_WIDTH, type SelectionPoint } from "./annotation-shared";

type CompactState = {
  id: string;
  top: number;
  bottom: number;
  left: number;
};

export function AnnotationLayer({
  editor,
  scrollRef,
  annotations,
  railVisible,
  expandedId,
  hoveredId,
  editId,
  locked,
  mobile,
  onToggle,
  onClear,
  onHover,
  onStartEdit,
  onFinishEdit,
  onSaveNote,
  onCardDraftChange,
  onDelete,
}: {
  editor: Editor;
  scrollRef: RefObject<HTMLDivElement | null>;
  annotations: AnnotationRecord[];
  railVisible: boolean;
  expandedId: string | null;
  hoveredId: string | null;
  editId: string | null;
  locked: boolean;
  mobile: boolean;
  onToggle: (id: string) => void;
  onClear: () => void;
  onHover: (id: string | null) => void;
  onStartEdit: (id: string) => void;
  onFinishEdit: () => void;
  onSaveNote: (id: string, note: string) => void;
  onCardDraftChange: (id: string, note: string) => void;
  onDelete: (id: string) => void;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const bubbleRefs = useRef(new Map<string, HTMLElement>());
  const [compact, setCompact] = useState<CompactState | null>(null);
  const showRail = railVisible;

  const updatePositions = useCallback(() => {
    const layer = layerRef.current;
    if (!layer || editor.isDestroyed) return;
    const layerRect = layer.getBoundingClientRect();
    const visible: Array<{ id: string; anchor: number }> = [];

    for (const annotation of annotations) {
      const mark = editor.view.dom.querySelector<HTMLElement>(
        `.note-annotation[data-annotation-id="${CSS.escape(annotation.id)}"]`,
      );
      if (!mark) continue;
      const rect = mark.getBoundingClientRect();
      const anchor = rect.top - layerRect.top;
      visible.push({ id: annotation.id, anchor });
    }

    if (!showRail) {
      for (const bubble of bubbleRefs.current.values()) {
        bubble.style.display = "none";
      }
      return;
    }

    visible.sort((left, right) => left.anchor - right.anchor);
    let previousBottom = 16;
    const positioned: Array<{ id: string; top: number; height: number; anchor: number }> = [];
    for (const item of visible) {
      const bubble = bubbleRefs.current.get(item.id);
      if (!bubble) continue;
      const height = bubble.offsetHeight || 60;
      const desired = Math.max(16, item.anchor - 6);
      const top = Math.max(desired, previousBottom + 10);
      positioned.push({ id: item.id, top, height, anchor: item.anchor });
      previousBottom = top + height;
    }
    for (const item of positioned) {
      const bubble = bubbleRefs.current.get(item.id);
      if (!bubble) continue;
      bubble.style.display = "block";
      bubble.style.top = `${Math.round(item.top)}px`;
    }
  }, [annotations, editor, showRail]);

  useLayoutEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        updatePositions();
      });
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    if (layerRef.current) observer.observe(layerRef.current);
    observer.observe(editor.view.dom);
    const documentElement = editor.view.dom.closest(".editor-document");
    if (documentElement) observer.observe(documentElement);
    for (const bubble of bubbleRefs.current.values()) observer.observe(bubble);
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [editor, expandedId, showRail, updatePositions]);

  const compactAnnotation = compact
    ? (annotations.find((annotation) => annotation.id === compact.id) ?? null)
    : null;
  useEffect(() => {
    if (showRail || !expandedId) {
      setCompact(null);
      return;
    }
    const scrollElement = scrollRef.current;
    if (!scrollElement) return;
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (editor.isDestroyed) return;
        const mark = editor.view.dom.querySelector<HTMLElement>(
          `.note-annotation[data-annotation-id="${CSS.escape(expandedId)}"]`,
        );
        if (!mark) {
          setCompact(null);
          return;
        }
        const rect = mark.getBoundingClientRect();
        const viewport = scrollElement.getBoundingClientRect();
        const viewportTop = Math.max(viewport.top, 0);
        const viewportBottom = Math.min(viewport.bottom, window.innerHeight);
        if (rect.bottom < viewportTop + 8 || rect.top > viewportBottom - 8) {
          setCompact(null);
          onClear();
          return;
        }
        setCompact({
          id: expandedId,
          top: rect.top,
          bottom: rect.bottom,
          left: Math.max(12, Math.min(rect.left, window.innerWidth - COMPACT_CARD_WIDTH - 12)),
        });
      });
    };
    update();
    scrollElement.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scrollElement.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [annotations, editor, expandedId, onClear, scrollRef, showRail]);

  return (
    <>
      {showRail && (
        <div
          ref={layerRef}
          className="annotation-layer annotation-layer--rail"
          role="complementary"
          aria-label="批注"
        >
          {annotations.map((annotation) => (
            <AnnotationBubble
              key={`bubble-${annotation.id}`}
              annotation={annotation}
              active={expandedId === annotation.id}
              hovered={hoveredId === annotation.id}
              editing={editId === annotation.id}
              locked={locked}
              onStartEdit={() => onStartEdit(annotation.id)}
              onFinishEdit={onFinishEdit}
              onSaveNote={(note) => onSaveNote(annotation.id, note)}
              onDraftChange={(note) => onCardDraftChange(annotation.id, note)}
              onDelete={() => onDelete(annotation.id)}
              onHover={(hovered) => onHover(hovered ? annotation.id : null)}
              register={(element) => {
                if (element) bubbleRefs.current.set(annotation.id, element);
                else bubbleRefs.current.delete(annotation.id);
              }}
              pageScrollRef={scrollRef}
            />
          ))}
        </div>
      )}
      {compactAnnotation && compact && (
        <CompactAnnotationCard
          annotation={compactAnnotation}
          anchor={{ top: compact.top, bottom: compact.bottom, left: compact.left }}
          mobile={mobile}
          locked={locked}
          editing={editId === compactAnnotation.id}
          onStartEdit={() => onStartEdit(compactAnnotation.id)}
          onFinishEdit={onFinishEdit}
          onSaveNote={(note) => onSaveNote(compactAnnotation.id, note)}
          onDraftChange={(note) => onCardDraftChange(compactAnnotation.id, note)}
          onDelete={() => {
            setCompact(null);
            onDelete(compactAnnotation.id);
          }}
          onClose={() => {
            setCompact(null);
            if (expandedId === compactAnnotation.id) onToggle(compactAnnotation.id);
          }}
          pageScrollRef={scrollRef}
        />
      )}
    </>
  );
}
