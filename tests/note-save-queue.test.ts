import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, api } from "../app/api";
import { NoteSaveEngine } from "../app/services/note-save-engine";
import { useNoteSaveQueue } from "../app/workspace/drafts/use-note-save-queue";
import { latestSelectedNoteSnapshot } from "../app/workspace/notes/note-session";
import { toNoteSummary } from "../app/workspace/helpers";
import { noteMatchesDraft } from "../app/workspace/drafts/draft-recovery";
import type { Note, NoteSummary, TaskSummary } from "../shared/types";

const original: Note = {
  id: "note-1",
  title: "测试笔记",
  contentMarkdown: "已保存正文",
  preview: "已保存正文",
  tags: [],
  thumbnail: null,
  notebookId: "work",
  notebookName: "工作",
  isFavorite: false,
  deletedAt: null,
  version: 1,
  createdAt: 1,
  updatedAt: 1,
};

let queue: NoteSaveEngine;
let selectedRef: { current: Note | null };
let notesRef: { current: NoteSummary[] };
let splitSelectedRef: { current: Note | null };
let splitNoteIdRef: { current: string | null };
let stored: Note;
let cachedNotes: Note[];
let toasts: string[];
let recoveryWrite: boolean | Promise<boolean> | void;
let update: ReturnType<typeof spyOn<typeof api, "updateNote">>;
let get: ReturnType<typeof spyOn<typeof api, "getNote">>;
let queryClient: QueryClient;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  queryClient = new QueryClient();
  cachedNotes = [];
  toasts = [];
  recoveryWrite = undefined;
  stored = { ...original };
  selectedRef = { current: { ...original } };
  notesRef = { current: [toNoteSummary(original)] };
  splitSelectedRef = { current: null };
  splitNoteIdRef = { current: null };
  update = spyOn(api, "updateNote").mockImplementation(async (_id, payload) => {
    if (payload.version !== stored.version) throw new ApiError(409, "VERSION_CONFLICT", "版本冲突");
    stored = { ...stored, ...payload, version: stored.version + 1 };
    return { note: toNoteSummary(stored) };
  });
  get = spyOn(api, "getNote").mockImplementation(async () => ({ note: { ...stored } }));
  const activeNoteIdRef = { current: original.id };
  queue = new NoteSaveEngine({
    userId: "owner",
    api,
    storage: {
      listMissing: () => [],
      write: () => recoveryWrite,
      clear: () => undefined,
      rememberMissing: () => undefined,
      matchesDraft: noteMatchesDraft,
    },
    host: {
      getSelectedNote: () => selectedRef.current,
      setSelectedNote: (note) => {
        selectedRef.current = note;
      },
      getActiveNoteId: () => activeNoteIdRef.current,
      getNoteOpening: () => null,
      getNotes: () => notesRef.current,
      replaceList: (notes) => {
        notesRef.current = notes;
      },
      getTrashOperations: () => new Set(),
      flushEditorDraft: () => undefined,
      setToast: (message) => {
        toasts.push(message);
      },
      getSplitSelectedNote: () => splitSelectedRef.current,
      setSplitSelectedNote: (note) => {
        splitSelectedRef.current = note;
      },
      getSplitNoteId: () => splitNoteIdRef.current,
      getSplitNoteOpening: () => null,
      cacheNote: (note) => {
        cachedNotes.push(note);
      },
    },
  });
});

afterEach(() => {
  for (const id of new Set([original.id, ...queue.pendingSaves.keys()]))
    queue.clearPendingForNote(id);
  queue.dispose();
  update.mockRestore();
  get.mockRestore();
});

describe("favorite operations and the save queue", () => {
  test("publishes saving before the request and saved after the local snapshots update", async () => {
    const events: Array<{ state: string; requests: number; selectedVersion: number }> = [];
    queue.subscribe(() => {
      events.push({
        state: queue.getSnapshot().saveState,
        requests: update.mock.calls.length,
        selectedVersion: selectedRef.current?.version ?? 0,
      });
    });

    queue.persist({ ...original, contentMarkdown: "事件顺序" }, ["contentMarkdown"]);
    await queue.runSave(original.id);

    const transitions = events.filter(
      (event, index) => index === 0 || event.state !== events[index - 1]?.state,
    );
    expect(transitions).toEqual([
      { state: "saving", requests: 0, selectedVersion: 1 },
      { state: "saved", requests: 1, selectedVersion: 2 },
    ]);
  });

  test("publishes missing only after the failed draft remains recoverable", async () => {
    const missing = new ApiError(404, "NOTE_NOT_FOUND", "笔记不存在");
    update.mockRejectedValueOnce(missing);
    const states: string[] = [];
    queue.subscribe(() => {
      const state = queue.getSnapshot().saveState;
      if (state !== states.at(-1)) states.push(state);
    });

    queue.persist({ ...original, contentMarkdown: "删除后的草稿" }, ["contentMarkdown"]);
    await expect(queue.runSave(original.id)).rejects.toBe(missing);

    expect(states).toEqual(["saving", "missing"]);
    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe("删除后的草稿");
    expect(queue.hasUnsavedWork()).toBe(true);
  });

  test("keeps the latest draft and stops remote retries when its note was permanently deleted", async () => {
    const missing = new ApiError(404, "NOTE_NOT_FOUND", "笔记不存在");
    update.mockRejectedValueOnce(missing);
    queue.persist({ ...original, contentMarkdown: "第一版草稿" }, ["contentMarkdown"]);
    await expect(queue.runSave(original.id)).rejects.toBe(missing);
    queue.persist({ ...original, contentMarkdown: "更新的草稿" }, ["contentMarkdown"]);
    queue.saveNoteNow();
    await queue.retryFailedSaves();
    await expect(queue.runSave(original.id)).rejects.toBe(missing);
    expect(update).toHaveBeenCalledTimes(1);
    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe("更新的草稿");
  });

  test("preserves a draft when a remote deletion overtakes its in-flight save response", async () => {
    const response = deferred<{ note: NoteSummary }>();
    update.mockImplementationOnce(() => response.promise);
    const draft = { ...original, contentMarkdown: "尚未转存的草稿" };
    queue.persist(draft, ["contentMarkdown"]);
    const saving = queue.runSave(original.id);
    const missing = new ApiError(404, "NOTE_NOT_FOUND", "笔记不存在");
    queue.markNoteMissing(original.id, missing);
    response.resolve({ note: toNoteSummary({ ...draft, version: 2 }) });
    await expect(saving).rejects.toBe(missing);
    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe(draft.contentMarkdown);
  });

  test("keeps a completed save when an older split load finishes afterwards", async () => {
    splitNoteIdRef.current = original.id;
    selectedRef.current = null;
    const draft = { ...original, contentMarkdown: "分栏加载时保存的正文" };
    queue.persist(draft, ["contentMarkdown"]);
    await queue.runSave(original.id);

    expect(queue.pendingSaves.has(original.id)).toBe(false);
    const loaded = latestSelectedNoteSnapshot(original, splitSelectedRef.current);
    expect(loaded.contentMarkdown).toBe(draft.contentMarkdown);
    expect(loaded.version).toBe(2);
  });

  test("does not replace the split snapshot after its target changes", async () => {
    splitNoteIdRef.current = "another-note";
    splitSelectedRef.current = { ...original, id: "another-note" };
    queue.persist({ ...original, contentMarkdown: "后台保存" }, ["contentMarkdown"]);
    await queue.runSave(original.id);
    expect(splitSelectedRef.current.id).toBe("another-note");
  });

  test("returns the persisted version after flushing a pending draft", async () => {
    queue.persist({ ...original, contentMarkdown: "删除前保存的正文" }, ["contentMarkdown"]);

    await expect(queue.runSave(original.id)).resolves.toBe(2);
    await expect(queue.runSave(original.id)).resolves.toBeUndefined();
  });

  test("confirms a save whose response was lost before sending newer edits", async () => {
    update.mockImplementationOnce(async (_id, payload) => {
      stored = { ...stored, ...payload, version: 2 };
      throw new TypeError("网络连接中断");
    });
    const first = { ...original, contentMarkdown: "已提交的版本" };
    queue.persist(first, ["contentMarkdown"]);
    await expect(queue.runSave(original.id)).rejects.toThrow("网络连接中断");

    const next = { ...first, contentMarkdown: "断线后继续编辑" };
    queue.persist(next, ["contentMarkdown"]);
    update.mockRejectedValueOnce(
      new ApiError(409, "VERSION_CONFLICT", "版本冲突", { error: { current: stored } }),
    );
    await queue.retryFailedSaves();

    expect(update.mock.calls.map(([, payload]) => payload)).toEqual([
      { version: 1, contentMarkdown: first.contentMarkdown },
      { version: 1, contentMarkdown: first.contentMarkdown },
      { version: 2, contentMarkdown: next.contentMarkdown },
    ]);
    expect(selectedRef.current).toMatchObject({
      version: 3,
      contentMarkdown: next.contentMarkdown,
    });
    expect(queue.hasUnsavedWork()).toBe(false);
  });

  test("preserves the latest draft when the server changed after a response was lost", async () => {
    update.mockRejectedValueOnce(new TypeError("网络连接中断"));
    const draft = { ...original, contentMarkdown: "本地编辑" };
    queue.persist(draft, ["contentMarkdown"]);
    await expect(queue.runSave(original.id)).rejects.toThrow("网络连接中断");

    const current = { ...draft, version: 2, contentMarkdown: "远端编辑" };
    update.mockRejectedValueOnce(
      new ApiError(409, "VERSION_CONFLICT", "版本冲突", { error: { current } }),
    );
    await queue.retryFailedSaves();

    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe(draft.contentMarkdown);
    expect(queue.failedSaves.get(original.id)).toMatchObject({
      code: "VERSION_CONFLICT",
    });
  });

  test("recovering an older draft never replays its trash state", async () => {
    queue.persist({ ...original, deletedAt: 123, contentMarkdown: "恢复的正文" });
    await queue.runSave(original.id);
    expect(update.mock.calls[0]?.[1]).not.toHaveProperty("deleted");
    expect(stored.contentMarkdown).toBe("恢复的正文");
  });

  test("split favorite keeps the editor version when the remote body changed", async () => {
    selectedRef.current = null;
    splitSelectedRef.current = original;
    splitNoteIdRef.current = original.id;
    stored = { ...original, version: 2, contentMarkdown: "远端修改" };
    await expect(queue.saveFavorite(original.id, true)).rejects.toMatchObject({
      code: "VERSION_CONFLICT",
    });
    expect(get).not.toHaveBeenCalled();
    expect(update.mock.calls[0]?.[1]).toEqual({ version: 1, isFavorite: true });
    expect(splitSelectedRef.current.version).toBe(1);
    expect(stored.contentMarkdown).toBe("远端修改");
  });

  test("saves an unsaved body together with a card favorite", async () => {
    const draft = { ...original, contentMarkdown: "未保存的正文" };
    selectedRef.current = draft;
    queue.persist(draft, ["contentMarkdown"]);

    await queue.saveFavorite(original.id, true);

    expect(stored.contentMarkdown).toBe(draft.contentMarkdown);
    expect(stored.isFavorite).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[1]).toEqual({
      version: 1,
      contentMarkdown: draft.contentMarkdown,
      isFavorite: true,
    });
    expect(selectedRef.current?.version).toBe(2);
    expect(queue.hasUnsavedWork()).toBe(false);
  });

  test("serializes a favorite behind an in-flight body save and keeps newer edits", async () => {
    const response = deferred<{ note: NoteSummary }>();
    update.mockImplementationOnce(async (_id, payload) => {
      stored = { ...stored, ...payload, version: stored.version + 1 };
      return response.promise;
    });
    const draft = { ...original, contentMarkdown: "第一次编辑" };
    queue.persist(draft, ["contentMarkdown"]);
    const saving = queue.runSave(original.id);
    const favoriting = queue.saveFavorite(original.id, true);
    const next = { ...draft, contentMarkdown: "保存期间的新编辑", isFavorite: true };
    queue.persist(next, ["contentMarkdown"]);
    response.resolve({ note: toNoteSummary(stored) });

    await Promise.all([saving, favoriting]);

    expect(stored.contentMarkdown).toBe(next.contentMarkdown);
    expect(stored.isFavorite).toBe(true);
    expect(update.mock.calls.map((call) => call[1].version)).toEqual([1, 2]);
    expect(queue.hasUnsavedWork()).toBe(false);
  });

  test("caches only the server snapshot while newer edits remain pending", async () => {
    const second = deferred<{ note: NoteSummary }>();
    update.mockImplementationOnce(async (_id, payload) => {
      stored = { ...stored, ...payload, version: stored.version + 1 };
      return { note: toNoteSummary(stored) };
    });
    update.mockImplementationOnce(() => second.promise);

    const first = { ...original, contentMarkdown: "第一次编辑" };
    queue.persist(first, ["contentMarkdown"]);
    const saving = queue.runSave(original.id);
    queue.persist({ ...first, contentMarkdown: "第二次编辑" }, ["contentMarkdown"]);
    for (let index = 0; index < 8 && update.mock.calls.length < 2; index += 1)
      await Promise.resolve();

    expect(cachedNotes).toHaveLength(1);
    expect(cachedNotes[0]?.contentMarkdown).toBe("第一次编辑");
    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe("第二次编辑");

    stored = { ...stored, contentMarkdown: "第二次编辑", version: stored.version + 1 };
    second.resolve({ note: toNoteSummary(stored) });
    await saving;
    expect(cachedNotes.at(-1)?.contentMarkdown).toBe("第二次编辑");
  });

  test("uses a draft that arrives while an inactive card note is loading", async () => {
    selectedRef.current = null;
    const response = deferred<{ note: Note }>();
    get.mockImplementationOnce(() => response.promise);
    const favoriting = queue.saveFavorite(original.id, true);
    const draft = { ...original, contentMarkdown: "加载期间的新编辑" };
    queue.persist(draft, ["contentMarkdown"]);
    response.resolve({ note: { ...original } });

    await favoriting;

    expect(stored.contentMarkdown).toBe(draft.contentMarkdown);
    expect(stored.isFavorite).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
  });

  test("keeps a draft when the favorite save encounters a genuine remote conflict", async () => {
    const draft = { ...original, contentMarkdown: "本地草稿" };
    queue.persist(draft, ["contentMarkdown"]);
    stored = { ...stored, contentMarkdown: "远端正文", version: 2 };

    await expect(queue.saveFavorite(original.id, true)).rejects.toMatchObject({
      code: "VERSION_CONFLICT",
    });

    expect(stored.contentMarkdown).toBe("远端正文");
    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe("本地草稿");
    expect(queue.hasUnsavedWork()).toBe(true);
  });
});

describe("task toggles and the save queue", () => {
  const task: TaskSummary = {
    noteId: original.id,
    noteTitle: original.title,
    notebookId: original.notebookId,
    notebookName: original.notebookName,
    version: original.version,
    text: "核对清单",
    done: false,
    ordinal: 0,
    depth: 0,
  };
  const originalMarkdown = "原文\n\n- [ ] 核对清单";

  test("waits for the toggle and saves intervening edits with the checked marker", async () => {
    const response = deferred<{ note: Note }>();
    const toggle = spyOn(api, "toggleTask").mockReturnValue(response.promise);
    try {
      selectedRef.current = { ...original, contentMarkdown: originalMarkdown };
      const toggling = queue.toggleNoteTask(task);
      const draft = { ...selectedRef.current, contentMarkdown: `${originalMarkdown}\n\n新增正文` };
      selectedRef.current = draft;
      queue.persist(draft, ["contentMarkdown"]);
      const saving = queue.runSave(task.noteId);
      expect(update).not.toHaveBeenCalled();

      stored = { ...original, version: 2, contentMarkdown: "原文\n\n- [x] 核对清单" };
      response.resolve({ note: stored });
      await expect(toggling).resolves.toBe(2);
      await expect(saving).resolves.toBe(3);
      expect(update).toHaveBeenCalledWith(
        task.noteId,
        { version: 2, contentMarkdown: "原文\n\n- [x] 核对清单\n\n新增正文" },
        { keepalive: false, response: "summary" },
      );
      expect(selectedRef.current?.contentMarkdown).toBe(stored.contentMarkdown);
    } finally {
      toggle.mockRestore();
    }
  });

  test("keeps the local draft when the task itself was edited during the toggle", async () => {
    const response = deferred<{ note: Note }>();
    const toggle = spyOn(api, "toggleTask").mockReturnValue(response.promise);
    try {
      selectedRef.current = { ...original, contentMarkdown: originalMarkdown };
      const toggling = queue.toggleNoteTask(task);
      const draft = { ...selectedRef.current, contentMarkdown: "原文\n\n- [ ] 新的任务文字" };
      selectedRef.current = draft;
      queue.persist(draft, ["contentMarkdown"]);

      stored = { ...original, version: 2, contentMarkdown: "原文\n\n- [x] 核对清单" };
      response.resolve({ note: stored });
      await expect(toggling).resolves.toBe(2);
      expect(queue.failedSaves.get(task.noteId)).toMatchObject({
        code: "VERSION_CONFLICT",
      });
      expect(queue.pendingSaves.get(task.noteId)?.contentMarkdown).toBe(draft.contentMarkdown);
      expect(selectedRef.current).toBe(draft);
      expect(update).not.toHaveBeenCalled();
    } finally {
      toggle.mockRestore();
    }
  });
});

describe("deleting a notebook while editing notes", () => {
  const inbox = {
    id: "inbox",
    name: "收件箱",
    isSystem: true,
    count: 0,
    color: "#000000",
    icon: "folder",
    updatedAt: 1,
  };

  let remove: ReturnType<typeof spyOn<typeof api, "deleteNotebook">>;
  beforeEach(() => {
    remove = spyOn(api, "deleteNotebook").mockResolvedValue({ ok: true });
  });
  afterEach(() => remove.mockRestore());

  test("saves all drafts in a notebook without dropping drafts from other notebooks", async () => {
    queue.persist({ ...original, contentMarkdown: "删除笔记本前的编辑" }, ["contentMarkdown"]);
    queue.persist({ ...original, id: "note-2", notebookId: "other", contentMarkdown: "其他草稿" }, [
      "contentMarkdown",
    ]);

    await queue.deleteNotebookAndMoveNotes("work", 1, inbox);

    expect(stored.contentMarkdown).toBe("删除笔记本前的编辑");
    expect(queue.pendingSaves.has(original.id)).toBe(false);
    expect(queue.pendingSaves.get("note-2")?.contentMarkdown).toBe("其他草稿");
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("rejects notebook deletion preparation if a draft could not be saved", async () => {
    queue.persist({ ...original, contentMarkdown: "不能丢失的草稿" }, ["contentMarkdown"]);
    update.mockRejectedValueOnce(new Error("offline"));

    await expect(queue.deleteNotebookAndMoveNotes("work", 1, inbox)).rejects.toThrow("offline");
    expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe("不能丢失的草稿");
    expect(remove).not.toHaveBeenCalled();
  });

  test("queues edits made during deletion and keeps the split editor on the moved version", async () => {
    const split = { ...original, id: "split-1" };
    splitSelectedRef.current = split;
    splitNoteIdRef.current = split.id;
    stored = split;
    const started = deferred<void>();
    const response = deferred<Awaited<ReturnType<typeof api.deleteNotebook>>>();
    remove.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });

    const deleting = queue.deleteNotebookAndMoveNotes("work", 2, inbox);
    await started.promise;
    expect(remove).toHaveBeenCalledWith("work", 2, [original.id, split.id]);
    const draft = { ...split, contentMarkdown: "删除笔记本时在分屏中输入" };
    splitSelectedRef.current = draft;
    queue.persist(draft, ["contentMarkdown"]);
    const saving = queue.runSave(split.id);
    expect(update).not.toHaveBeenCalled();

    stored = { ...split, notebookId: inbox.id, notebookName: inbox.name, version: 2 };
    response.resolve({
      ok: true,
      movedNotes: [original.id, split.id].map((id) => ({ id, previousVersion: 1, version: 2 })),
    });

    await deleting;
    await expect(saving).resolves.toBe(3);
    expect(selectedRef.current).toMatchObject({ notebookId: inbox.id, version: 2 });
    expect(splitSelectedRef.current).toMatchObject({
      notebookId: inbox.id,
      version: 3,
      contentMarkdown: draft.contentMarkdown,
    });
    expect(update.mock.calls[0]?.[1].version).toBe(2);
  });

  test("leaves a stale draft on its original version if the server moved a newer note", async () => {
    const started = deferred<void>();
    const response = deferred<Awaited<ReturnType<typeof api.deleteNotebook>>>();
    remove.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const deleting = queue.deleteNotebookAndMoveNotes("work", 1, inbox);
    await started.promise;
    queue.persist({ ...original, contentMarkdown: "待保留草稿" }, ["contentMarkdown"]);

    response.resolve({
      ok: true,
      movedNotes: [{ id: original.id, previousVersion: 2, version: 3 }],
    });
    await deleting;
    expect(queue.pendingSaves.get(original.id)).toMatchObject({
      version: 1,
      contentMarkdown: "待保留草稿",
    });
  });
});

describe("split editor save queue integration", () => {
  test("updates splitSelectedRef and setSplitSelectedNote when split note is saved", async () => {
    let splitQueue!: ReturnType<typeof useNoteSaveQueue>;
    const splitNote: Note = { ...original, id: "split-1", title: "分屏笔记", version: 1 };
    const splitSelectedRef = { current: { ...splitNote } };
    let splitSelectedUpdated: Note | null = null;
    let splitSaveState = "idle";

    renderToString(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(function SplitHarness() {
          splitQueue = useNoteSaveQueue({
            userId: "owner",
            selectedRef,
            notesRef,
            activeNoteIdRef: { current: original.id },
            trashOperationsRef: { current: new Set() },
            flushEditorDraftRef: { current: () => undefined },
            replaceList: (notes) => {
              notesRef.current = notes;
            },
            setSelectedNote: () => {},
            setToast: () => {},
            splitSelectedRef,
            splitNoteIdRef: { current: splitNote.id },
            setSplitSelectedNote: (note) => {
              splitSelectedUpdated = note;
            },
            setSplitSaveState: (state) => {
              splitSaveState = state;
            },
          });
          return null;
        }),
      ),
    );

    let splitStored = { ...splitNote };
    update.mockImplementationOnce(async (_id, payload) => {
      splitStored = { ...splitStored, ...payload, version: splitStored.version + 1 };
      return { note: toNoteSummary(splitStored) };
    });

    splitQueue.persist({ ...splitNote, contentMarkdown: "分屏编辑后的正文" }, ["contentMarkdown"]);
    expect(splitSaveState).toBe("saving");
    await splitQueue.runSave("split-1");
    expect(splitSaveState).toBe("saved");
    expect(splitSelectedRef.current.contentMarkdown).toBe("分屏编辑后的正文");
    expect((splitSelectedUpdated as Note | null)?.contentMarkdown).toBe("分屏编辑后的正文");
    splitQueue.clearPendingForNote("split-1");
  });
});

describe("moving notes between notebooks", () => {
  test("updates both open editors and the list with the confirmed notebook and version", async () => {
    splitNoteIdRef.current = original.id;
    splitSelectedRef.current = { ...original };
    expect(await queue.moveNoteToNotebook(original.id, "inbox")).toBe(true);

    for (const note of [selectedRef.current, splitSelectedRef.current, notesRef.current[0]]) {
      expect(note?.notebookId).toBe("inbox");
      expect(note?.version).toBe(2);
    }
    expect(selectedRef.current?.contentMarkdown).toBe(original.contentMarkdown);
    expect(await queue.moveNoteToNotebook(original.id, "inbox")).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("saves edits made during a move using the confirmed version", async () => {
    const started = deferred<void>();
    const response = deferred<{ note: NoteSummary }>();
    update.mockImplementationOnce(async () => {
      started.resolve();
      return response.promise;
    });

    const moving = queue.moveNoteToNotebook(original.id, "inbox");
    await started.promise;
    const draft = { ...original, title: "编辑中的标题", contentMarkdown: "移动时输入的正文" };
    queue.persist(draft, ["title", "contentMarkdown"]);
    const saving = queue.runSave(original.id);
    stored = { ...original, notebookId: "inbox", notebookName: "收件箱", version: 2 };
    response.resolve({ note: toNoteSummary(stored) });

    await moving;
    await saving;
    expect(stored).toMatchObject({
      notebookId: "inbox",
      title: draft.title,
      contentMarkdown: draft.contentMarkdown,
      version: 3,
    });
  });

  test("leaves local notebook and version intact if the move is rejected", async () => {
    stored.version += 1;
    await expect(queue.moveNoteToNotebook(original.id, "inbox")).rejects.toThrow("版本冲突");
    expect(selectedRef.current).toEqual(original);
    expect(notesRef.current).toEqual([toNoteSummary(original)]);
    expect(queue.pendingSaves.size).toBe(0);
  });
});

describe("offline draft protection and recovery retry", () => {
  test("does not send requests while offline and retries once back online", async () => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { ...(previousDescriptor?.value ?? {}), onLine: false },
    });
    try {
      const draft = { ...original, contentMarkdown: "离线编辑的正文" };
      queue.persist(draft, ["contentMarkdown"]);
      await expect(queue.runSave(original.id)).rejects.toThrow("网络已断开");
      expect(update).toHaveBeenCalledTimes(0);
      expect(queue.pendingSaves.get(original.id)?.contentMarkdown).toBe("离线编辑的正文");

      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { ...(previousDescriptor?.value ?? {}), onLine: true },
      });
      expect(await queue.retryFailedSaves()).toBe(1);
      expect(update).toHaveBeenCalledTimes(1);
      expect(stored.contentMarkdown).toBe("离线编辑的正文");
      expect(stored.version).toBe(2);
    } finally {
      if (previousDescriptor) Object.defineProperty(globalThis, "navigator", previousDescriptor);
      else Reflect.deleteProperty(globalThis, "navigator");
    }
  });

  test("never auto-retries version conflict saves on online recovery", async () => {
    stored.version += 1;
    queue.persist({ ...original, contentMarkdown: "冲突正文" }, ["contentMarkdown"]);
    await expect(queue.runSave(original.id)).rejects.toThrow("版本冲突");
    expect(update).toHaveBeenCalledTimes(1);
    expect(await queue.retryFailedSaves()).toBe(0);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("local recovery copy failures", () => {
  test("warns once when the recovery copy cannot be written", () => {
    recoveryWrite = false;
    queue.persist({ ...original, contentMarkdown: "无法写入恢复副本的正文" }, ["contentMarkdown"]);
    queue.flushDraftRecoveries();
    queue.flushDraftRecoveries();

    expect(toasts.filter((message) => message.includes("草稿恢复副本"))).toHaveLength(1);
  });

  test("warns when the asynchronous recovery write reports a failure", async () => {
    recoveryWrite = Promise.resolve(false);
    queue.persist({ ...original, contentMarkdown: "IndexedDB 写入失败的正文" }, [
      "contentMarkdown",
    ]);
    queue.flushDraftRecoveries();
    await Promise.resolve();

    expect(toasts.filter((message) => message.includes("草稿恢复副本"))).toHaveLength(1);
  });
});
