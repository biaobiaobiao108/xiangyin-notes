import { expect, test } from "bun:test";
import { api } from "../app/api";
import {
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
      saveImmediately: async () => undefined,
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
