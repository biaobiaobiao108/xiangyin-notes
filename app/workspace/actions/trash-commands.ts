import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { Note, NoteSummary, NoteView, Notebook } from "../../../shared/types";
import type { NoteDraft } from "../helpers";
import { errorMessage, sortNotes, toNoteDraft } from "../helpers";
import { ApiError, api } from "../../api";
import type { ConfirmRequest } from "../dialogs";
import type { NoteSelectionState } from "../note-list-selection";
import type { NoteSaveQueuePort } from "../../services/note-save-engine";

export type UseTrashActionsOptions = {
  state: {
    view: NoteView;
    totalNotes: number;
    pendingTrashCount: number;
  };
  refs: {
    selectedRef: MutableRefObject<Note | null>;
    notesRef: MutableRefObject<NoteSummary[]>;
    noteSelectionRef: MutableRefObject<NoteSelectionState>;
    listScopeRef: MutableRefObject<string>;
    pendingSavesRef: MutableRefObject<Map<string, NoteDraft>>;
    trashOperationsRef: MutableRefObject<Set<string>>;
    emptyingTrashRef: MutableRefObject<boolean>;
    flushEditorDraftRef: MutableRefObject<() => void>;
  };
  saveQueue: Pick<NoteSaveQueuePort, "runSave" | "saveImmediately" | "clearPendingForNote">;
  list: {
    invalidateCollections: () => void;
    removeFromList: (noteId: string) => void;
    removeManyFromList: (noteIds: string[]) => void;
    clearTrashCaches: () => void;
    replaceList: (notes: NoteSummary[]) => void;
    selectNote: (noteId: string | null) => void;
    reloadNotes: () => void;
    refreshNotebooks: () => Promise<void>;
  };
  ui: {
    setPendingTrashCount: Dispatch<SetStateAction<number>>;
    setEmptyingTrash: Dispatch<SetStateAction<boolean>>;
    setNotebooks: Dispatch<SetStateAction<Notebook[]>>;
    requestConfirm: (request: Omit<ConfirmRequest, "id">) => void;
    notifyError: (message: string) => void;
  };
};

export function finishTrashOperation(options: UseTrashActionsOptions, noteId: string) {
  const { refs, list, ui } = options;
  refs.trashOperationsRef.current.delete(noteId);
  ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
  list.invalidateCollections();
  if (!refs.trashOperationsRef.current.size) {
    void list.refreshNotebooks();
    list.reloadNotes();
  }
}

export function getBatchTrashEntries(notes: readonly NoteSummary[], noteIds: readonly string[]) {
  const selected = new Set(noteIds);
  return sortNotes([...notes])
    .filter((note) => selected.has(note.id))
    .map((note) => ({ id: note.id, version: note.version }));
}

function collectNoteVersions(
  notes: readonly NoteSummary[],
  noteIds: readonly string[],
  overrides?: ReadonlyMap<string, number>,
) {
  const versions = new Map(overrides ?? []);
  for (const { id, version } of getBatchTrashEntries(notes, noteIds)) {
    if (!versions.has(id)) versions.set(id, version);
  }
  return versions;
}

export async function changeNoteDeletedState(options: UseTrashActionsOptions, deleted: boolean) {
  const { refs, saveQueue, list, ui } = options;
  refs.flushEditorDraftRef.current();
  const current = refs.selectedRef.current;
  if (
    !current ||
    Boolean(current.deletedAt) === deleted ||
    refs.trashOperationsRef.current.has(current.id) ||
    refs.emptyingTrashRef.current
  ) {
    return;
  }
  const scope = refs.listScopeRef.current;
  const hadPendingBefore = refs.pendingSavesRef.current.has(current.id);
  const next = { ...current, deletedAt: deleted ? Math.floor(Date.now() / 1000) : null };
  refs.trashOperationsRef.current.add(current.id);
  ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
  list.invalidateCollections();
  ui.setNotebooks((items) =>
    items.map((notebook) =>
      notebook.id === current.notebookId
        ? { ...notebook, count: Math.max(0, notebook.count + (deleted ? -1 : 1)) }
        : notebook,
    ),
  );
  try {
    await saveQueue.saveImmediately(next, false, ["deleted"]);
    if (scope === refs.listScopeRef.current) list.removeFromList(current.id);
  } catch {
    if (hadPendingBefore) {
      refs.pendingSavesRef.current.set(current.id, toNoteDraft(current));
    } else {
      saveQueue.clearPendingForNote(current.id);
    }
    ui.setNotebooks((items) =>
      items.map((notebook) =>
        notebook.id === current.notebookId
          ? { ...notebook, count: Math.max(0, notebook.count + (deleted ? 1 : -1)) }
          : notebook,
      ),
    );
  } finally {
    finishTrashOperation(options, current.id);
  }
}

export async function performBatchDelete(
  options: UseTrashActionsOptions,
  noteIds: string[],
  permanent: boolean,
  versions?: ReadonlyMap<string, number>,
) {
  const { refs, saveQueue, list, ui } = options;
  const ids = [...new Set(noteIds)];
  if (!ids.length) return;
  if (refs.emptyingTrashRef.current || refs.trashOperationsRef.current.size) {
    throw new ApiError(409, "TRASH_BUSY", "回收站正在处理其他操作，请稍后重试");
  }
  // 列表会在回收站操作开始时隐藏目标笔记，版本必须在此之前固定下来。
  const expectedVersions = collectNoteVersions(refs.notesRef.current, ids, versions);
  refs.flushEditorDraftRef.current();

  ids.forEach((id) => refs.trashOperationsRef.current.add(id));
  ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
  list.invalidateCollections();
  try {
    const savedVersions = new Map<string, number>();
    await Promise.all(
      ids.map(async (id) => {
        const savedVersion = await saveQueue.runSave(id);
        if (savedVersion !== undefined) savedVersions.set(id, savedVersion);
      }),
    );
    const entries = ids.map((id) => {
      const version = savedVersions.get(id) ?? expectedVersions.get(id);
      if (version === undefined) {
        throw new ApiError(409, "NOTE_SELECTION_STALE", "选中的笔记已不在当前列表，请重新选择");
      }
      return { id, version };
    });
    const result = permanent ? await api.deleteNotes(entries) : await api.moveNotesToTrash(entries);
    for (const id of result.deletedIds) saveQueue.clearPendingForNote(id);
    list.removeManyFromList(result.deletedIds);
  } finally {
    ids.forEach((id) => refs.trashOperationsRef.current.delete(id));
    ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
    list.invalidateCollections();
    void list.refreshNotebooks();
    list.reloadNotes();
  }
}

export async function performBatchRestore(options: UseTrashActionsOptions, noteIds: string[]) {
  const { refs, saveQueue, list, ui } = options;
  const ids = [...new Set(noteIds)];
  if (!ids.length) return;
  if (refs.emptyingTrashRef.current || refs.trashOperationsRef.current.size) {
    throw new ApiError(409, "TRASH_BUSY", "回收站正在处理其他操作，请稍后重试");
  }
  const expectedVersions = collectNoteVersions(refs.notesRef.current, ids);
  refs.flushEditorDraftRef.current();

  ids.forEach((id) => refs.trashOperationsRef.current.add(id));
  ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
  list.invalidateCollections();
  try {
    const savedVersions = new Map<string, number>();
    await Promise.all(
      ids.map(async (id) => {
        const savedVersion = await saveQueue.runSave(id);
        if (savedVersion !== undefined) savedVersions.set(id, savedVersion);
      }),
    );
    const entries = ids.map((id) => {
      const version = savedVersions.get(id) ?? expectedVersions.get(id);
      if (version === undefined) {
        throw new ApiError(409, "NOTE_SELECTION_STALE", "选中的笔记已不在当前列表，请重新选择");
      }
      return { id, version };
    });
    const result = await api.restoreNotes(entries);
    for (const id of result.restoredIds) saveQueue.clearPendingForNote(id);
    list.removeManyFromList(result.restoredIds);
  } finally {
    ids.forEach((id) => refs.trashOperationsRef.current.delete(id));
    ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
    list.invalidateCollections();
    void list.refreshNotebooks();
    list.reloadNotes();
  }
}

export async function performPermanentDelete(
  options: UseTrashActionsOptions,
  noteId: string,
  expectedVersion: number,
) {
  const { refs, saveQueue, list, ui } = options;
  if (refs.trashOperationsRef.current.has(noteId) || refs.emptyingTrashRef.current) {
    throw new ApiError(409, "TRASH_BUSY", "回收站正在处理其他操作，请稍后重试");
  }
  refs.flushEditorDraftRef.current();
  refs.trashOperationsRef.current.add(noteId);
  ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
  list.invalidateCollections();
  try {
    const savedVersion = await saveQueue.runSave(noteId);
    await api.deleteNote(noteId, savedVersion ?? expectedVersion);
    list.removeFromList(noteId);
    saveQueue.clearPendingForNote(noteId);
  } finally {
    finishTrashOperation(options, noteId);
  }
}

export async function restoreNoteFromTrashList(options: UseTrashActionsOptions, noteId: string) {
  const { refs, saveQueue, list, ui } = options;
  if (refs.emptyingTrashRef.current || refs.trashOperationsRef.current.size > 0) {
    throw new ApiError(409, "TRASH_BUSY", "回收站正在处理其他操作，请稍后重试");
  }
  const target = refs.notesRef.current.find((note) => note.id === noteId);
  if (!target || !target.deletedAt) {
    throw new ApiError(409, "NOTE_SELECTION_STALE", "这篇笔记已不在回收站，请刷新后重试");
  }
  refs.flushEditorDraftRef.current();
  refs.trashOperationsRef.current.add(noteId);
  ui.setPendingTrashCount(refs.trashOperationsRef.current.size);
  list.invalidateCollections();
  try {
    const savedVersion = await saveQueue.runSave(noteId);
    await api.updateNote(
      noteId,
      { version: savedVersion ?? target.version, deleted: false },
      { response: "summary" },
    );
    list.removeFromList(noteId);
    saveQueue.clearPendingForNote(noteId);
  } finally {
    finishTrashOperation(options, noteId);
  }
}

export async function performEmptyTrash(options: UseTrashActionsOptions, revision: string) {
  const { refs, saveQueue, list, ui } = options;
  if (refs.emptyingTrashRef.current || refs.trashOperationsRef.current.size) {
    throw new ApiError(409, "TRASH_BUSY", "回收站正在处理其他操作，请稍后重试");
  }
  refs.flushEditorDraftRef.current();
  const scope = refs.listScopeRef.current;
  const pendingTrash = [...refs.pendingSavesRef.current.values()].filter((note) => note.deletedAt);
  const localTrashIds = new Set([
    ...pendingTrash.map((note) => note.id),
    ...refs.notesRef.current.filter((note) => note.deletedAt).map((note) => note.id),
    ...(refs.selectedRef.current?.deletedAt ? [refs.selectedRef.current.id] : []),
  ]);
  refs.emptyingTrashRef.current = true;
  ui.setEmptyingTrash(true);
  list.invalidateCollections();
  try {
    await Promise.all(pendingTrash.map((note) => saveQueue.runSave(note.id)));
    await api.emptyTrash(revision);
    for (const id of localTrashIds) saveQueue.clearPendingForNote(id);
    list.clearTrashCaches();
    if (scope === refs.listScopeRef.current) {
      list.replaceList([]);
      list.selectNote(null);
    }
  } finally {
    refs.emptyingTrashRef.current = false;
    ui.setEmptyingTrash(false);
    list.invalidateCollections();
    void list.refreshNotebooks();
    list.reloadNotes();
  }
}

export function formatBatchTrashError(reason: unknown, fallback: string) {
  return reason instanceof ApiError && reason.code === "VERSION_CONFLICT"
    ? "选中的笔记已发生变化，请重新选择后重试"
    : errorMessage(reason, fallback);
}
