import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  openInitialLinkedNote,
  refreshPrimaryNoteFromRemote,
  refreshSecondaryNoteFromRemote,
  reloadActiveNoteFromRemote,
  type UseWorkspaceNoteSyncOptions,
} from "./note-sync-actions";

export type { UseWorkspaceNoteSyncOptions } from "./note-sync-actions";

export function useWorkspaceNoteSync(options: UseWorkspaceNoteSyncOptions) {
  const queryClient = useQueryClient();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const { ready, userId, initialLinkedNoteId, pendingLinkedNoteRef } = options;

  useEffect(() => {
    if (!ready || !userId || !initialLinkedNoteId || !pendingLinkedNoteRef.current) return;
    const controller = new AbortController();
    openInitialLinkedNote(optionsRef.current, queryClient, controller);
    return () => controller.abort();
  }, [initialLinkedNoteId, pendingLinkedNoteRef, queryClient, ready, userId]);

  const refreshSelectedNoteFromRemote = useCallback(
    (noteId: string) => refreshPrimaryNoteFromRemote(optionsRef.current, queryClient, noteId),
    [queryClient],
  );

  const refreshSplitNoteFromRemote = useCallback(
    (noteId: string) => refreshSecondaryNoteFromRemote(optionsRef.current, queryClient, noteId),
    [queryClient],
  );

  const reloadSelectedNote = useCallback(
    () => reloadActiveNoteFromRemote(optionsRef.current, queryClient),
    [queryClient],
  );

  const requestConflictReload = useCallback(() => {
    optionsRef.current.requestConfirm({
      title: "重新载入最新版本？",
      description:
        "这篇笔记已在别处更新。重新载入会使用服务器上的最新内容替换当前编辑，本地尚未保存的修改将丢失。",
      confirmLabel: "重新载入",
      onConfirm: () => void reloadSelectedNote(),
    });
  }, [reloadSelectedNote]);

  return {
    refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote,
    reloadSelectedNote,
    requestConflictReload,
  };
}
