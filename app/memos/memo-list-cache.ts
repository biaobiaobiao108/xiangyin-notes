import type { Memo } from "../../shared/types";
import { ApiError } from "../api";

export function memoErrorMessage(reason: unknown, fallback: string) {
  return reason instanceof ApiError && reason.message ? reason.message : fallback;
}

export function memoConflictCurrent(reason: unknown): Memo | null {
  if (!(reason instanceof ApiError) || reason.code !== "VERSION_CONFLICT") return null;
  const error = reason.details?.error as { current?: unknown } | undefined;
  const current = error?.current as Partial<Memo> | null | undefined;
  if (
    !current ||
    typeof current.id !== "string" ||
    typeof current.contentMarkdown !== "string" ||
    !Number.isSafeInteger(current.version) ||
    !Array.isArray(current.tags) ||
    typeof current.createdAt !== "number" ||
    typeof current.updatedAt !== "number"
  )
    return null;
  return current as Memo;
}

export function invalidateMemoListRequest(
  requestRef: { current: number },
  abortRef: { current: AbortController | null },
) {
  abortRef.current?.abort();
  abortRef.current = null;
  requestRef.current += 1;
}

export function mergeMemoPagePreservingLoadedItems(current: Memo[], firstPage: Memo[]) {
  const merged = new Map(current.map((memo) => [memo.id, memo]));
  for (const memo of firstPage) merged.set(memo.id, memo);
  return [...merged.values()].sort(
    (left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id),
  );
}

export function reconcileMemoListRefresh(
  current: Memo[],
  firstPage: Memo[],
  currentCursor: string | null,
  freshCursor: string | null,
  preserveLoadedPages: boolean,
) {
  if (!preserveLoadedPages || current.length <= firstPage.length)
    return { memos: firstPage, nextCursor: freshCursor };
  return {
    memos: mergeMemoPagePreservingLoadedItems(current, firstPage),
    nextCursor: currentCursor,
  };
}

const MAX_CACHED_MEMO_SCOPES = 20;

export type CachedMemoScope = {
  memos: Memo[];
  nextCursor: string | null;
};

export function writeMemoScopeCache(
  cache: Map<string, CachedMemoScope>,
  scope: string,
  entry: CachedMemoScope,
) {
  cache.delete(scope);
  cache.set(scope, entry);
  if (cache.size <= MAX_CACHED_MEMO_SCOPES) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}
