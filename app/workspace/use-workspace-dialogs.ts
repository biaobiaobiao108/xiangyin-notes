import { useCallback, useRef, useState } from "react";
import type { Notebook } from "../../shared/types";
import type { ConfirmRequest } from "./dialogs";

export function useWorkspaceDialogs() {
  const [editingNotebook, setEditingNotebook] = useState<Notebook | null | undefined>(undefined);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const confirmIdRef = useRef(0);

  const requestConfirm = useCallback((request: Omit<ConfirmRequest, "id">) => {
    confirmIdRef.current += 1;
    setConfirmRequest({
      ...request,
      id: confirmIdRef.current,
      returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    });
  }, []);

  return {
    editingNotebook,
    setEditingNotebook,
    confirmRequest,
    setConfirmRequest,
    requestConfirm,
  };
}
