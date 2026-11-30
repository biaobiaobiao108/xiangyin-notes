import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { Note } from "../../shared/types";
import { queryKeys } from "./query-keys";

function sameQueryKey(left: QueryKey, right: QueryKey) {
  return hashKey(left) === hashKey(right);
}

/**
 * Mark every note list that is not the mounted scope as stale.
 *
 * The current list keeps its own request/transition lifecycle; inactive scopes
 * only need to refetch the next time they are mounted.
 */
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

/**
 * Read the note detail through the query cache without letting a slower
 * response replace a newer snapshot written by a completed save.
 */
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
