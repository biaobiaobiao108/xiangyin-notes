import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { Note, NoteSummary, NoteView, Notebook } from "../../../shared/types";
import { ApiError } from "../../api";
import type { NoteSaveQueuePort } from "../../services/note-save-engine";
import type { ConfirmRequest } from "../dialogs";
import { errorMessage, noteMetadataSnapshot, toNoteSummary, type NoteDraft } from "../helpers";
import { moveSelectedNotes } from "../move-selected-notes";

export type UseWorkspaceCollectionActionsOptions = {
  view: NoteView;
  notebookId: string | undefined;
  notebooks: Notebook[];
  selectedRef: MutableRefObject<Note | null>;
  splitSelectedRef: MutableRefObject<Note | null>;
  activeNoteIdRef: MutableRefObject<string | null>;
  splitNoteIdRef: MutableRefObject<string | null>;
  listScopeRef: MutableRefObject<string>;
  trashOperationsRef: MutableRefObject<Set<string>>;
  pendingSavesRef: MutableRefObject<Map<string, NoteDraft>>;
  failedSavesRef: MutableRefObject<Map<string, unknown>>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
  closeSplitRef: MutableRefObject<() => void>;
  setNotebooks: Dispatch<SetStateAction<Notebook[]>>;
  setNotebookId: Dispatch<SetStateAction<string | undefined>>;
  setView: Dispatch<SetStateAction<NoteView>>;
  setQuery: (next: string) => void;
  setTotalNotes: Dispatch<SetStateAction<number>>;
  setSelectedNote: (note: Note | null) => void;
  setEditingNotebook: Dispatch<SetStateAction<Notebook | null | undefined>>;
  setKanbanRefreshToken: Dispatch<SetStateAction<number>>;
  setTaskRefreshToken: Dispatch<SetStateAction<number>>;
  replaceList: (notes: NoteSummary[]) => void;
  removeFromList: (noteId: string, options?: { selectNext?: boolean }) => void;
  removeManyFromList: (noteIds: string[]) => void;
  clearNoteSelection: () => void;
  requestListTransition: () => void;
  invalidateCollections: () => void;
  refreshNotebooks: () => Promise<void>;
  reloadNotes: () => void;
  refreshSelectedNoteFromRemote: (noteId: string) => Promise<void>;
  refreshSplitNoteFromRemote: (noteId: string) => Promise<void>;
  persist: (
    draft: Note | NoteDraft,
    changedFields?: Array<"title" | "contentMarkdown" | "notebookId" | "isFavorite" | "deleted">,
  ) => void;
  runSave: (noteId: string, keepalive?: boolean) => Promise<number | undefined>;
  saveImmediately: (
    draft: Note | NoteDraft,
    keepalive?: boolean,
    changedFields?: Array<"title" | "contentMarkdown" | "notebookId" | "isFavorite" | "deleted">,
  ) => Promise<number | undefined>;
  saveFavorite: (noteId: string, isFavorite: boolean) => Promise<void>;
  moveNoteToNotebook: (id: string, notebookId: string) => Promise<boolean>;
  deleteNotebookAndMoveNotes: NoteSaveQueuePort["deleteNotebookAndMoveNotes"];
  clearPendingForNote: (noteId: string, savedDraft?: NoteDraft) => void;
  createRecoveredNote: (draft: NoteDraft) => Promise<Note>;
  revealCreatedNote: (note: Note, target: { view: NoteView; notebookId?: string }) => void;
  trashNotes: (ids: string[]) => Promise<void>;
  requestConfirm: (request: Omit<ConfirmRequest, "id">) => void;
  notifyInfo: (message: string) => void;
  notifyError: (message: string) => void;
};

export async function recoverMissingDraft(
  options: UseWorkspaceCollectionActionsOptions,
  noteId: string,
) {
  options.flushEditorDraftRef.current();
  const draft = options.pendingSavesRef.current.get(noteId);
  if (!draft) throw new Error("找不到本地草稿");
  const saved = await options.createRecoveredNote(draft);
  if (options.splitNoteIdRef.current === noteId) options.closeSplitRef.current();
  options.revealCreatedNote(saved, { view: "all", notebookId: saved.notebookId });
  options.clearPendingForNote(noteId, draft);
  if (saved.id !== noteId) options.removeFromList(noteId, { selectNext: false });
  void options.refreshNotebooks();
  options.notifyInfo("草稿已另存为新笔记");
}

export async function deleteNotebookById(
  options: UseWorkspaceCollectionActionsOptions,
  id: string,
) {
  const target = options.notebooks.find((notebook) => notebook.id === id);
  if (!target || target.isSystem) throw new Error("无法删除此笔记本");
  const inbox = options.notebooks.find((notebook) => notebook.isSystem);
  if (!inbox) throw new Error("找不到收件箱");
  try {
    await options.deleteNotebookAndMoveNotes(id, target.totalCount, inbox);
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "NOTEBOOK_COUNT_MISMATCH") {
      void options.refreshNotebooks();
    }
    throw reason;
  }
  const activeNote = options.selectedRef.current;
  const splitNote = options.splitSelectedRef.current;
  await Promise.all([
    activeNote?.notebookId === id ? options.refreshSelectedNoteFromRemote(activeNote.id) : null,
    splitNote?.notebookId === id ? options.refreshSplitNoteFromRemote(splitNote.id) : null,
  ]);
  options.setNotebooks((current) => current.filter((notebook) => notebook.id !== id));
  if (options.notebookId === id) options.setNotebookId(undefined);
  void options.refreshNotebooks();
  options.reloadNotes();
  options.setEditingNotebook(undefined);
}

export function toggleSelectedNoteFavorite(options: UseWorkspaceCollectionActionsOptions) {
  options.flushEditorDraftRef.current();
  const current = options.selectedRef.current;
  if (!current) return;
  const next = { ...current, isFavorite: !current.isFavorite };
  options.selectedRef.current = next;
  options.setSelectedNote(noteMetadataSnapshot(next));
  if (options.view !== "favorites" || next.isFavorite) {
    options.persist(next, ["isFavorite"]);
    return;
  }

  const scope = options.listScopeRef.current;
  void options
    .saveImmediately(next, false, ["isFavorite"])
    .then(() => {
      if (scope === options.listScopeRef.current) options.removeFromList(current.id);
    })
    .catch(() => undefined);
}

export async function moveNotesToTargetNotebook(
  options: UseWorkspaceCollectionActionsOptions,
  movers: Set<string>,
  ids: string[],
  targetNotebookId: string,
  followNote = false,
) {
  const targets = [...new Set(ids)];
  if (!targets.length) return;
  if (targets.some((id) => movers.has(id) || options.trashOperationsRef.current.has(id))) {
    options.notifyInfo("正在处理这篇笔记，请稍后重试");
    return;
  }
  const target = options.notebooks.find((notebook) => notebook.id === targetNotebookId);
  if (!target) {
    options.notifyError("找不到目标笔记本");
    return;
  }

  const scope = options.listScopeRef.current;
  targets.forEach((id) => movers.add(id));
  try {
    const { movedIds, failures } = await moveSelectedNotes(targets, {
      flushEditorDraft: () => options.flushEditorDraftRef.current(),
      saveNote: options.runSave,
      moveNote: (id) => options.moveNoteToNotebook(id, target.id),
    });

    if (movedIds.length || failures.length) {
      options.invalidateCollections();
      void options.refreshNotebooks();
      options.reloadNotes();
      if (movedIds.length) {
        options.setKanbanRefreshToken((value) => value + 1);
        options.setTaskRefreshToken((value) => value + 1);
      }
    }
    if (scope === options.listScopeRef.current && movedIds.length) {
      const current = options.selectedRef.current;
      if (
        followNote &&
        current &&
        movedIds.includes(current.id) &&
        options.activeNoteIdRef.current === current.id
      ) {
        options.searchOriginRef.current = null;
        options.setQuery("");
        options.requestListTransition();
        options.setView(target.isSystem ? "inbox" : "all");
        options.setNotebookId(target.isSystem ? undefined : target.id);
        options.replaceList([toNoteSummary(current)]);
        options.setTotalNotes(target.count + 1);
      } else if (
        options.notebookId
          ? options.notebookId !== target.id
          : options.view === "inbox" && !target.isSystem
      ) {
        options.removeManyFromList(movedIds);
      } else if (!failures.length) {
        options.clearNoteSelection();
      }
    }

    if (failures.length) {
      const message = errorMessage(failures[0], "移动笔记失败，请重试");
      options.notifyError(
        movedIds.length
          ? `已移动 ${movedIds.length} 篇，${failures.length} 篇未移动。${message}`
          : message,
      );
    } else if (movedIds.length) {
      options.notifyInfo(`已将 ${movedIds.length} 篇笔记移至「${target.name}」`);
    } else {
      options.notifyInfo(`笔记已在「${target.name}」`);
    }
  } finally {
    targets.forEach((id) => movers.delete(id));
  }
}
