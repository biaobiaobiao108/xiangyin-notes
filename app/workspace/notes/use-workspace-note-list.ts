import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Note, NoteSummary, Notebook, NoteView } from "../../../shared/types";
import { ApiError } from "../../api";
import {
  clearNoteListCachesForView,
  invalidateInactiveNoteLists,
  invalidateNoteLists,
  removeNotesFromNoteListCaches,
} from "../../core/query-cache";
import { queryKeys } from "../../core/query-keys";
import { errorMessage, type NoteUpdatedPosition, semanticSearchNotice } from "../helpers";
import { buildNoteListSnapshot } from "./note-list-snapshot";
import { isSemanticNotConfigured, semanticSearchPage, useNotesListQuery } from "./notes-query";

type Ref<T> = { current: T };

type Options = {
  userId: string | null;
  view: NoteView;
  notebookId?: string;
  deferredQuery: string;
  searchMode: "keyword" | "semantic";
  listScope: string;
  notebooks: Notebook[];
  notesReloadToken: number;
  pendingTrashCount: number;
  emptyingTrash: boolean;
  pendingLinkedNoteRef: Ref<string | null>;
  nextNotesCursorRef: Ref<string | null>;
  trashOperationsRef: Ref<Set<string>>;
  selectedRef: Ref<Note | null>;
  activeNoteIdRef: Ref<string | null>;
  selectedIdRef: Ref<string | null>;
  isMissingDraft: (noteId: string) => boolean;
  missingDraftNotes: Note[];
  notesRef: Ref<NoteSummary[]>;
  setHasMoreNotes: Dispatch<SetStateAction<boolean>>;
  setTotalNotes: Dispatch<SetStateAction<number>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  replaceList: (notes: NoteSummary[]) => void;
  pruneNoteSelectionTo: (ids: string[]) => void;
  playPendingListTransition: () => void;
  notifyError: (message: string) => void;
  navigate: (path: string, options?: { replace?: boolean }) => void;
};

export function useWorkspaceNoteList({
  userId,
  view,
  notebookId,
  deferredQuery,
  searchMode,
  listScope,
  notebooks,
  notesReloadToken,
  pendingTrashCount,
  emptyingTrash,
  pendingLinkedNoteRef,
  nextNotesCursorRef,
  trashOperationsRef,
  selectedRef,
  activeNoteIdRef,
  selectedIdRef,
  isMissingDraft,
  missingDraftNotes,
  notesRef,
  setHasMoreNotes,
  setTotalNotes,
  setSelectedId,
  replaceList,
  pruneNoteSelectionTo,
  playPendingListTransition,
  notifyError,
  navigate,
}: Options) {
  const queryClient = useQueryClient();
  const listKey = useMemo(
    () =>
      queryKeys.notes.list(userId ?? "", { view, notebookId, query: deferredQuery, searchMode }),
    [deferredQuery, notebookId, userId, view, searchMode],
  );
  const query = useNotesListQuery({
    userId,
    view,
    notebookId,
    query: deferredQuery,
    searchMode,
    enabled: !pendingLinkedNoteRef.current,
  });
  const {
    data,
    error,
    fetchNextPage,
    hasNextPage,
    isError,
    isFetchNextPageError,
    isFetchingNextPage,
    refetch,
  } = query;
  const updatedPageBoundaryRef = useRef<NoteUpdatedPosition | null>(null);
  const handledReloadTokenRef = useRef(0);
  const [loadMoreErrorState, setLoadMoreErrorState] = useState<string | null>(null);
  const loadMoreError = isFetchNextPageError ? "加载更多笔记失败，请重试" : loadMoreErrorState;

  useEffect(() => {
    setLoadMoreErrorState(null);
  }, [listKey]);

  useLayoutEffect(() => {
    if (pendingLinkedNoteRef.current || emptyingTrash) return;
    const pages = data?.pages;
    if (!pages?.length) return;
    const snapshot = buildNoteListSnapshot({
      pages,
      currentNotes: notesRef.current,
      excludedNoteIds: trashOperationsRef.current,
      missingDraftNotes,
      active: selectedRef.current,
      activeNoteId: activeNoteIdRef.current,
      selectedId: selectedIdRef.current,
      notebooks,
      view,
      query: deferredQuery,
      notebookId,
      searchMode,
      hasNextPage,
      isMissingDraft,
    });
    setTotalNotes(snapshot.total);
    setHasMoreNotes(snapshot.hasMore);
    nextNotesCursorRef.current = snapshot.nextCursor;
    updatedPageBoundaryRef.current = snapshot.boundary;
    replaceList(snapshot.notes);
    setSelectedId(snapshot.selectedId);
    pruneNoteSelectionTo(snapshot.notes.map((note) => note.id));
    playPendingListTransition();
  }, [
    deferredQuery,
    activeNoteIdRef,
    searchMode,
    emptyingTrash,
    isMissingDraft,
    listScope,
    missingDraftNotes,
    navigate,
    nextNotesCursorRef,
    notebookId,
    notebooks,
    notesRef,
    pendingLinkedNoteRef,
    pendingTrashCount,
    playPendingListTransition,
    pruneNoteSelectionTo,
    data,
    hasNextPage,
    replaceList,
    selectedIdRef,
    selectedRef,
    setHasMoreNotes,
    setSelectedId,
    setTotalNotes,
    trashOperationsRef,
    view,
  ]);

  useEffect(() => {
    if (notesReloadToken === handledReloadTokenRef.current) return;
    handledReloadTokenRef.current = notesReloadToken;
    void invalidateInactiveNoteLists(queryClient, userId, listKey);
    void refetch();
  }, [listKey, notesReloadToken, queryClient, refetch, userId]);

  const semanticConfigError = searchMode === "semantic" && isSemanticNotConfigured(error);

  useEffect(() => {
    if (!isError) return;
    if (error instanceof ApiError && error.status === 401) {
      navigate(`/login${window.location.search}`, { replace: true });
      return;
    }
    if (semanticConfigError) return;
    notifyError(errorMessage(error, "加载笔记列表失败，请重试"));
  }, [error, isError, navigate, notifyError, semanticConfigError]);

  const loadMoreNotes = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return;
    setLoadMoreErrorState(null);
    try {
      await fetchNextPage();
    } catch {
      setLoadMoreErrorState("加载更多笔记失败，请重试");
      notifyError("加载更多笔记失败，请重试");
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, notifyError]);

  const invalidateInactiveLists = useCallback(() => {
    void invalidateInactiveNoteLists(queryClient, userId, listKey);
  }, [listKey, queryClient, userId]);

  const invalidateAllLists = useCallback(() => {
    void invalidateNoteLists(queryClient, userId);
  }, [queryClient, userId]);

  const removeNotesFromCaches = useCallback(
    (noteIds: readonly string[], cacheView?: NoteView) => {
      removeNotesFromNoteListCaches(queryClient, userId, noteIds, cacheView);
    },
    [queryClient, userId],
  );

  const clearTrashNoteListCaches = useCallback(() => {
    clearNoteListCachesForView(queryClient, userId, "trash");
  }, [queryClient, userId]);

  const reloadNotes = useCallback(() => {
    invalidateInactiveLists();
    void refetch();
  }, [invalidateInactiveLists, refetch]);

  const semanticPage = semanticSearchPage(data?.pages[0]);
  const semanticNotice = useMemo(() => semanticSearchNotice(semanticPage), [semanticPage]);

  return {
    semanticNotice,
    semanticConfigError,
    loadMoreNotes,
    loadMoreError,
    isLoadingMore: isFetchingNextPage,
    reloadNotes,
    removeNotesFromCaches,
    clearTrashNoteListCaches,
    invalidateInactiveNoteLists: invalidateInactiveLists,
    invalidateAllNoteLists: invalidateAllLists,
    updatedPageBoundaryRef,
    loadedScope: data ? listScope : null,
    failedScope: isError ? listScope : null,
  };
}
