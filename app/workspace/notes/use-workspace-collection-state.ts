import { useCallback, useDeferredValue, useRef, useState } from "react";
import type { NoteSummary, NoteView } from "../../../shared/types";
import { effectiveNoteSearchMode } from "../../core/query-keys";
import { useNoteSelection } from "./use-note-selection";

export function useWorkspaceCollectionState() {
  const [view, setView] = useState<NoteView>("all");
  const [notebookId, setNotebookId] = useState<string>();
  const [query, setQueryState] = useState("");
  const [queryDraft, setQueryDraft] = useState("");
  const [searchMode, setSearchModeState] = useState<"keyword" | "semantic">("keyword");
  const setSearchMode = useCallback((mode: "keyword" | "semantic") => {
    setSearchModeState(mode);
    setQueryState("");
    setQueryDraft("");
  }, []);
  const deferredKeywordQuery = useDeferredValue(query);
  const deferredQuery = searchMode === "semantic" ? query : deferredKeywordQuery;
  const setQuery = useCallback((next: string) => {
    setQueryDraft(next);
    setQueryState(next);
  }, []);

  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const notesRef = useRef<NoteSummary[]>([]);
  const replaceList = useCallback((next: NoteSummary[]) => {
    notesRef.current = next;
    setNotes(next);
  }, []);
  const [totalNotes, setTotalNotes] = useState(0);
  const [hasMoreNotes, setHasMoreNotes] = useState(false);
  const [notesReloadToken, setNotesReloadToken] = useState(0);
  const searchActiveRef = useRef(false);
  searchActiveRef.current = Boolean(deferredQuery.trim());
  const handleSearchableFieldsSaved = useCallback(() => {
    if (searchActiveRef.current) setNotesReloadToken((value) => value + 1);
  }, []);

  const [listTransitionToken, setListTransitionToken] = useState(0);
  const listTransitionIntentRef = useRef(0);
  const listTransitionConsumedRef = useRef(0);
  const playListTransition = useCallback(() => {
    listTransitionConsumedRef.current = listTransitionIntentRef.current;
    setListTransitionToken((value) => value + 1);
  }, []);
  const requestListTransition = useCallback(() => {
    listTransitionIntentRef.current += 1;
  }, []);
  const playPendingListTransition = useCallback(() => {
    if (listTransitionIntentRef.current === listTransitionConsumedRef.current) return;
    playListTransition();
  }, [playListTransition]);

  const nextNotesCursorRef = useRef<string | null>(null);
  const trashOperationsRef = useRef(new Set<string>());
  const [pendingTrashCount, setPendingTrashCount] = useState(0);
  const emptyingTrashRef = useRef(false);
  const [emptyingTrash, setEmptyingTrash] = useState(false);

  const requestedListScope = JSON.stringify([
    view,
    notebookId,
    query,
    effectiveNoteSearchMode({ view, query, searchMode }),
  ]);
  const listScope =
    query === deferredQuery
      ? requestedListScope
      : JSON.stringify([
          view,
          notebookId,
          deferredQuery,
          effectiveNoteSearchMode({ view, query: deferredQuery, searchMode }),
        ]);
  const listScopeRef = useRef(listScope);
  if (listScopeRef.current !== listScope) nextNotesCursorRef.current = null;
  listScopeRef.current = listScope;

  const {
    selectedNoteIds,
    noteSelectionRef,
    clearNoteSelection,
    setNoteSelectionAnchor,
    toggleNoteSelection,
    pruneNoteSelectionTo,
  } = useNoteSelection(requestedListScope);

  return {
    view,
    setView,
    notebookId,
    setNotebookId,
    query,
    setQuery,
    queryDraft,
    setQueryDraft,
    searchMode,
    setSearchMode,
    deferredQuery,
    notes,
    notesRef,
    replaceList,
    totalNotes,
    setTotalNotes,
    hasMoreNotes,
    setHasMoreNotes,
    notesReloadToken,
    setNotesReloadToken,
    handleSearchableFieldsSaved,
    listTransitionToken,
    playListTransition,
    requestListTransition,
    playPendingListTransition,
    nextNotesCursorRef,
    trashOperationsRef,
    pendingTrashCount,
    setPendingTrashCount,
    emptyingTrashRef,
    emptyingTrash,
    setEmptyingTrash,
    requestedListScope,
    listScope,
    listScopeRef,
    selectedNoteIds,
    noteSelectionRef,
    clearNoteSelection,
    setNoteSelectionAnchor,
    toggleNoteSelection,
    pruneNoteSelectionTo,
  };
}
