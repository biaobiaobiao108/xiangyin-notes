import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  cacheServerNote,
  fetchServerNoteSnapshot,
  invalidateInactiveNoteLists,
  keepNewestServerNote,
  patchCachedServerNote,
  readCachedServerNote,
} from "../app/core/query-cache";
import { queryKeys } from "../app/core/query-keys";
import { applyNoteDraft } from "../app/services/note-save-model";
import { canAutoLoadMore } from "../app/workspace/load-more";
import {
  accumulateRealtimeRefresh,
  emptyRealtimeRefreshPlan,
} from "../app/workspace/realtime-refresh";
import type { Note } from "../shared/types";
import type { NoteDraft } from "../app/workspace/helpers";

const note: Note = {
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

const draft: NoteDraft = {
  id: note.id,
  version: note.version,
  title: "本地草稿标题",
  contentMarkdown: "本地草稿正文",
  notebookId: note.notebookId,
  isFavorite: note.isFavorite,
  deletedAt: note.deletedAt,
};

describe("post-refactor query cache ownership", () => {
  test("invalidates note list caches for views that are not current", () => {
    const client = new QueryClient();
    const currentKey = queryKeys.notes.list("user-1", { view: "all", query: "" });
    const otherKey = queryKeys.notes.list("user-1", { view: "trash", query: "" });
    const detailKey = queryKeys.notes.detail("user-1", note.id);
    client.setQueryData(currentKey, { pages: [], pageParams: [undefined] });
    client.setQueryData(otherKey, { pages: [], pageParams: [undefined] });
    client.setQueryData(detailKey, note);

    invalidateInactiveNoteLists(client, "user-1", currentKey);

    expect(client.getQueryState(currentKey)?.isInvalidated).toBe(false);
    expect(client.getQueryState(otherKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(detailKey)?.isInvalidated).toBe(false);
  });

  test("keeps server snapshots in the detail cache while drafts overlay only at display time", () => {
    const client = new QueryClient();
    cacheServerNote(client, "user-1", note);

    const display = applyNoteDraft(note, draft);
    expect(display.contentMarkdown).toBe(draft.contentMarkdown);
    expect(display.updatedAt).toBe(note.updatedAt);
    expect(note.contentMarkdown).toBe("服务器正文");
    expect(readCachedServerNote(client, "user-1", note.id)).toEqual(note);

    patchCachedServerNote(client, "user-1", note.id, { notebookName: "新名称", isFavorite: true });
    expect(readCachedServerNote(client, "user-1", note.id)).toEqual({
      ...note,
      notebookName: "新名称",
      isFavorite: true,
    });
  });

  test("does not let an older saved snapshot replace a newer detail cache entry", () => {
    const client = new QueryClient();
    cacheServerNote(client, "user-1", note);
    cacheServerNote(client, "user-1", {
      ...note,
      version: note.version - 1,
      contentMarkdown: "较早的服务器正文",
    });
    patchCachedServerNote(client, "user-1", note.id, {
      version: note.version - 1,
      contentMarkdown: "较早的补丁正文",
    });

    expect(readCachedServerNote(client, "user-1", note.id)).toEqual(note);
    expect(keepNewestServerNote(note, { ...note, version: 1 })).toBe(note);
  });

  test("keeps a newer detail snapshot when a slower fetch settles after a save", async () => {
    const client = new QueryClient();
    const older = {
      ...note,
      version: note.version - 1,
      contentMarkdown: "较早的服务器正文",
    };
    let resolveFetch!: (value: Note) => void;
    const pending = fetchServerNoteSnapshot(
      client,
      "user-1",
      note.id,
      () =>
        new Promise<Note>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    await Promise.resolve();
    cacheServerNote(client, "user-1", note);
    resolveFetch(older);

    expect(await pending).toEqual(note);
    expect(readCachedServerNote(client, "user-1", note.id)).toEqual(note);
  });

  test("marks task and kanban caches for realtime note changes even when panels are closed", () => {
    const plan = accumulateRealtimeRefresh(emptyRealtimeRefreshPlan(), {
      type: "workspace.changed",
      revision: 1,
      resource: "notes",
      noteId: note.id,
    });
    expect(plan.tasks).toBe(true);
    expect(plan.kanban).toBe(true);
  });

  test("stops automatic pagination retries after a load-more failure", () => {
    expect(canAutoLoadMore({ hasMore: true, isLoadingMore: false, loadMoreError: null })).toBe(
      true,
    );
    expect(
      canAutoLoadMore({
        hasMore: true,
        isLoadingMore: false,
        loadMoreError: "加载更多笔记失败，请重试",
      }),
    ).toBe(false);
    expect(canAutoLoadMore({ hasMore: false, isLoadingMore: false, loadMoreError: null })).toBe(
      false,
    );
  });
});
