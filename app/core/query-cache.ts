import { hashKey, type InfiniteData, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { Note, NoteSummary, NoteView } from "../../shared/types";
import { queryKeys } from "./query-keys";

function sameQueryKey(left: QueryKey, right: QueryKey) {
  return hashKey(left) === hashKey(right);
}

/** Mark note lists outside the mounted scope stale; they refetch on next mount. */
export function invalidateInactiveNoteLists(
  queryClient: QueryClient,
  userId: string | null,
  currentKey?: QueryKey,
) {
  if (!userId) return Promise.resolve();
  return queryClient.invalidateQueries({
    queryKey: queryKeys.notes.listPrefix(userId),
    refetchType: "none",
    predicate: currentKey ? (query) => !sameQueryKey(query.queryKey, currentKey) : undefined,
  });
}

/** Mark every note list stale without refetching; used after writes that change summaries. */
export function invalidateNoteLists(queryClient: QueryClient, userId: string | null) {
  if (!userId) return Promise.resolve();
  return queryClient.invalidateQueries({
    queryKey: queryKeys.notes.listPrefix(userId),
    refetchType: "none",
  });
}

/** Keep the detail cache on the newest server snapshot even if a stale request settles late. */
export function keepNewestServerNote(current: Note | undefined, incoming: Note): Note {
  return current && current.id === incoming.id && current.version > incoming.version
    ? current
    : incoming;
}

/** The detail cache owns the server snapshot; local drafts are layered separately. */
export function cacheServerNote(queryClient: QueryClient, userId: string, note: Note) {
  queryClient.setQueryData<Note>(queryKeys.notes.detail(userId, note.id), (current) =>
    keepNewestServerNote(current, note),
  );
}

/** Read through the detail cache without letting a slow response replace a newer save. */
export function fetchServerNoteSnapshot(
  queryClient: QueryClient,
  userId: string,
  noteId: string,
  fetchNote: (signal?: AbortSignal) => Promise<Note>,
  signal?: AbortSignal,
) {
  return queryClient
    .fetchQuery({
      queryKey: queryKeys.notes.detail(userId, noteId),
      queryFn: () => fetchNote(signal),
      staleTime: 0,
      gcTime: 60_000,
      structuralSharing: (current, incoming) =>
        keepNewestServerNote(current as Note | undefined, incoming as Note),
    })
    .then((fetched) =>
      keepNewestServerNote(readCachedServerNote(queryClient, userId, noteId), fetched),
    );
}

export function readCachedServerNote(
  queryClient: QueryClient,
  userId: string,
  noteId: string,
): Note | undefined {
  return queryClient.getQueryData<Note>(queryKeys.notes.detail(userId, noteId));
}

export function patchCachedServerNote(
  queryClient: QueryClient,
  userId: string,
  noteId: string,
  patch: Partial<Note>,
) {
  const key = queryKeys.notes.detail(userId, noteId);
  queryClient.setQueryData<Note>(key, (current) => {
    if (!current) return current;
    if (typeof patch.version === "number" && patch.version < current.version) return current;
    return { ...current, ...patch };
  });
}

type NoteListCachePage = {
  notes: NoteSummary[];
  total?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
};
type NoteListCache = InfiniteData<NoteListCachePage>;

function noteListView(queryKey: QueryKey): NoteView | null {
  const scope = queryKey[3];
  if (!scope || typeof scope !== "object" || !("view" in scope)) return null;
  const view = scope.view;
  return view === "all" || view === "inbox" || view === "favorites" || view === "trash"
    ? view
    : null;
}

export function removeNotesFromListCachePages<Page extends NoteListCachePage, PageParam = unknown>(
  data: InfiniteData<Page, PageParam> | undefined,
  noteIds: ReadonlySet<string>,
): InfiniteData<Page, PageParam> | undefined {
  if (!data?.pages.length || !noteIds.size) return data;
  const removed = new Set(
    data.pages.flatMap((page) =>
      page.notes.filter((note) => noteIds.has(note.id)).map((n) => n.id),
    ),
  );
  if (!removed.size) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      notes: page.notes.filter((note) => !removed.has(note.id)),
      total: typeof page.total === "number" ? Math.max(0, page.total - removed.size) : page.total,
    })),
  };
}

export function removeNotesFromNoteListCaches(
  queryClient: QueryClient,
  userId: string | null,
  noteIds: readonly string[],
  view?: NoteView,
) {
  if (!userId || !noteIds.length) return;
  const removed = new Set(noteIds);
  const filters = {
    queryKey: queryKeys.notes.listPrefix(userId),
    predicate: (query: { queryKey: QueryKey }) => !view || noteListView(query.queryKey) === view,
  };
  void queryClient.cancelQueries(filters);
  queryClient.setQueriesData<NoteListCache>(filters, (data) =>
    removeNotesFromListCachePages(data, removed),
  );
}

export function clearNoteListCachePages<Page extends NoteListCachePage, PageParam = unknown>(
  data: InfiniteData<Page, PageParam> | undefined,
): InfiniteData<Page, PageParam> | undefined {
  if (!data?.pages.length) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      notes: [],
      ...(typeof page.total === "number" ? { total: 0 } : {}),
      ...("hasMore" in page ? { hasMore: false } : {}),
      ...("nextCursor" in page ? { nextCursor: null } : {}),
    })),
  };
}

/** Clear every cached list for one view after a server mutation invalidates all its rows. */
export function clearNoteListCachesForView(
  queryClient: QueryClient,
  userId: string | null,
  view: NoteView,
) {
  if (!userId) return;
  const predicate = (query: { queryKey: QueryKey }) => noteListView(query.queryKey) === view;
  void queryClient.cancelQueries({ queryKey: queryKeys.notes.listPrefix(userId), predicate });
  queryClient.setQueriesData<NoteListCache>(
    { queryKey: queryKeys.notes.listPrefix(userId), predicate },
    clearNoteListCachePages,
  );
}
