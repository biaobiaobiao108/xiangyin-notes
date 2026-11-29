import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { Note, NoteSummary, Notebook, NoteView } from "../../shared/types";
import { ApiError, api } from "../api";
import {
  errorMessage,
  preserveNewerNoteSummaries,
  shouldKeepActiveNoteInList,
  sortNotes,
  toNoteSummary,
  type NoteUpdatedPosition,
} from "./helpers";

type Ref<T> = { current: T };
type Options = {
  view: NoteView;
  notebookId?: string;
  deferredQuery: string;
  listScope: string;
  notebooks: Notebook[];
  notesReloadToken: number;
  pendingLinkedNoteRef: Ref<string | null>;
  nextNotesCursorRef: Ref<string | null>;
  listRequestRef: Ref<number>;
  listAbortRef: Ref<AbortController | null>;
  listScopeRef: Ref<string>;
  trashOperationsRef: Ref<Set<string>>;
  emptyingTrashRef: Ref<boolean>;
  selectedRef: Ref<Note | null>;
  selectedIdRef: Ref<string | null>;
  isMissingDraft: (noteId: string) => boolean;
  missingDraftNotes: Note[];
  notesRef: Ref<NoteSummary[]>;
  setHasMoreNotes: Dispatch<SetStateAction<boolean>>;
  setTotalNotes: Dispatch<SetStateAction<number>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  setNotesReloadToken: Dispatch<SetStateAction<number>>;
  replaceList: (notes: NoteSummary[]) => void;
  pruneNoteSelectionTo: (ids: string[]) => void;
  playPendingListTransition: () => void;
  notifyError: (message: string) => void;
  navigate: (path: string, options?: { replace?: boolean }) => void;
};

const MAX_CACHED_SCOPES = 20;

type CachedScopeList = {
  notes: NoteSummary[];
  totalNotes: number;
  hasMoreNotes: boolean;
  nextCursor: string | null;
  updatedPageBoundary: NoteUpdatedPosition | null;
};

function writeScopeCache(
  cache: Map<string, CachedScopeList>,
  scope: string,
  entry: CachedScopeList,
) {
  cache.delete(scope);
  cache.set(scope, entry);
  if (cache.size <= MAX_CACHED_SCOPES) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}

export function useWorkspaceNoteList({
  view,
  notebookId,
  deferredQuery,
  listScope,
  notebooks,
  notesReloadToken,
  pendingLinkedNoteRef,
  nextNotesCursorRef,
  listRequestRef,
  listAbortRef,
  listScopeRef,
  trashOperationsRef,
  emptyingTrashRef,
  selectedRef,
  selectedIdRef,
  isMissingDraft,
  missingDraftNotes,
  notesRef,
  setHasMoreNotes,
  setTotalNotes,
  setSelectedId,
  setNotesReloadToken,
  replaceList,
  pruneNoteSelectionTo,
  playPendingListTransition,
  notifyError,
  navigate,
}: Options) {
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const [failedScope, setFailedScope] = useState<string | null>(null);
  const updatedPageBoundaryRef = useRef<NoteUpdatedPosition | null>(null);
  const scopeCacheRef = useRef(new Map<string, CachedScopeList>());

  // Restore previously loaded scope immediately (SWR) so switching notebooks
  // or views does not flash "正在加载笔记…" while revalidating in the background.
  useLayoutEffect(() => {
    if (pendingLinkedNoteRef.current) return;
    const cached = scopeCacheRef.current.get(listScope);
    if (!cached) {
      nextNotesCursorRef.current = null;
      setHasMoreNotes(false);
      return;
    }
    replaceList(cached.notes);
    setLoadedScope(listScope);
    setFailedScope(null);
    setTotalNotes(cached.totalNotes);
    setHasMoreNotes(cached.hasMoreNotes);
    nextNotesCursorRef.current = cached.nextCursor;
    updatedPageBoundaryRef.current = cached.updatedPageBoundary;
    const currentSelectedId = selectedIdRef.current;
    const nextSelectedId =
      currentSelectedId && cached.notes.some((note) => note.id === currentSelectedId)
        ? currentSelectedId
        : (cached.notes[0]?.id ?? null);
    setSelectedId(nextSelectedId);
    pruneNoteSelectionTo(cached.notes.map((note) => note.id));
    playPendingListTransition();
  }, [
    listScope,
    nextNotesCursorRef,
    pendingLinkedNoteRef,
    playPendingListTransition,
    pruneNoteSelectionTo,
    replaceList,
    selectedIdRef,
    setHasMoreNotes,
    setSelectedId,
    setTotalNotes,
  ]);

  const loadNotes = useCallback(async () => {
    // The token is an invalidation key for the surrounding load effect.
    void notesReloadToken;
    if (pendingLinkedNoteRef.current) return;
    setFailedScope(null);
    const requestId = ++listRequestRef.current;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    try {
      const result = await api.listNotes(
        {
          view,
          query: deferredQuery,
          notebookId,
          includeTotal: true,
        },
        { signal: controller.signal },
      );
      if (
        requestId !== listRequestRef.current ||
        listScope !== listScopeRef.current ||
        trashOperationsRef.current.size ||
        emptyingTrashRef.current
      )
        return;
      const active = selectedRef.current;
      const latestNotes = preserveNewerNoteSummaries(result.notes, notesRef.current);
      const injected = new Map<string, NoteSummary>();
      for (const note of missingDraftNotes) {
        if (shouldKeepActiveNoteInList(note, notebooks, view, deferredQuery, notebookId))
          injected.set(note.id, toNoteSummary(note));
      }
      if (
        active &&
        !latestNotes.some((note) => note.id === active.id) &&
        (isMissingDraft(active.id) ||
          shouldKeepActiveNoteInList(active, notebooks, view, deferredQuery, notebookId))
      )
        injected.set(active.id, toNoteSummary(active));
      const notesToDisplay = [
        ...Array.from(injected.values()).filter(
          (note) => !latestNotes.some((latest) => latest.id === note.id),
        ),
        ...latestNotes,
      ];
      const orderedNotes = sortNotes(notesToDisplay);
      const total = Math.max(result.total ?? 0, orderedNotes.length);
      const hasMore = Boolean(result.hasMore);
      const nextCursor = result.nextCursor ?? null;
      const boundary = result.notes.at(-1) ?? null;
      writeScopeCache(scopeCacheRef.current, listScope, {
        notes: orderedNotes,
        totalNotes: total,
        hasMoreNotes: hasMore,
        nextCursor,
        updatedPageBoundary: boundary,
      });
      replaceList(orderedNotes);
      setLoadedScope(listScope);
      setTotalNotes(total);
      setHasMoreNotes(hasMore);
      nextNotesCursorRef.current = nextCursor;
      updatedPageBoundaryRef.current = boundary;
      const currentSelectedId = selectedIdRef.current;
      const nextSelectedId =
        currentSelectedId && orderedNotes.some((note) => note.id === currentSelectedId)
          ? currentSelectedId
          : (orderedNotes[0]?.id ?? null);
      setSelectedId(nextSelectedId);
      pruneNoteSelectionTo(orderedNotes.map((note) => note.id));
      playPendingListTransition();
    } catch (reason) {
      if (controller.signal.aborted || requestId !== listRequestRef.current) return;
      if (reason instanceof Error && reason.name === "AbortError") return;
      if (reason instanceof ApiError && reason.status === 401)
        navigate(`/login${window.location.search}`, { replace: true });
      else {
        setFailedScope(listScope);
        notifyError(errorMessage(reason, "加载笔记列表失败，请重试"));
      }
    } finally {
      if (listAbortRef.current === controller) listAbortRef.current = null;
    }
  }, [
    deferredQuery,
    emptyingTrashRef,
    isMissingDraft,
    listAbortRef,
    listRequestRef,
    listScope,
    listScopeRef,
    missingDraftNotes,
    navigate,
    nextNotesCursorRef,
    notifyError,
    notebookId,
    notebooks,
    notesRef,
    notesReloadToken,
    pendingLinkedNoteRef,
    playPendingListTransition,
    replaceList,
    pruneNoteSelectionTo,
    selectedIdRef,
    selectedRef,
    setHasMoreNotes,
    setSelectedId,
    setTotalNotes,
    trashOperationsRef,
    view,
  ]);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const loadMoreInFlightRef = useRef(false);
  const loadMoreNotes = useCallback(async () => {
    const cursor = nextNotesCursorRef.current;
    if (loadMoreInFlightRef.current || !cursor) return;
    loadMoreInFlightRef.current = true;
    const requestId = listRequestRef.current;
    const scope = listScopeRef.current;
    setIsLoadingMore(true);
    try {
      const result = await api.listNotes({
        view,
        query: deferredQuery,
        notebookId,
        cursor,
        includeTotal: false,
      });
      if (
        requestId !== listRequestRef.current ||
        scope !== listScopeRef.current ||
        trashOperationsRef.current.size ||
        emptyingTrashRef.current
      )
        return;
      const currentList = notesRef.current;
      const existingIds = new Set(currentList.map((note) => note.id));
      const nextNotes = result.notes.filter((note) => !existingIds.has(note.id));
      const merged = [...currentList, ...nextNotes];
      const ordered = sortNotes(merged);
      const total =
        result.total !== undefined
          ? Math.max(result.total, merged.length)
          : Math.max(ordered.length, scopeCacheRef.current.get(scope)?.totalNotes ?? 0);
      const hasMore = Boolean(result.hasMore);
      const nextCursor = result.nextCursor ?? null;
      const boundary = result.notes.at(-1) ?? null;
      writeScopeCache(scopeCacheRef.current, scope, {
        notes: ordered,
        totalNotes: total,
        hasMoreNotes: hasMore,
        nextCursor,
        updatedPageBoundary: boundary,
      });
      replaceList(ordered);
      if (result.total !== undefined) setTotalNotes(total);
      setHasMoreNotes(hasMore);
      nextNotesCursorRef.current = nextCursor;
      updatedPageBoundaryRef.current = boundary;
    } catch {
      if (requestId !== listRequestRef.current || scope !== listScopeRef.current) return;
      notifyError("加载更多笔记失败，请重试");
    } finally {
      loadMoreInFlightRef.current = false;
      setIsLoadingMore(false);
    }
  }, [
    deferredQuery,
    emptyingTrashRef,
    listRequestRef,
    listScopeRef,
    nextNotesCursorRef,
    notebookId,
    notesRef,
    notifyError,
    replaceList,
    setHasMoreNotes,
    setTotalNotes,
    trashOperationsRef,
    view,
  ]);
  const reloadNotes = useCallback(
    () => setNotesReloadToken((value) => value + 1),
    [setNotesReloadToken],
  );
  return {
    loadNotes,
    loadMoreNotes,
    isLoadingMore,
    reloadNotes,
    updatedPageBoundaryRef,
    loadedScope,
    failedScope,
  };
}
