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
}: {
  userId: string | null;
  view: NoteView;
  notebookId?: string;
  query: string;
  enabled: boolean;
}) {
  return useInfiniteQuery({
    queryKey: queryKeys.notes.list(userId ?? "", { view, notebookId, query }),
    queryFn: ({ pageParam, signal }) =>
      api.listNotes(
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
    enabled: enabled && Boolean(userId),
  });
}
