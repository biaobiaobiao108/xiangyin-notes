import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { MemoComposer, type MemoComposerHandle } from "./memo-composer";
import { memoSaveFailure } from "./memo-card";
import { useMemoWorkspace } from "./memo-workspace";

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
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const memo = useMemoWorkspace();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const composerRef = useRef<MemoComposerHandle>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(memo.creating);

  useEffect(() => {
    if (!memo.creating) setWaiting(false);
  }, [memo.creating]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && !dialog.contains(activeElement))
      triggerRef.current = activeElement;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      const trigger =
        visibleFocusTarget(triggerRef.current) ??
        visibleFocusTarget(document.querySelector<HTMLElement>(".sidebar-create-memo")) ??
        visibleFocusTarget(
          document.querySelector<HTMLElement>(".memo-feed .memo-composer [role='textbox']"),
        );
      if (trigger) requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="quick-memo-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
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
        if (!composerRef.current?.getMarkdown().trim()) onClose();
        else void composerRef.current.submit();
      }}
    >
      <QuickMemoHeader titleId={titleId} onClose={onClose} />
      {!waiting && (
        <MemoComposer
          ref={composerRef}
          initialMarkdown={memo.draft}
          placeholder="记下此刻……"
          ariaLabel="新建随记"
          autoFocus
          fixedHeight
          onDraftChange={memo.setDraft}
          onCancel={onClose}
          onSubmit={async (markdown) => {
            await memo.createMemo(markdown);
            onSaved();
            onClose();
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
