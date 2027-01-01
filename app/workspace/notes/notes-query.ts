import { useInfiniteQuery } from "@tanstack/react-query";
import type { NoteSummary, NoteView, SemanticSearchResponse } from "../../../shared/types";
import { api, ApiError } from "../../api";
import { queryKeys } from "../../core/query-keys";

const SEMANTIC_SEARCH_REFRESH_MS = 15_000;

type NotesPage =
  | SemanticSearchResponse
  | {
      notes: NoteSummary[];
      total?: number;
      hasMore?: boolean;
      nextCursor?: string;
    };

export function semanticSearchPage(page: unknown): SemanticSearchResponse | null {
  return page && typeof page === "object" && "pending" in page
    ? (page as SemanticSearchResponse)
    : null;
}

export function isSemanticNotConfigured(reason: unknown) {
  return reason instanceof ApiError && reason.code === "SEMANTIC_NOT_CONFIGURED";
}

export function semanticSearchPollInterval(page: SemanticSearchResponse | null) {
  if (!page || page.degraded || page.lexicalStatus === "error") return false;
  // failed 只是终态计数；仍有 pending 时索引还在推进，必须继续刷新。
  if (page.pending > 0) return SEMANTIC_SEARCH_REFRESH_MS;
  if (page.failed > 0 || page.truncated) return false;
  if (!page.pending && !page.incomplete) return false;
  return SEMANTIC_SEARCH_REFRESH_MS;
}

export function useNotesListQuery({
  userId,
  view,
  notebookId,
  query,
  enabled,
  searchMode,
}: {
  userId: string | null;
  view: NoteView;
  notebookId?: string;
  query: string;
  enabled: boolean;
  searchMode: "keyword" | "semantic";
}) {
  return useInfiniteQuery({
    queryKey: queryKeys.notes.list(userId ?? "", { view, notebookId, query, searchMode }),
    queryFn: ({ pageParam, signal }): Promise<NotesPage> =>
      searchMode === "semantic" && query.trim() && view !== "trash"
        ? api.semanticSearch({ view, query, notebookId }, { signal })
        : api.listNotes(
            {
              view,
              query,
              notebookId,
              cursor: pageParam,
              includeTotal: pageParam === undefined,
            },
            { signal },
          ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      "nextCursor" in lastPage ? (lastPage.nextCursor ?? undefined) : undefined,
    retry: searchMode === "semantic" && Boolean(query.trim()) ? false : undefined,
    refetchOnWindowFocus: (currentQuery) => {
      if (searchMode !== "semantic" || !query.trim() || view === "trash") return false;
      return (
        semanticSearchPollInterval(semanticSearchPage(currentQuery.state.data?.pages[0])) !== false
      );
    },
    refetchInterval: (currentQuery) => {
      if (searchMode !== "semantic" || !query.trim() || view === "trash") return false;
      if (currentQuery.state.status === "error") return false;
      return semanticSearchPollInterval(semanticSearchPage(currentQuery.state.data?.pages[0]));
    },
    enabled: enabled && Boolean(userId),
  });
}
