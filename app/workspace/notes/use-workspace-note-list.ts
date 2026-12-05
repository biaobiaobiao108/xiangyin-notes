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
import { invalidateInactiveNoteLists, invalidateNoteLists } from "../../core/query-cache";
import { queryKeys } from "../../core/query-keys";
import {
  errorMessage,
  preserveNewerNoteSummaries,
  shouldKeepActiveNoteInList,
  sortNotes,
  toNoteSummary,
  type NoteUpdatedPosition,
} from "../helpers";
import { semanticSearchPage, useNotesListQuery } from "./notes-query";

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
    const latestNotes = pages.flatMap((page) => page.notes);
    const active = selectedRef.current;
    const latest = preserveNewerNoteSummaries(latestNotes, notesRef.current).filter(
      (note) => !trashOperationsRef.current.has(note.id),
    );
    const injected = new Map<string, NoteSummary>();
    for (const note of searchMode === "semantic" && deferredQuery ? [] : missingDraftNotes) {
      if (shouldKeepActiveNoteInList(note, notebooks, view, deferredQuery, notebookId))
        injected.set(note.id, toNoteSummary(note));
    }
    if (
      !(searchMode === "semantic" && deferredQuery) &&
      active &&
      !latest.some((note) => note.id === active.id) &&
      (isMissingDraft(active.id) ||
        shouldKeepActiveNoteInList(active, notebooks, view, deferredQuery, notebookId))
    )
      injected.set(active.id, toNoteSummary(active));
    const notesToDisplay = [
      ...Array.from(injected.values()).filter(
        (note) => !latest.some((current) => current.id === note.id),
      ),
      ...latest,
    ];
    const orderedNotes = sortNotes(notesToDisplay);
    const total = Math.max(pages[0]?.total ?? 0, orderedNotes.length);
    const lastPage = pages.at(-1);
    const nextCursor = lastPage && "nextCursor" in lastPage ? (lastPage.nextCursor ?? null) : null;
    const boundary = lastPage?.notes.at(-1) ?? null;
    setTotalNotes(total);
    setHasMoreNotes(Boolean(hasNextPage));
    nextNotesCursorRef.current = nextCursor;
    updatedPageBoundaryRef.current = boundary;
    replaceList(orderedNotes);
    const currentSelectedId = selectedIdRef.current;
    const nextSelectedId =
      currentSelectedId && orderedNotes.some((note) => note.id === currentSelectedId)
        ? currentSelectedId
        : (orderedNotes[0]?.id ?? null);
    setSelectedId(nextSelectedId);
    pruneNoteSelectionTo(orderedNotes.map((note) => note.id));
    playPendingListTransition();
  }, [
    deferredQuery,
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

  useEffect(() => {
    if (!isError) return;
    if (error instanceof ApiError && error.status === 401) {
      navigate(`/login${window.location.search}`, { replace: true });
      return;
    }
    notifyError(errorMessage(error, "加载笔记列表失败，请重试"));
  }, [error, isError, navigate, notifyError]);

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

  const reloadNotes = useCallback(() => {
    invalidateInactiveLists();
    void refetch();
  }, [invalidateInactiveLists, refetch]);

  return {
    semanticPending: semanticSearchPage(data?.pages[0])?.pending ?? 0,
    semanticFailed: semanticSearchPage(data?.pages[0])?.failed ?? 0,
    semanticIncomplete: semanticSearchPage(data?.pages[0])?.incomplete ?? false,
    semanticTruncated: semanticSearchPage(data?.pages[0])?.truncated ?? false,
    loadMoreNotes,
    loadMoreError,
    isLoadingMore: isFetchingNextPage,
    reloadNotes,
    invalidateInactiveNoteLists: invalidateInactiveLists,
    invalidateAllNoteLists: invalidateAllLists,
    updatedPageBoundaryRef,
    loadedScope: data ? listScope : null,
    failedScope: isError ? listScope : null,
  };
}
