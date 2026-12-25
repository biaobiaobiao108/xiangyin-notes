import { useCallback, useRef } from "react";
import type { NoteSummary } from "../../../shared/types";
import { isMissingNoteError } from "../../services/note-save-engine";
import { errorMessage } from "../helpers";
import {
  deleteNotebookById,
  moveNotesToTargetNotebook,
  recoverMissingDraft,
  toggleSelectedNoteFavorite,
  type UseWorkspaceCollectionActionsOptions,
} from "./collection-commands";

export type { UseWorkspaceCollectionActionsOptions } from "./collection-commands";

export function useWorkspaceCollectionActions(options: UseWorkspaceCollectionActionsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const movingNoteIdsRef = useRef(new Set<string>());

  const requestDraftRecovery = useCallback((noteId: string) => {
    const current = optionsRef.current;
    if (!isMissingNoteError(current.failedSavesRef.current.get(noteId))) return;
    current.requestConfirm({
      title: "另存为新笔记？",
      description: "原笔记已被永久删除。将此设备上的草稿保存为一篇新笔记。",
      confirmLabel: "另存为新笔记",
      onConfirm: () => recoverMissingDraft(optionsRef.current, noteId),
    });
  }, []);

  const deleteNotebook = useCallback(
    (id: string) => deleteNotebookById(optionsRef.current, id),
    [],
  );

  const toggleFavorite = useCallback(() => {
    toggleSelectedNoteFavorite(optionsRef.current);
  }, []);

  const handleToggleFavoriteNote = useCallback(async (target: NoteSummary) => {
    const current = optionsRef.current;
    const scope = current.listScopeRef.current;
    const isFavorite = !target.isFavorite;
    try {
      await current.saveFavorite(target.id, isFavorite);
      if (current.view === "favorites" && !isFavorite)
        current.removeFromList(target.id, { favoriteScope: scope });
    } catch (reason) {
      current.notifyError(errorMessage(reason, "操作失败"));
    }
  }, []);

  const handleMoveNotesToNotebook = useCallback(
    (ids: string[], targetNotebookId: string, followNote = false) =>
      moveNotesToTargetNotebook(
        optionsRef.current,
        movingNoteIdsRef.current,
        ids,
        targetNotebookId,
        followNote,
      ),
    [],
  );

  const handleTrashNotes = useCallback(async (ids: string[]) => {
    const current = optionsRef.current;
    if (ids.some((id) => movingNoteIdsRef.current.has(id))) {
      current.notifyInfo("笔记正在移动，请稍后重试");
      return;
    }
    await current.trashNotes(ids);
  }, []);

  return {
    requestDraftRecovery,
    deleteNotebook,
    toggleFavorite,
    handleToggleFavoriteNote,
    handleMoveNotesToNotebook,
    handleTrashNotes,
  };
}
