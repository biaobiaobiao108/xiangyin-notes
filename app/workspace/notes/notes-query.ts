import { useInfiniteQuery } from "@tanstack/react-query";
import type { NoteSummary, NoteView, SemanticSearchResponse } from "../../../shared/types";
import { api } from "../../api";
import { queryKeys } from "../../core/query-keys";

const SEMANTIC_SEARCH_REFRESH_MS = 4_000;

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

export function semanticSearchPollInterval(page: SemanticSearchResponse | null, updates = 1) {
  if (!page || page.degraded || page.lexicalStatus === "error") return false;
  if (page.failed > 0 || page.truncated) return false;
  if (!page.pending && !page.incomplete) return false;
  return SEMANTIC_SEARCH_REFRESH_MS * 2 ** Math.min(3, Math.max(0, updates - 1));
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
    gcTime: query.trim() ? 60_000 : undefined,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      "nextCursor" in lastPage ? (lastPage.nextCursor ?? undefined) : undefined,
    retry: searchMode === "semantic" && Boolean(query.trim()) ? false : undefined,
    refetchOnWindowFocus: searchMode === "semantic" && Boolean(query.trim()) ? false : undefined,
    refetchInterval: (currentQuery) => {
      if (searchMode !== "semantic" || !query.trim() || view === "trash") return false;
      if (currentQuery.state.status === "error") return false;
      return semanticSearchPollInterval(
        semanticSearchPage(currentQuery.state.data?.pages[0]),
        currentQuery.state.dataUpdateCount,
      );
    },
    enabled: enabled && Boolean(userId),
  });
}
