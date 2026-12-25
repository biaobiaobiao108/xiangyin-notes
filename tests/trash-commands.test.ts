import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useTrashActions } from "../app/workspace/actions/use-trash-actions";
import { api } from "../app/api";
import {
  changeNoteDeletedState,
  performBatchDelete,
  performBatchRestore,
  performEmptyTrash,
  restoreNoteFromTrashList,
  type UseTrashActionsOptions,
} from "../app/workspace/actions/trash-commands";
import type { NoteSummary } from "../shared/types";

function note(overrides: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id: "note-1",
    title: "笔记",
    preview: "",
    tags: [],
    thumbnail: null,
    notebookId: "inbox",
    notebookName: "收件箱",
    isFavorite: false,
    deletedAt: null,
    version: 7,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function createOptions(target: NoteSummary) {
  const notesRef = { current: [target] };
  const calls: { deleted: string[]; removed: string[]; trashCachesCleared: number } = {
    deleted: [],
    removed: [],
    trashCachesCleared: 0,
  };
  const options: UseTrashActionsOptions = {
    state: { view: "all", totalNotes: 1, pendingTrashCount: 0 },
    refs: {
      selectedRef: { current: null },
      notesRef,
      noteSelectionRef: { current: { ids: new Set(), anchorId: null } },
      listScopeRef: { current: "scope" },
      pendingSavesRef: { current: new Map() },
      trashOperationsRef: { current: new Set() },
      emptyingTrashRef: { current: false },
      flushEditorDraftRef: { current: () => undefined },
    },
    saveQueue: {
      runSave: async () => undefined,
      clearPendingForNote: () => undefined,
    },
    list: {
      invalidateCollections: () => undefined,
      removeFromList: (id) => calls.removed.push(id),
      removeManyFromList: (ids) => calls.deleted.push(...ids),
      clearTrashCaches: () => {
        calls.trashCachesCleared += 1;
      },
      replaceList: (notes) => {
        notesRef.current = notes;
      },
      selectNote: () => undefined,
      reloadNotes: () => undefined,
      refreshNotebooks: async () => undefined,
    },
    ui: {
      setPendingTrashCount: (value) => {
        const next = typeof value === "function" ? value(0) : value;
        if (next > 0) notesRef.current = [];
      },
      setEmptyingTrash: () => undefined,
      setNotebooks: () => undefined,
      requestConfirm: () => undefined,
      notifyError: () => undefined,
    },
  };
  return { options, calls };
}

test("batch delete keeps versions captured before the list hides target notes", async () => {
  const target = note();
  const { options, calls } = createOptions(target);
  const entries: Array<{ id: string; version: number }> = [];
  const original = api.moveNotesToTrash;
  api.moveNotesToTrash = async (notes) => {
    entries.push(...notes);
    return { ok: true, deletedIds: notes.map((entry) => entry.id) };
  };
  try {
    await performBatchDelete(options, [target.id], false);
  } finally {
    api.moveNotesToTrash = original;
  }

  expect(entries).toEqual([{ id: target.id, version: target.version }]);
  expect(calls.deleted).toEqual([target.id]);
});

test("batch restore keeps versions captured before the list hides target notes", async () => {
  const target = note({ deletedAt: 2 });
  const { options, calls } = createOptions(target);
  const entries: Array<{ id: string; version: number }> = [];
  const original = api.restoreNotes;
  api.restoreNotes = async (notes) => {
    entries.push(...notes);
    return { ok: true, restoredIds: notes.map((entry) => entry.id) };
  };
  try {
    await performBatchRestore(options, [target.id]);
  } finally {
    api.restoreNotes = original;
  }

  expect(entries).toEqual([{ id: target.id, version: target.version }]);
  expect(calls.deleted).toEqual([target.id]);
});

test("single restore uses the version captured before the list hides the note", async () => {
  const target = note({ deletedAt: 2 });
  const { options, calls } = createOptions(target);
  const versions: number[] = [];
  const original = api.updateNote;
  api.updateNote = async (_id, payload) => {
    versions.push(payload.version);
    return { note: target };
  };
  try {
    await restoreNoteFromTrashList(options, target.id);
  } finally {
    api.updateNote = original;
  }

  expect(versions).toEqual([target.version]);
  expect(calls.removed).toEqual([target.id]);
});

test("emptying trash clears cached trash pages before the list reloads", async () => {
  const target = note({ deletedAt: 2 });
  const { options, calls } = createOptions(target);
  const original = api.emptyTrash;
  api.emptyTrash = async () => ({ ok: true, deletedCount: 1 });
  try {
    await performEmptyTrash(options, "revision");
  } finally {
    api.emptyTrash = original;
  }

  expect(calls.trashCachesCleared).toBe(1);
});

test("failed trash request stays out of draft retries after saving the body", async () => {
  const target = { ...note(), contentMarkdown: "待保存正文" };
  const { options, calls } = createOptions(target);
  options.refs.selectedRef.current = target;
  options.refs.pendingSavesRef.current.set(target.id, target);
  const errors: string[] = [];
  options.ui.notifyError = (message) => errors.push(message);
  options.saveQueue.runSave = async (id) => {
    options.refs.pendingSavesRef.current.delete(id);
    return target.version + 1;
  };
  const requests: unknown[] = [];
  const original = api.updateNote;
  api.updateNote = async (_, payload) => {
    requests.push(payload);
    throw new Error("断网");
  };
  try {
    await changeNoteDeletedState(options, true);
  } finally {
    api.updateNote = original;
  }
  expect(requests).toEqual([{ version: 8, deleted: true }]);
  expect(options.refs.pendingSavesRef.current.size).toBe(0);
  expect(options.refs.trashOperationsRef.current.size).toBe(0);
  expect(calls.removed).toEqual([]);
  expect(errors).toEqual(["移入回收站失败，请重试"]);
});

test("failed body save keeps the draft and prevents the trash request", async () => {
  const target = { ...note(), contentMarkdown: "待保存正文" };
  const { options } = createOptions(target);
  options.refs.selectedRef.current = target;
  options.refs.pendingSavesRef.current.set(target.id, target);
  options.saveQueue.runSave = async () => {
    throw new Error("保存失败");
  };
  const original = api.updateNote;
  let requested = false;
  api.updateNote = async () => {
    requested = true;
    return { note: target };
  };
  try {
    await changeNoteDeletedState(options, true);
  } finally {
    api.updateNote = original;
  }
  expect(requested).toBe(false);
  expect(options.refs.pendingSavesRef.current.get(target.id)).toEqual(target);
});

test("permanent delete uses the versions shown before confirmation", async () => {
  const first = note({ deletedAt: 1 });
  const second = note({ id: "note-2", deletedAt: 1 });
  const { options } = createOptions(first);
  options.state.view = "trash";
  options.refs.notesRef.current = [first, second];
  options.refs.noteSelectionRef.current.ids = new Set([first.id, second.id]);
  let confirm!: () => void | Promise<void>;
  options.ui.requestConfirm = (request) => {
    confirm = request.onConfirm;
  };
  let actions!: ReturnType<typeof useTrashActions>;
  renderToString(
    createElement(function Harness() {
      actions = useTrashActions(options);
      return null;
    }),
  );
  actions.deleteSelectedNotes();
  options.refs.notesRef.current = [{ ...first, version: 10 }, second];
  const entries: Array<{ id: string; version: number }> = [];
  const original = api.deleteNotes;
  api.deleteNotes = async (notes) => {
    entries.push(...notes);
    return { ok: true, deletedIds: notes.map((item) => item.id) };
  };
  try {
    await confirm();
  } finally {
    api.deleteNotes = original;
  }
  expect(entries).toEqual([
    { id: first.id, version: 7 },
    { id: second.id, version: 7 },
  ]);
});
