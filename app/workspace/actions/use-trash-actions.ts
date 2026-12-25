import { useCallback, useRef } from "react";
import type { NoteSummary } from "../../../shared/types";
import { errorMessage } from "../helpers";
import { ApiError, api } from "../../api";
import type { NoteSwipeAction } from "../../ui/swipe-actions";
import {
  changeNoteDeletedState,
  formatBatchTrashError,
  collectNoteVersions,
  performBatchDelete,
  performBatchRestore,
  performEmptyTrash,
  performPermanentDelete,
  restoreNoteFromTrashList,
  type UseTrashActionsOptions,
} from "./trash-commands";

export function useTrashActions(options: UseTrashActionsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const moveToTrash = useCallback(() => {
    void changeNoteDeletedState(optionsRef.current, true);
  }, []);

  const restoreFromTrash = useCallback(() => {
    void changeNoteDeletedState(optionsRef.current, false);
  }, []);

  const trashNote = useCallback(
    (note: NoteSummary): Promise<boolean> =>
      performBatchDelete(
        optionsRef.current,
        [note.id],
        false,
        new Map([[note.id, note.version]]),
      ).then(
        () => true,
        (reason) => {
          optionsRef.current.ui.notifyError(errorMessage(reason, "移入回收站失败，请重试"));
          return false;
        },
      ),
    [],
  );

  const trashNotes = useCallback(async (ids: string[]) => {
    const current = optionsRef.current;
    try {
      const versions = collectNoteVersions(current.refs.notesRef.current, ids);
      await Promise.all(
        [...new Set(ids)]
          .filter((id) => !versions.has(id))
          .map(async (id) => {
            const { note } = await api.getNoteSummary(id);
            versions.set(id, note.version);
          }),
      );
      await performBatchDelete(current, ids, false, versions);
    } catch (reason) {
      current.ui.notifyError(errorMessage(reason, "批量移入回收站失败，请重试"));
    }
  }, []);

  const deleteSelectedNotes = useCallback(() => {
    const current = optionsRef.current;
    const ids = [...current.refs.noteSelectionRef.current.ids];
    if (
      !ids.length ||
      current.state.pendingTrashCount > 0 ||
      current.refs.emptyingTrashRef.current
    ) {
      return;
    }
    if (current.state.view === "trash") {
      const versions = collectNoteVersions(current.refs.notesRef.current, ids);
      if (versions.size !== ids.length) {
        current.ui.notifyError("选中的笔记已不在当前列表，请重新选择");
        return;
      }
      current.ui.requestConfirm({
        title: `彻底删除 ${ids.length} 篇笔记？`,
        description: "这些笔记会从数据库永久移除，回收站不再保留。",
        confirmLabel: "彻底删除",
        danger: true,
        onConfirm: () => performBatchDelete(optionsRef.current, ids, true, versions),
      });
      return;
    }
    void performBatchDelete(current, ids, false).catch((reason) => {
      current.ui.notifyError(formatBatchTrashError(reason, "批量删除失败，请重试"));
    });
  }, []);

  const restoreSelectedNotes = useCallback(() => {
    const current = optionsRef.current;
    const ids = [...current.refs.noteSelectionRef.current.ids];
    if (
      current.state.view !== "trash" ||
      ids.length < 2 ||
      current.state.pendingTrashCount > 0 ||
      current.refs.emptyingTrashRef.current
    ) {
      return;
    }
    void performBatchRestore(current, ids).catch((reason) => {
      current.ui.notifyError(formatBatchTrashError(reason, "批量恢复失败，请重试"));
    });
  }, []);

  const permanentDeleteNote = useCallback(async () => {
    const current = optionsRef.current;
    current.refs.flushEditorDraftRef.current();
    const note = current.refs.selectedRef.current;
    if (!note) return;
    current.ui.requestConfirm({
      title: `彻底删除“${note.title.trim() || "未命名笔记"}”？`,
      description: "这篇笔记会从数据库中永久移除，回收站不再保留。",
      confirmLabel: "彻底删除",
      danger: true,
      onConfirm: () => performPermanentDelete(optionsRef.current, note.id, note.version),
    });
  }, []);

  const handleNoteSwipeAction = useCallback((note: NoteSummary, action: NoteSwipeAction) => {
    const current = optionsRef.current;
    if (current.state.pendingTrashCount > 0 || current.refs.emptyingTrashRef.current) return;
    if (action === "trash") {
      void performBatchDelete(current, [note.id], false).catch((reason) => {
        current.ui.notifyError(formatBatchTrashError(reason, "批量删除失败，请重试"));
      });
    } else if (action === "restore") {
      void restoreNoteFromTrashList(current, note.id).catch((reason) =>
        current.ui.notifyError(
          reason instanceof ApiError && reason.code === "VERSION_CONFLICT"
            ? "这篇笔记已在别处更新，恢复未完成，请刷新后重试"
            : errorMessage(reason, "恢复笔记失败，请重试"),
        ),
      );
    } else {
      current.ui.requestConfirm({
        title: `彻底删除“${note.title.trim() || "未命名笔记"}”？`,
        description: "这篇笔记会从数据库中永久移除，回收站不再保留。",
        confirmLabel: "彻底删除",
        danger: true,
        onConfirm: () => performPermanentDelete(optionsRef.current, note.id, note.version),
      });
    }
  }, []);

  const loadingTrash = useRef(false);
  const emptyTrash = useCallback(async () => {
    const current = optionsRef.current;
    if (
      loadingTrash.current ||
      current.state.view !== "trash" ||
      !current.state.totalNotes ||
      current.state.pendingTrashCount ||
      current.refs.emptyingTrashRef.current
    ) {
      return;
    }
    loadingTrash.current = true;
    const scope = current.refs.listScopeRef.current;
    try {
      const { total, revision } = await api.trashSnapshot();
      if (scope !== current.refs.listScopeRef.current) return;
      if (!total) {
        current.list.reloadNotes();
        return;
      }
      current.ui.requestConfirm({
        title: "清空回收站？",
        description: `将永久删除回收站中的全部 ${total} 篇笔记，删除后无法恢复。`,
        confirmLabel: "清空回收站",
        danger: true,
        onConfirm: () => performEmptyTrash(optionsRef.current, revision),
      });
    } catch (reason) {
      current.ui.notifyError(errorMessage(reason, "读取回收站失败，请重试"));
    } finally {
      loadingTrash.current = false;
    }
  }, []);

  return {
    moveToTrash,
    restoreFromTrash,
    trashNote,
    trashNotes,
    deleteSelectedNotes,
    restoreSelectedNotes,
    permanentDeleteNote,
    handleNoteSwipeAction,
    emptyTrash,
  };
}
