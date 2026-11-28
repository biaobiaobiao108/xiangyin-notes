import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { FloatingScrollbar } from "../floating-scrollbar";
import { computeScrollEdges, type ScrollEdges } from "../workspace/use-scroll-edges";

export type SelectionPoint = { left: number; top: number };
export const RAIL_CARD_WIDTH = 220;
export const COMPACT_CARD_WIDTH = 300;

export function clampPopupPoint(left: number, top: number, width = 300, height = 280) {
  return {
    left: Math.max(12, Math.min(left, window.innerWidth - width - 12)),
    top: Math.max(12, Math.min(top, window.innerHeight - height)),
  };
}

export function useScrollFade(targetRef: RefObject<HTMLElement | null>, dependencyKey: string) {
  const [edges, setEdges] = useState<ScrollEdges>({ before: false, after: false });

  useLayoutEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    let frame = 0;
    let previous: ScrollEdges | null = null;
    const update = () => {
      frame = 0;
      const next = computeScrollEdges(target.scrollTop, target.scrollHeight, target.clientHeight);
      if (previous && previous.before === next.before && previous.after === next.after) return;
      previous = next;
      setEdges((current) =>
        current.before === next.before && current.after === next.after ? current : next,
      );
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    };
    update();
    target.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(target);
    const content = target.firstElementChild;
    if (content) observer.observe(content);
    return () => {
      target.removeEventListener("scroll", schedule);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [dependencyKey, targetRef]);

  return edges;
}

export function AnnotationTextarea({
  fieldId,
  value,
  locked,
  maxHeight = 220,
  onChange,
  onCommit,
  onCancel,
}: {
  fieldId: string;
  value: string;
  locked: boolean;
  maxHeight?: number;
  onChange: (note: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    const scrollElement = field.closest<HTMLElement>(".editor-scroll");
    if (scrollElement && scrollElement.scrollLeft !== 0) {
      scrollElement.scrollLeft = 0;
    }
  }, []);

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, maxHeight)}px`;
  }, [maxHeight, value]);

  const edges = useScrollFade(fieldRef, `${maxHeight}\0${value}`);

  return (
    <>
      <label className="visually-hidden" htmlFor={fieldId}>
        批注内容
      </label>
      <div className="annotation-note-editor-shell">
        <div
          className={`annotation-note-editor-scroll${edges.before ? " has-scroll-before" : ""}${edges.after ? " has-scroll-after" : ""}`}
        >
          <textarea
            ref={fieldRef}
            id={fieldId}
            className="annotation-note-editor-field floating-scrollbar-target"
            value={value}
            rows={1}
            disabled={locked}
            placeholder="写下批注……"
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onCancel();
                return;
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (!locked) onCommit();
              }
            }}
          />
        </div>
        <FloatingScrollbar
          scrollTargetRef={fieldRef}
          controlsId={fieldId}
          ariaLabel="滚动批注内容"
          placement="right"
        />
      </div>
    </>
  );
}
