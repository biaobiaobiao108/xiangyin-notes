import { useCallback, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { MemoComposer, type MemoComposerHandle } from "./memo-composer";
import { memoSaveFailure } from "./memo-card";
import { useMemoWorkspace } from "./memo-workspace";
import { trapDialogTab } from "../ui/dialog-focus";

const CLOSE_FALLBACK_MS = 320;

function visibleFocusTarget(element: HTMLElement | null | undefined) {
  return element?.isConnected && element.getClientRects().length > 0 ? element : null;
}

export function QuickMemoHeader({ titleId, onClose }: { titleId: string; onClose: () => void }) {
  return (
    <div className="dialog-heading quick-memo-heading">
      <h2 id={titleId}>新建随记</h2>
      <button
        className="icon-button quick-memo-close"
        type="button"
        aria-label="关闭新建随记"
        onPointerDown={(event) => event.preventDefault()}
        onClick={onClose}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export default function QuickMemoDialog({
  trigger,
  onClose,
  onSaved,
}: {
  trigger: HTMLButtonElement | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const memo = useMemoWorkspace();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const composerRef = useRef<MemoComposerHandle>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingRef = useRef(false);
  const closedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(memo.creating);
  const [closing, setClosing] = useState(false);
  onCloseRef.current = onClose;

  const finishClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    onCloseRef.current();
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finishClose();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    closeTimerRef.current = setTimeout(finishClose, CLOSE_FALLBACK_MS);
  }, [finishClose]);

  useEffect(() => {
    if (!memo.creating) setWaiting(false);
  }, [memo.creating]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      if (dialog.open) dialog.close();
      const focusTarget =
        visibleFocusTarget(trigger) ??
        visibleFocusTarget(document.querySelector<HTMLElement>(".sidebar-create-memo")) ??
        visibleFocusTarget(
          document.querySelector<HTMLElement>(".memo-feed .memo-composer [role='textbox']"),
        );
      if (focusTarget) requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
    };
  }, [trigger]);

  return (
    <dialog
      ref={dialogRef}
      className={closing ? "quick-memo-dialog is-closing" : "quick-memo-dialog"}
      aria-labelledby={titleId}
      onKeyDown={(event) => trapDialogTab(event)}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onAnimationEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.animationName === "quick-memo-dialog-out" &&
          closingRef.current
        )
          finishClose();
      }}
      onPointerDown={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (
          target === event.currentTarget ||
          target.closest(".memo-composer, button, input, textarea, select, a, [tabindex]")
        )
          return;
        event.preventDefault();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        if (!composerRef.current?.getMarkdown().trim()) requestClose();
        else void composerRef.current.submit();
      }}
    >
      <QuickMemoHeader titleId={titleId} onClose={requestClose} />
      {!waiting && (
        <MemoComposer
          ref={composerRef}
          initialMarkdown={memo.draft}
          placeholder="记下此刻……"
          ariaLabel="新建随记"
          autoFocus
          fixedHeight
          onDraftChange={memo.setDraft}
          onCancel={requestClose}
          onSubmit={async (markdown) => {
            await memo.createMemo(markdown);
            onSaved();
            requestClose();
          }}
          onSaveError={(reason) => setError(memoSaveFailure(reason).message)}
        />
      )}
      {(error || memo.draftStorageError) && (
        <p className="quick-memo-error" role="alert">
          {error || memo.draftStorageError}
        </p>
      )}
    </dialog>
  );
}
