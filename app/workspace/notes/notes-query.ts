import { useInfiniteQuery } from "@tanstack/react-query";
import type { NoteView } from "../../../shared/types";
import { api } from "../../api";
import { queryKeys } from "../../core/query-keys";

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
    queryFn: ({ pageParam, signal }) =>
      searchMode === "semantic" && query.trim() && view !== "trash"
        ? api.semanticSearch({ view, query, notebookId }, { signal })
        : api.listNotes(
            {
              view,
              query,
              notebookId,
              cursor: pageParam,
              includeTotal: true,
            },
            { signal },
          ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    retry: searchMode === "semantic" && Boolean(query.trim()) ? false : undefined,
    refetchOnWindowFocus: searchMode === "semantic" && Boolean(query.trim()) ? false : undefined,
    enabled: enabled && Boolean(userId),
  });
}
