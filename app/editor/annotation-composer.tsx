import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { X } from "lucide-react";
import { AnnotationTextarea, clampPopupPoint, type SelectionPoint } from "./annotation-shared";

export type ComposerState = {
  id: string;
  note: string;
  quote: string;
  from: number;
  to: number;
  doc: ProseMirrorNode;
  noteId: string;
  point: SelectionPoint;
};

export function AnnotationComposer({
  state,
  mobile,
  locked,
  onDraftChange,
  onSave,
  onClose,
}: {
  state: ComposerState;
  mobile: boolean;
  locked: boolean;
  onDraftChange: (note: string) => void;
  onSave: (note: string) => void;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState(state.note);
  const noteRef = useRef(note);
  noteRef.current = note;
  const [position, setPosition] = useState(() =>
    clampPopupPoint(state.point.left, state.point.top, 276, 180),
  );
  const trimmed = note.trim();
  const closedRef = useRef(false);

  const updateNote = (value: string) => {
    setNote(value);
    onDraftChange(value);
  };
  const close = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    onClose();
  };
  const commit = (value: string) => {
    if (closedRef.current) return;
    closedRef.current = true;
    onSave(value);
  };
  const closeFromEffect = useEffectEvent(close);
  const commitFromEffect = useEffectEvent(commit);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || mobile) return;
    setPosition(
      clampPopupPoint(
        state.point.left,
        state.point.top +
          (state.point.top + root.offsetHeight > window.innerHeight - 12
            ? -root.offsetHeight - 16
            : 0),
        276,
        root.offsetHeight,
      ),
    );
  }, [mobile, note, state.point.left, state.point.top]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        const current = noteRef.current.trim();
        if (current && !locked) {
          commitFromEffect(current);
        } else {
          closeFromEffect();
        }
      }
    };
    const focusin = (event: FocusEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      const current = noteRef.current.trim();
      if (current && !locked) commitFromEffect(current);
      else closeFromEffect();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeFromEffect();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focusin, true);
    window.addEventListener("keydown", keydown, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focusin, true);
      window.removeEventListener("keydown", keydown, true);
    };
  }, [locked]);

  return createPortal(
    <>
      {mobile && <div className="annotation-sheet-backdrop" aria-hidden="true" />}
      <article
        ref={rootRef}
        className={`annotation-card annotation-card--compact is-editing is-composer${mobile ? " annotation-composer--sheet" : ""}`}
        style={mobile ? undefined : position}
        role="dialog"
        aria-modal="true"
        aria-label="添加批注"
      >
        <button className="annotation-close-button" type="button" aria-label="取消" onClick={close}>
          <X size={13} />
        </button>
        {state.quote && (
          <div className="annotation-card-quote">
            <span>{state.quote}</span>
          </div>
        )}
        <div className="annotation-card-body annotation-card-body--editing">
          <AnnotationTextarea
            fieldId={`annotation-note-${state.id}`}
            value={note}
            locked={locked}
            maxHeight={160}
            onChange={updateNote}
            onCommit={() => {
              if (trimmed) commit(trimmed);
            }}
            onCancel={close}
          />
        </div>
      </article>
    </>,
    document.body,
  );
}
