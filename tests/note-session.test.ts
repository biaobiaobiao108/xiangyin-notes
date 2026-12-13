import { describe, expect, mock, test } from "bun:test";
import { ApiError } from "../app/api";
import {
  loadNoteSession,
  latestSelectedNoteSnapshot,
  needsEditorReloadAfterLoad,
} from "../app/workspace/notes/note-session";
import type { Note } from "../shared/types";
import type { NoteDraft } from "../app/workspace/helpers";

const serverNote: Note = {
  id: "note-1",
  title: "服务器标题",
  contentMarkdown: "服务器正文",
  preview: "服务器正文",
  tags: [],
  thumbnail: null,
  notebookId: "book-1",
  notebookName: "笔记本",
  isFavorite: false,
  deletedAt: null,
  version: 3,
  createdAt: 1,
  updatedAt: 2,
};

function draft(patch: Partial<NoteDraft> = {}): NoteDraft {
  return {
    id: serverNote.id,
    version: serverNote.version,
    title: serverNote.title,
    contentMarkdown: "本地草稿",
    notebookId: serverNote.notebookId,
    isFavorite: serverNote.isFavorite,
    deletedAt: serverNote.deletedAt,
    ...patch,
  };
}

describe("shared note session loading", () => {
  test("recovers a matching draft and keeps the server snapshot separate", async () => {
    const recovered = draft();
    const pendingSaves = new Map<string, NoteDraft>();
    const failedSaves = new Map<string, unknown>();
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => null,
      pendingAtStart: undefined,
      fetchServerNote: async () => serverNote,
      pendingSaves,
      failedSaves,
      trashOperations: new Set(),
      isCurrent: () => true,
      readRecovery: async () => ({ draft: recovered, otherDraft: false }),
    });

    expect(result.kind).toBe("loaded");
    if (result.kind !== "loaded") return;
    expect(result.serverNote).toEqual(serverNote);
    expect(result.display.contentMarkdown).toBe("本地草稿");
    expect(result.display.version).toBe(serverNote.version);
    expect(pendingSaves.get(serverNote.id)).toEqual(recovered);
    expect(failedSaves.size).toBe(0);
    expect(result.recovery).toEqual({ conflict: false, otherDraft: false });
    expect(result.retryDraft).toEqual(recovered);
  });

  test("keeps an older recovered draft and marks a version conflict", async () => {
    const recovered = draft({ version: 2, contentMarkdown: "旧版本草稿" });
    const pendingSaves = new Map<string, NoteDraft>();
    const failedSaves = new Map<string, unknown>();
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => null,
      pendingAtStart: undefined,
      fetchServerNote: async () => serverNote,
      pendingSaves,
      failedSaves,
      trashOperations: new Set(),
      isCurrent: () => true,
      readRecovery: async () => ({ draft: recovered, otherDraft: true }),
    });

    expect(result.kind).toBe("loaded");
    if (result.kind !== "loaded") return;
    expect(result.display.version).toBe(2);
    expect(result.display.contentMarkdown).toBe("旧版本草稿");
    expect(result.recovery).toEqual({ conflict: true, otherDraft: true });
    expect(result.retryDraft).toBeNull();
    expect(failedSaves.get(serverNote.id)).toBeInstanceOf(ApiError);
  });

  test("does not read recovery when a pending draft already exists", async () => {
    const pending = draft({ contentMarkdown: "已有草稿" });
    const readRecovery = mock(async () => null);
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => null,
      pendingAtStart: pending,
      fetchServerNote: async () => serverNote,
      pendingSaves: new Map([[serverNote.id, pending]]),
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => true,
      readRecovery,
    });

    expect(result.kind).toBe("loaded");
    if (result.kind !== "loaded") return;
    expect(result.display.contentMarkdown).toBe("已有草稿");
    expect(readRecovery).not.toHaveBeenCalled();
  });

  test("keeps a newer local snapshot from a save completed during the request", async () => {
    const current = { ...serverNote, version: 4, contentMarkdown: "刚保存的正文" };
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => current,
      pendingAtStart: undefined,
      fetchServerNote: async () => serverNote,
      pendingSaves: new Map(),
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => true,
    });

    expect(result.kind).toBe("loaded");
    if (result.kind !== "loaded") return;
    expect(result.display).toBe(current);
  });

  test("checks the local snapshot again after asynchronous recovery", async () => {
    let current: Note | null = null;
    const saved = { ...serverNote, version: 4, contentMarkdown: "恢复期间保存的正文" };
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => current,
      pendingAtStart: undefined,
      fetchServerNote: async () => serverNote,
      pendingSaves: new Map(),
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => true,
      readRecovery: async () => {
        current = saved;
        return null;
      },
    });

    expect(result.kind).toBe("loaded");
    if (result.kind !== "loaded") return;
    expect(result.display).toBe(saved);
  });

  test("restores a missing note draft without inventing a server snapshot", async () => {
    const missing = new ApiError(404, "NOTE_NOT_FOUND", "笔记不存在");
    const recovered = { ...serverNote, contentMarkdown: "缺失笔记草稿" };
    const pendingSaves = new Map<string, NoteDraft>();
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => null,
      pendingAtStart: undefined,
      fetchServerNote: async () => {
        throw missing;
      },
      pendingSaves,
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => true,
      readRecovery: async () => null,
      readMissingDraft: async () => recovered,
    });

    expect(result).toEqual({ kind: "missing", note: recovered, reason: missing });
    expect(pendingSaves.get(serverNote.id)?.contentMarkdown).toBe("缺失笔记草稿");
  });

  test("drops recovery results when the request becomes stale", async () => {
    let current = true;
    const pendingSaves = new Map<string, NoteDraft>();
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => null,
      pendingAtStart: undefined,
      fetchServerNote: async () => serverNote,
      pendingSaves,
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => current,
      readRecovery: async () => {
        current = false;
        return { draft: draft(), otherDraft: false };
      },
    });

    expect(result).toEqual({ kind: "stale" });
    expect(pendingSaves.size).toBe(0);
  });

  test("discard recovery clears pending work and uses the raw server version", async () => {
    const clearPending = mock(() => {});
    const pending = draft({ contentMarkdown: "待丢弃草稿" });
    const current = { ...serverNote, version: 4, contentMarkdown: "较新的本地状态" };
    const result = await loadNoteSession({
      userId: "user-1",
      noteId: serverNote.id,
      getCurrent: () => current,
      pendingAtStart: pending,
      discardRecovery: true,
      fetchServerNote: async () => serverNote,
      pendingSaves: new Map([[serverNote.id, pending]]),
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => true,
      clearPending,
    });

    expect(result.kind).toBe("loaded");
    if (result.kind !== "loaded") return;
    expect(clearPending).toHaveBeenCalledWith(serverNote.id);
    expect(result.display).toBe(serverNote);
    expect(result.retryDraft).toBeNull();
  });

  test("keeps only same-note snapshots at an equal or newer version", () => {
    const remote = { ...serverNote, version: 2 };
    expect(latestSelectedNoteSnapshot(remote, serverNote)).toBe(serverNote);
    expect(latestSelectedNoteSnapshot(remote, { ...remote, id: "other", version: 3 })).toBe(remote);
    expect(latestSelectedNoteSnapshot(remote, null)).toBe(remote);
    const local = { ...remote, contentMarkdown: "同版本本地状态" };
    expect(latestSelectedNoteSnapshot(remote, local)).toBe(local);
  });

  test("reloads the mounted editor only when recovery replaces visible content", () => {
    const loaded = {
      kind: "loaded" as const,
      serverNote,
      display: serverNote,
      recovery: null,
      retryDraft: null,
    };
    expect(needsEditorReloadAfterLoad(loaded)).toBe(false);
    expect(
      needsEditorReloadAfterLoad({
        ...loaded,
        recovery: { conflict: false, otherDraft: false },
      }),
    ).toBe(true);
    expect(
      needsEditorReloadAfterLoad({
        kind: "missing",
        note: serverNote,
        reason: new ApiError(404, "NOTE_NOT_FOUND", "笔记不存在"),
      }),
    ).toBe(true);
    expect(needsEditorReloadAfterLoad({ kind: "stale" })).toBe(false);
  });

  test("reloads a mounted editor when a network refresh replaces cached body content", () => {
    const cached = { ...serverNote, version: 2, contentMarkdown: "缓存中的旧正文" };
    const loaded = {
      kind: "loaded" as const,
      serverNote,
      display: serverNote,
      recovery: null,
      retryDraft: null,
    };
    expect(needsEditorReloadAfterLoad(loaded, cached)).toBe(true);
    expect(needsEditorReloadAfterLoad(loaded, serverNote)).toBe(false);
    expect(
      needsEditorReloadAfterLoad(loaded, {
        ...serverNote,
        version: serverNote.version - 1,
        contentMarkdown: serverNote.contentMarkdown,
      }),
    ).toBe(false);
  });

  test("uses the same reload decision when discarding a recovery copy", () => {
    const loaded = {
      kind: "loaded" as const,
      serverNote,
      display: serverNote,
      recovery: null,
      retryDraft: null,
    };
    expect(needsEditorReloadAfterLoad(loaded, serverNote, true)).toBe(true);
    expect(needsEditorReloadAfterLoad(loaded, serverNote, false)).toBe(false);
  });
});

for (const scenario of ["offline", "5xx", "404", "switch", "edit"]) {
  test("conflict reload preserves recovery on " + scenario, async () => {
    const pending = draft();
    const pendingSaves = new Map([[serverNote.id, pending]]);
    const clearPending = mock(() => {});
    let current = true;
    const loading = loadNoteSession({
      userId: "u",
      noteId: serverNote.id,
      getCurrent: () => serverNote,
      pendingAtStart: pending,
      discardRecovery: true,
      pendingSaves,
      failedSaves: new Map(),
      trashOperations: new Set(),
      isCurrent: () => current,
      clearPending,
      readMissingDraft: async (_, __, saved) => (saved ? { ...serverNote, ...saved } : null),
      fetchServerNote: async () => {
        expect(clearPending).not.toHaveBeenCalled();
        if (scenario === "offline") throw new TypeError("offline");
        if (scenario === "5xx") throw new ApiError(503, "UNAVAILABLE", "503");
        if (scenario === "404") throw new ApiError(404, "NOTE_NOT_FOUND", "404");
        if (scenario === "switch") current = false;
        if (scenario === "edit")
          pendingSaves.set(serverNote.id, draft({ contentMarkdown: "新内容" }));
        return serverNote;
      },
    });
    if (scenario === "offline" || scenario === "5xx")
      await expect(loading).rejects.toThrow(scenario === "offline" ? "offline" : "503");
    else expect((await loading).kind).toBe(scenario === "404" ? "missing" : "stale");
    expect(clearPending).not.toHaveBeenCalled();
    expect(pendingSaves.get(serverNote.id)?.contentMarkdown).toBe(
      scenario === "edit" ? "新内容" : pending.contentMarkdown,
    );
  });
}
