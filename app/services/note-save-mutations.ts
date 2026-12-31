import { ApiError } from "../api";
import type { Note, NoteSummary, Notebook, TaskSummary } from "../../shared/types";
import { mergeTaskToggleIntoDraft } from "../../shared/tasks";
import { toNoteSummary, type NoteDraft } from "./note-save-model";
import type { NoteSaveEngine } from "./note-save-engine";

export async function runMoveNoteToNotebook(
  engine: NoteSaveEngine,
  id: string,
  notebookId: string,
) {
  const currentNote = () =>
    engine.getOpenNote(id) ?? engine.host.getNotes().find((note) => note.id === id);
  const fallback = currentNote() ?? (await engine.api.getNoteSummary(id)).note;
  if (engine.host.getActiveNoteId() === id || engine.host.getSplitNoteId?.() === id)
    engine.host.flushEditorDraft();
  const savedVersion = await engine.runSave(id);

  const current = currentNote() ?? fallback;
  const version = savedVersion ?? current.version;
  if (current.deletedAt !== null || engine.host.getTrashOperations().has(id))
    throw new ApiError(409, "NOTE_MOVE_UNAVAILABLE", "这篇笔记当前无法移动");
  if (current.notebookId === notebookId) return false;

  const task = engine.api
    .updateNote(id, { version, notebookId }, { response: "summary" })
    .then(async ({ note }) => {
      await Promise.all([
        engine.host.getActiveNoteId() === id ? engine.host.getNoteOpening() : null,
        engine.host.getSplitNoteId?.() === id ? engine.host.getSplitNoteOpening?.() : null,
      ]);
      const summary = "contentMarkdown" in note ? toNoteSummary(note) : note;
      const draft = engine.pendingSaves.get(id);
      const localDraft = draft?.version === version ? draft : undefined;
      if (localDraft) {
        engine.pendingSaves.set(id, {
          ...localDraft,
          notebookId: summary.notebookId,
          version: summary.version,
        });
      }
      const fields = engine.pendingFields.get(id);
      const applySummary = <T extends NoteSummary>(local: T): T =>
        local.id === id && local.version < summary.version
          ? {
              ...local,
              ...summary,
              ...(localDraft && fields?.has("title") ? { title: localDraft.title } : {}),
              ...(localDraft && fields?.has("isFavorite")
                ? { isFavorite: localDraft.isFavorite }
                : {}),
            }
          : local;
      const selected = engine.host.getSelectedNote();
      if (selected?.id === id && engine.host.getActiveNoteId() === id) {
        engine.host.setSelectedNote(applySummary(selected));
        engine.host.patchCachedNote?.(id, summary);
      }
      const split = engine.host.getSplitSelectedNote?.();
      if (split?.id === id && engine.host.getSplitNoteId?.() === id) {
        engine.host.setSplitSelectedNote?.(applySummary(split));
        engine.host.patchCachedNote?.(id, summary);
      }
      engine.host.replaceList(engine.host.getNotes().map(applySummary));
    });
  engine.noteMutations.set(id, task);
  try {
    await task;
    return true;
  } finally {
    if (engine.noteMutations.get(id) === task) engine.noteMutations.delete(id);
  }
}

export async function runToggleNoteTask(engine: NoteSaveEngine, task: TaskSummary) {
  const id = task.noteId;
  const previousMutation = engine.noteMutations.get(id);
  const mutation = (async () => {
    if (previousMutation) await previousMutation.catch(() => undefined);
    const { note } = await engine.api.toggleTask({
      noteId: id,
      version: task.version,
      ordinal: task.ordinal,
      text: task.text,
      completed: task.done,
    });
    await Promise.all([
      engine.host.getActiveNoteId() === id ? engine.host.getNoteOpening() : null,
      engine.host.getSplitNoteId?.() === id ? engine.host.getSplitNoteOpening?.() : null,
    ]);
    engine.host.flushEditorDraft();
    const draft = engine.pendingSaves.get(id);
    const fields = engine.pendingFields.get(id);
    let next: Note = note;
    if (draft) {
      const contentMarkdown =
        draft.version !== task.version
          ? null
          : fields?.has("contentMarkdown") || !fields
            ? mergeTaskToggleIntoDraft(note.contentMarkdown, draft.contentMarkdown, task.ordinal)
            : note.contentMarkdown;
      if (contentMarkdown === null) {
        engine.writeRecovery(draft);
        engine.recordSaveFailure(
          id,
          new ApiError(409, "VERSION_CONFLICT", "任务已更新，本地编辑与服务器版本冲突"),
        );
        return note.version;
      }
      const rebased = { ...draft, version: note.version, contentMarkdown };
      engine.unconfirmedSaves.delete(id);
      engine.pendingSaves.set(id, rebased);
      engine.writeRecovery(rebased);
      next = { ...note, ...rebased };
    }
    const summary = toNoteSummary(next);
    engine.host.cacheNote?.(note);
    engine.host.replaceList(
      engine.host
        .getNotes()
        .map((item) =>
          item.id === id && item.version < note.version ? { ...item, ...summary } : item,
        ),
    );
    let changedEditorContent: Note | undefined;
    const selected = engine.host.getSelectedNote();
    if (
      engine.host.getActiveNoteId() === id &&
      selected?.id === id &&
      selected.version <= note.version
    ) {
      if (selected.contentMarkdown !== next.contentMarkdown) changedEditorContent = selected;
      engine.host.setSelectedNote(next);
    }
    const split = engine.host.getSplitSelectedNote?.();
    if (
      engine.host.setSplitSelectedNote &&
      engine.host.getSplitNoteId?.() === id &&
      split?.id === id &&
      split.version <= note.version
    ) {
      if (split.contentMarkdown !== next.contentMarkdown) changedEditorContent = split;
      engine.host.setSplitSelectedNote(next);
    }
    if (changedEditorContent) {
      engine.host.onTaskContentChanged?.(
        task,
        changedEditorContent.version === task.version &&
          (!draft || changedEditorContent.contentMarkdown === draft.contentMarkdown),
      );
    }
    return note.version;
  })();
  engine.noteMutations.set(id, mutation);
  try {
    return await mutation;
  } finally {
    if (engine.noteMutations.get(id) === mutation) engine.noteMutations.delete(id);
  }
}

export async function runDeleteNotebookAndMoveNotes(
  engine: NoteSaveEngine,
  notebookId: string,
  expectedNoteCount: number | undefined,
  inbox: Notebook,
) {
  while (true) {
    engine.host.flushEditorDraft();
    const drafts = [...engine.pendingSaves.values()].filter(
      (draft) => draft.notebookId === notebookId,
    );
    if (drafts.length === 0) break;
    await Promise.all(drafts.map((draft) => engine.runSave(draft.id)));
  }
  const trackedIds = [
    ...new Set(
      [engine.host.getSelectedNote(), engine.host.getSplitSelectedNote?.()]
        .filter((note): note is Note => note?.notebookId === notebookId)
        .map((note) => note.id),
    ),
  ];
  const previousMutations = trackedIds.map((id) => engine.noteMutations.get(id));
  const mutation = (async () => {
    await Promise.all(previousMutations.map((previous) => previous?.catch(() => undefined)));
    const { movedNotes } = await engine.api.deleteNotebook(
      notebookId,
      expectedNoteCount,
      trackedIds,
    );
    engine.host.flushEditorDraft();
    for (const move of movedNotes ?? []) {
      const matchesMove = (note: Note | NoteDraft | undefined | null) =>
        note?.id === move.id &&
        note.notebookId === notebookId &&
        note.version === move.previousVersion;
      const patch = {
        notebookId: inbox.id,
        notebookName: inbox.name,
        version: move.version,
      };
      const draft = engine.pendingSaves.get(move.id);
      if (draft && matchesMove(draft)) {
        const rebased = { ...draft, notebookId: inbox.id, version: move.version };
        engine.pendingSaves.set(move.id, rebased);
        engine.writeRecovery(rebased);
      }
      const primary = engine.host.getSelectedNote();
      if (primary && engine.host.getActiveNoteId() === move.id && matchesMove(primary)) {
        engine.host.setSelectedNote({ ...primary, ...patch });
        engine.host.patchCachedNote?.(move.id, patch);
      }
      const secondary = engine.host.getSplitSelectedNote?.();
      if (
        engine.host.setSplitSelectedNote &&
        secondary &&
        engine.host.getSplitNoteId?.() === move.id &&
        matchesMove(secondary)
      ) {
        engine.host.setSplitSelectedNote({ ...secondary, ...patch });
        engine.host.patchCachedNote?.(move.id, patch);
      }
    }
  })();
  for (const id of trackedIds) engine.noteMutations.set(id, mutation);
  try {
    await mutation;
  } finally {
    for (const id of trackedIds) {
      if (engine.noteMutations.get(id) === mutation) engine.noteMutations.delete(id);
    }
  }
}
