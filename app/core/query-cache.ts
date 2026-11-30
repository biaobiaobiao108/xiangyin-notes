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

/** The detail cache owns the server snapshot; local drafts are layered separately. */
export function cacheServerNote(queryClient: QueryClient, userId: string, note: Note) {
  queryClient.setQueryData(queryKeys.notes.detail(userId, note.id), note);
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
  queryClient.setQueryData<Note>(key, (current) => (current ? { ...current, ...patch } : current));
}
