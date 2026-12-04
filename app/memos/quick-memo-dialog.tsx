import { useEffect, useRef, useState } from "react";
import { MemoComposer, type MemoComposerHandle } from "./memo-composer";
import { memoSaveFailure } from "./memo-card";
import { useMemoWorkspace } from "./memo-workspace";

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
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(memo.creating);

  useEffect(() => {
    if (!memo.creating) setWaiting(false);
  }, [memo.creating]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="quick-memo-dialog"
      aria-label="新建随记"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        if (!composerRef.current?.getMarkdown().trim()) onClose();
        else void composerRef.current.submit();
      }}
    >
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
