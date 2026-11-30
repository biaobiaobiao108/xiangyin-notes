import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import { FloatingScrollbar } from "../floating-scrollbar";
import { AnnotationTextarea, COMPACT_CARD_WIDTH, useScrollFade } from "./annotation-shared";
import type { AnnotationRecord } from "./highlight-annotation";

export function AnnotationCard({
  annotation,
  active = false,
  hovered = false,
  editing,
  locked,
  onStartEdit,
  onFinishEdit,
  onSaveNote,
  onDraftChange,
  onDelete,
  onOutside,
  onHover,
  variant,
  register,
  pageScrollRef,
}: {
  annotation: AnnotationRecord;
  active?: boolean;
  hovered?: boolean;
  editing: boolean;
  locked: boolean;
  onStartEdit: () => void;
  onFinishEdit: () => void;
  onSaveNote: (note: string) => void;
  onDraftChange?: (note: string) => void;
  onDelete: () => void;
  onOutside?: () => void;
  onHover?: (hovered: boolean) => void;
  variant: "rail" | "compact";
  register?: (element: HTMLElement | null) => void;
  pageScrollRef?: RefObject<HTMLElement | null>;
}) {
  const rootRef = useRef<HTMLElement>(null);
  const textRef = useRef<HTMLButtonElement>(null);
  const readScrollRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(annotation.note);
  const draftRef = useRef(draft);
  const commitRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  const outsideRef = useRef(onOutside);
  const closedRef = useRef(false);
  const readScrollId = `annotation-read-${annotation.id}`;
  const readEdges = useScrollFade(readScrollRef, `${annotation.note}\0${editing}`);
  draftRef.current = draft;
  outsideRef.current = onOutside;

  useEffect(() => {
    if (editing) {
      closedRef.current = false;
      setDraft(annotation.note);
    }
  }, [annotation.note, editing]);

  const updateDraft = (value: string) => {
    setDraft(value);
    onDraftChange?.(value);
  };

  const commit = (restoreFocus: boolean) => {
    if (closedRef.current) return;
    closedRef.current = true;
    const next = draftRef.current.trim();
    if (next && next !== annotation.note.trim()) onSaveNote(next);
    onFinishEdit();
    if (restoreFocus) {
      requestAnimationFrame(() => textRef.current?.focus({ preventScroll: true }));
    }
  };

  const cancel = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    setDraft(annotation.note);
    onFinishEdit();
  };
  commitRef.current = () => commit(false);
  cancelRef.current = cancel;

  useEffect(() => {
    if (!editing && !onOutside) return;
    const outside = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      if (editing) commitRef.current();
      outsideRef.current?.();
    };
    const focusin = (event: FocusEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      if (editing) commitRef.current();
      outsideRef.current?.();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (editing) cancelRef.current();
      outsideRef.current?.();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focusin, true);
    window.addEventListener("keydown", keydown, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focusin, true);
      window.removeEventListener("keydown", keydown, true);
    };
  }, [editing, onOutside]);

  useEffect(() => {
    // Rail cards live inside the editor scroll region, so the browser already
    // scrolls them natively. Only the portaled compact card needs forwarding.
    if (variant !== "compact") return;
    const root = rootRef.current;
    if (!root) return;
    const forwardWheel = (event: WheelEvent) => {
      const page = pageScrollRef?.current;
      if (!page) return;
      const scrollBody = root.querySelector<HTMLElement>(
        ".annotation-card-scroll, .annotation-note-editor-field",
      );
      if (
        scrollBody?.contains(event.target as Node) &&
        scrollBody.scrollHeight > scrollBody.clientHeight + 1
      ) {
        const atTop = scrollBody.scrollTop <= 0;
        const atBottom =
          scrollBody.scrollTop + scrollBody.clientHeight >= scrollBody.scrollHeight - 1;
        if ((event.deltaY < 0 && !atTop) || (event.deltaY > 0 && !atBottom)) return;
      }
      const delta =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * page.clientHeight
            : event.deltaY;
      if (delta === 0) return;
      page.scrollBy({ top: delta, behavior: "auto" });
    };
    root.addEventListener("wheel", forwardWheel, { passive: true });
    return () => root.removeEventListener("wheel", forwardWheel);
  }, [pageScrollRef, variant]);

  return (
    <article
      ref={(element) => {
        rootRef.current = element;
        register?.(element);
      }}
      className={`annotation-card annotation-card--${variant}${active ? " is-active" : ""}${hovered ? " is-hovered" : ""}${editing ? " is-editing" : ""}`}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      role={variant === "compact" ? "dialog" : undefined}
      aria-label={variant === "compact" ? "批注" : undefined}
    >
      {!locked && (
        <button
          className="annotation-delete-button"
          type="button"
          aria-label="删除批注"
          onClick={onDelete}
        >
          <Trash2 size={13} />
        </button>
      )}
      {annotation.quote && (
        <div className="annotation-card-quote">
          <span>{annotation.quote}</span>
        </div>
      )}
      <div className="annotation-card-body-swap" key={editing ? "editing" : "reading"}>
        {editing ? (
          <div className="annotation-card-body annotation-card-body--editing">
            <AnnotationTextarea
              fieldId={`annotation-inline-${annotation.id}`}
              value={draft}
              locked={locked}
              maxHeight={variant === "rail" ? 220 : 280}
              onChange={updateDraft}
              onCommit={() => commit(true)}
              onCancel={cancel}
            />
          </div>
        ) : (
          <div className="annotation-card-body annotation-card-body--read">
            <div className="annotation-card-scroll-shell">
              <div className="annotation-card-read-shell">
                <div
                  ref={readScrollRef}
                  id={readScrollId}
                  className={`annotation-card-scroll floating-scrollbar-target${readEdges.before ? " has-scroll-before" : ""}${readEdges.after ? " has-scroll-after" : ""}`}
                >
                  <button
                    ref={textRef}
                    className="annotation-card-read-button"
                    type="button"
                    disabled={locked}
                    onClick={onStartEdit}
                  >
                    <span className="annotation-card-text">{annotation.note}</span>
                  </button>
                </div>
              </div>
              <FloatingScrollbar
                scrollTargetRef={readScrollRef}
                controlsId={readScrollId}
                ariaLabel="滚动批注内容"
                placement="right"
              />
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

export function AnnotationBubble({
  annotation,
  active,
  hovered,
  editing,
  locked,
  onStartEdit,
  onFinishEdit,
  onSaveNote,
  onDraftChange,
  onDelete,
  onHover,
  register,
  pageScrollRef,
}: {
  annotation: AnnotationRecord;
  active: boolean;
  hovered: boolean;
  editing: boolean;
  locked: boolean;
  onStartEdit: () => void;
  onFinishEdit: () => void;
  onSaveNote: (note: string) => void;
  onDraftChange?: (note: string) => void;
  onDelete: () => void;
  onHover: (hovered: boolean) => void;
  register: (element: HTMLElement | null) => void;
  pageScrollRef: RefObject<HTMLElement | null>;
}) {
  return (
    <AnnotationCard
      annotation={annotation}
      active={active}
      hovered={hovered}
      editing={editing}
      locked={locked}
      onStartEdit={onStartEdit}
      onFinishEdit={onFinishEdit}
      onSaveNote={onSaveNote}
      onDraftChange={onDraftChange}
      onDelete={onDelete}
      onHover={onHover}
      variant="rail"
      register={register}
      pageScrollRef={pageScrollRef}
    />
  );
}

export function CompactAnnotationCard({
  annotation,
  anchor,
  mobile,
  locked,
  editing,
  onStartEdit,
  onFinishEdit,
  onSaveNote,
  onDraftChange,
  onDelete,
  onClose,
  pageScrollRef,
}: {
  annotation: AnnotationRecord;
  anchor: { top: number; bottom: number; left: number };
  mobile: boolean;
  locked: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onFinishEdit: () => void;
  onSaveNote: (note: string) => void;
  onDraftChange?: (note: string) => void;
  onDelete: () => void;
  onClose: () => void;
  pageScrollRef: RefObject<HTMLElement | null>;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(() => ({
    top: anchor.bottom + 6,
    left: Math.max(12, Math.min(anchor.left, window.innerWidth - COMPACT_CARD_WIDTH - 12)),
  }));

  useLayoutEffect(() => {
    if (mobile) return;
    const element = anchorRef.current;
    if (!element) return;
    const place = () => {
      const height = element.offsetHeight;
      const margin = 12;
      const gap = 6;
      const below = anchor.bottom + gap;
      const above = anchor.top - height - gap;
      const spaceBelow = window.innerHeight - margin - below;
      const spaceAbove = anchor.top - gap - margin;
      const top = Math.max(
        margin,
        Math.min(
          spaceBelow >= height || spaceBelow >= spaceAbove ? below : above,
          window.innerHeight - height - margin,
        ),
      );
      const left = Math.max(
        margin,
        Math.min(anchor.left, window.innerWidth - COMPACT_CARD_WIDTH - margin),
      );
      setPosition((current) =>
        current.top === top && current.left === left ? current : { top, left },
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor.bottom, anchor.left, anchor.top, mobile]);

  return createPortal(
    <>
      <div
        ref={anchorRef}
        className={`annotation-compact-anchor${mobile ? " annotation-compact-anchor--sheet" : ""}`}
        style={mobile ? undefined : { top: `${position.top}px`, left: `${position.left}px` }}
      >
        <AnnotationCard
          annotation={annotation}
          active
          editing={editing}
          locked={locked}
          onStartEdit={onStartEdit}
          onFinishEdit={onFinishEdit}
          onSaveNote={onSaveNote}
          onDraftChange={onDraftChange}
          onDelete={onDelete}
          onOutside={onClose}
          variant="compact"
          pageScrollRef={pageScrollRef}
        />
      </div>
      {mobile && <div className="annotation-sheet-backdrop" aria-hidden="true" />}
    </>,
    document.body,
  );
}
