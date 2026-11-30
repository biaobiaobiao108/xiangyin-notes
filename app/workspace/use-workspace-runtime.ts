import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { NavigateFunction } from "react-router";
import type { Note, NoteSummary, NoteView } from "../../shared/types";
import type { useContextMenu } from "../context-menu";
import type { ThemePreference } from "../theme";
import { noteMetadataSnapshot, toNoteSummary } from "./helpers";
import type { RealtimeRefreshPlan } from "./realtime-refresh";
import type { MobileListContext, MobilePage, useMobileNavigation } from "./use-mobile-navigation";
import type { useNotices } from "./use-notices";
import { useSelectedNoteLoader } from "./use-selected-note-loader";
import { useWorkspaceActions } from "./use-workspace-actions";
import type { useWorkspaceCollectionState } from "./use-workspace-collection-state";
import type { useWorkspaceDialogs } from "./use-workspace-dialogs";
import type { useWorkspaceEditorState } from "./use-workspace-editor-state";
import { useWorkspaceExport } from "./use-workspace-export";
import { useWorkspaceLifecycle } from "./use-workspace-lifecycle";
import { useWorkspaceListChanges } from "./use-workspace-list-changes";
import { useWorkspaceNoteChange } from "./use-workspace-note-change";
import { useWorkspaceNoteCreation } from "./use-workspace-note-creation";
import { useWorkspaceNoteList } from "./use-workspace-note-list";
import { useWorkspaceNoteSync } from "./use-workspace-note-sync";
import type { useWorkspaceNotebookData } from "./use-workspace-notebook-data";
import { useWorkspaceNotebookEditor } from "./use-workspace-notebook-editor";
import type { useWorkspacePanels } from "./use-workspace-panels";
import type { useWorkspacePersistence } from "./use-workspace-persistence";
import type { useWorkspacePreferences } from "./use-workspace-preferences";
import type { useWorkspaceSearchState } from "./use-workspace-search-state";
import type { useWorkspaceSplitState } from "./use-workspace-split-state";
import type { useWorkspaceTaskData } from "./use-workspace-task-data";

const EMPTY_NOTE_LIST: NoteSummary[] = [];

type UseWorkspaceRuntimeOptions = {
  userId: string | null;
  ready: boolean;
  currentUserKey: string;
  initialLinkedNoteId: string | null;
  pendingLinkedNoteRef: MutableRefObject<string | null>;
  navigate: NavigateFunction;
  setThemePreference: (preference: ThemePreference) => void;
  openWorkspaceMenu: ReturnType<typeof useContextMenu>["openMenu"];
  dialogs: ReturnType<typeof useWorkspaceDialogs>;
  panels: ReturnType<typeof useWorkspacePanels>;
  preferences: ReturnType<typeof useWorkspacePreferences>;
  searchState: ReturnType<typeof useWorkspaceSearchState>;
  collection: ReturnType<typeof useWorkspaceCollectionState>;
  taskData: ReturnType<typeof useWorkspaceTaskData>;
  editorState: ReturnType<typeof useWorkspaceEditorState>;
  splitState: ReturnType<typeof useWorkspaceSplitState>;
  notebookData: ReturnType<typeof useWorkspaceNotebookData>;
  notices: ReturnType<typeof useNotices>;
  mobile: ReturnType<typeof useMobileNavigation>;
  persistence: ReturnType<typeof useWorkspacePersistence>;
  toggleViewLayout: () => void;
  navigationIntentRef: MutableRefObject<number>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  mobileRestoreRef: MutableRefObject<(context: MobileListContext, page: MobilePage) => void>;
  cardGridScrollPositionRef: MutableRefObject<Map<string, number>>;
  kanbanReturnRef: MutableRefObject<boolean>;
  realtimeRefreshTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  pendingRealtimeRefreshRef: MutableRefObject<RealtimeRefreshPlan>;
  setNoteReloadToken: Dispatch<SetStateAction<number>>;
};

export function useWorkspaceRuntime({
  userId,
  ready,
  currentUserKey,
  initialLinkedNoteId,
  pendingLinkedNoteRef,
  navigate,
  setThemePreference,
  openWorkspaceMenu,
  dialogs,
  panels,
  preferences,
  searchState,
  collection,
  taskData,
  editorState,
  splitState,
  notebookData,
  notices,
  mobile,
  persistence,
  toggleViewLayout,
  navigationIntentRef,
  searchOriginRef,
  flushEditorDraftRef,
  mobileRestoreRef,
  cardGridScrollPositionRef,
  kanbanReturnRef,
  realtimeRefreshTimerRef,
  pendingRealtimeRefreshRef,
}: UseWorkspaceRuntimeOptions) {
  const { editingNotebook, setEditingNotebook, requestConfirm } = dialogs;
  const { setTasksOpen, setKanbanOpen, setMemosOpen, setCardEditingNoteId } = panels;
  const { focusMode } = preferences;
  const {
    view,
    setView,
    notebookId,
    setNotebookId,
    query,
    setQuery,
    deferredQuery,
    notes,
    notesRef,
    replaceList,
    totalNotes,
    setTotalNotes,
    hasMoreNotes,
    setHasMoreNotes,
    notesReloadToken,
    listTransitionToken,
    playListTransition,
    playPendingListTransition,
    nextNotesCursorRef,
    trashOperationsRef,
    listScope,
    listScopeRef,
    clearNoteSelection,
    pruneNoteSelectionTo,
  } = collection;
  const {
    selectedId,
    setSelectedId,
    selectedIdRef,
    setSelectedNote,
    selectedRef,
    activeNoteIdRef,
    noteLoadRequestRef,
    noteAbortRef,
    noteOpeningRef,
    isNoteLoading,
    setIsNoteLoading,
    setNoteReloadToken,
    setOutlineOpen,
    resetOutline,
    setEditorFocusNoteId,
    selectNote,
  } = editorState;
  const { isMobileViewport, mobilePage, openMobileList, openMobileNote } = mobile;
  const { notifyError, notifyWarning, notifyInfo } = notices;
  const { notebooks, setNotebooks, refreshNotebooks, invalidateNotebookRequests } = notebookData;
  const {
    splitNoteIdRef,
    autoReadingMode,
    setAutoReadingMode,
    closeSplitRef,
    setSplitSelectedNote,
    splitSelectedRef,
    splitNoteOpeningRef,
    setSplitSaveState,
    setSplitNoteReloadToken,
    splitLoadRequestRef,
    splitAbortRef,
    splitMarkdownDirtyNoteRef,
  } = splitState;
  const { editorDrafts, saveQueue, persistRef, isMissingDraft } = persistence;
  const { editorMarkdownDirtyNoteRef, flushActiveEditorDraft } = editorDrafts;
  const {
    setSaveState,
    pendingSavesRef,
    failedSavesRef,
    missingDraftNotes,
    persist,
    flushPendingSaves,
    flushDraftRecoveries,
    hasUnsavedWork,
    markNoteMissing,
    clearPendingForNote,
  } = saveQueue;

  const exportState = useWorkspaceExport({
    selectedRef,
    isNoteLoading,
    flushEditorDraftRef,
    flushPendingSaves,
    hasUnsavedWork,
    notifyWarning,
    notifyError,
  });

  const invalidateCollections = useCallback(() => {
    invalidateNotebookRequests();
  }, [invalidateNotebookRequests]);

  const {
    loadMoreNotes,
    loadMoreError,
    isLoadingMore,
    reloadNotes,
    invalidateInactiveNoteLists,
    invalidateAllNoteLists,
    updatedPageBoundaryRef,
    loadedScope,
    failedScope,
  } = useWorkspaceNoteList({
    userId,
    view,
    notebookId,
    deferredQuery,
    listScope,
    notebooks,
    notesReloadToken,
    pendingTrashCount: collection.pendingTrashCount,
    emptyingTrash: collection.emptyingTrash,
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
  });

  const listStatus =
    deferredQuery !== query
      ? "loading"
      : loadedScope === listScope
        ? "ready"
        : failedScope === listScope
          ? "error"
          : "loading";
  const visibleNotes = listStatus === "ready" ? notes : EMPTY_NOTE_LIST;

  const lifecycle = useWorkspaceLifecycle({
    ready,
    focusMode,
    autoReadingMode,
    isMobileViewport,
    mobilePage,
    isNoteLoading,
    selectedId,
    refreshNotebooks,
    reloadNotes,
    flushDraftRecoveries,
    hasUnsavedWork,
    notifyWarning,
    notifyInfo,
    setOutlineOpen,
    setAutoReadingMode,
    resetOutline,
    selectNote,
    setTasksOpen,
    setKanbanOpen,
    setMemosOpen,
    setView,
    setNotebookId,
    setQuery,
    navigationIntentRef,
    flushEditorDraftRef,
    searchOriginRef,
    mobileRestoreRef,
    noteLoadRequestRef,
    noteAbortRef,
    realtimeRefreshTimerRef,
  });

  const noteList = {
    visibleNotes,
    status: listStatus,
    total: totalNotes,
    hasMore: hasMoreNotes,
    loadMore: loadMoreNotes,
    loadMoreError,
    isLoadingMore,
    reload: reloadNotes,
    invalidateInactiveNoteLists,
    invalidateAllNoteLists,
    scope: listScope,
    transitionToken: listTransitionToken,
  } as const;

  const listChanges = useWorkspaceListChanges({
    notesRef,
    replaceList,
    setTotalNotes,
    activeNoteIdRef,
    selectNote,
    setCardEditingNoteId,
    splitNoteIdRef,
    closeSplitRef,
    listScopeRef,
    listScope,
    nextNotesCursorRef,
    updatedPageBoundaryRef,
    notebooks,
    view,
    deferredQuery,
    notebookId,
    clearNoteSelection,
  });
  const { removeFromList } = listChanges;

  useSelectedNoteLoader({
    userId,
    ready,
    selectedId,
    selectedRef,
    activeNoteIdRef,
    noteLoadRequestRef,
    noteAbortRef,
    noteOpeningRef,
    pendingSavesRef,
    failedSavesRef,
    markNoteMissing,
    trashOperationsRef,
    persistRef,
    flushEditorDraftRef,
    setEditorFocusNoteId,
    setIsNoteLoading,
    setSaveState,
    setSelectedNote,
    setSelectedId,
    setCardEditingNoteId,
    notifyWarning,
    notifyError,
    navigate,
  });

  const onNoteChange = useWorkspaceNoteChange({
    selectedRef,
    notesRef,
    trashOperationsRef,
    replaceList,
    setSelectedNote,
    persist,
  });

  const revealCreatedNote = useCallback(
    (note: Note, target: { view: NoteView; notebookId?: string }) => {
      flushEditorDraftRef.current();
      setMemosOpen(false);
      invalidateCollections();
      invalidateAllNoteLists();
      searchOriginRef.current = null;
      setView(target.view);
      setNotebookId(target.notebookId);
      setQuery("");
      const alreadyInList = notesRef.current.some((currentNote) => currentNote.id === note.id);
      replaceList([
        toNoteSummary(note),
        ...notesRef.current.filter((currentNote) => currentNote.id !== note.id),
      ]);
      if (!alreadyInList) setTotalNotes((value) => value + 1);
      playListTransition();
      setSelectedNote(noteMetadataSnapshot(note));
      setIsNoteLoading(false);
      selectedRef.current = note;
      activeNoteIdRef.current = note.id;
      clearPendingForNote(note.id);
      setEditorFocusNoteId(note.id);
      setSelectedId(note.id);
      setCardEditingNoteId(note.id);
      openMobileNote({ ...target, query: "", noteId: note.id, searchOrigin: null });
    },
    [
      clearPendingForNote,
      activeNoteIdRef,
      flushEditorDraftRef,
      invalidateCollections,
      invalidateAllNoteLists,
      notesRef,
      openMobileNote,
      playListTransition,
      replaceList,
      searchOriginRef,
      setCardEditingNoteId,
      setEditorFocusNoteId,
      setIsNoteLoading,
      setMemosOpen,
      setNotebookId,
      setQuery,
      setSelectedId,
      setSelectedNote,
      setTotalNotes,
      setView,
      selectedRef,
    ],
  );

  const noteCreation = useWorkspaceNoteCreation({
    view,
    notebookId,
    notebooks,
    revealCreatedNote,
    flushEditorDraft: flushActiveEditorDraft,
    refreshNotebooks,
    notifyError,
    navigate,
  });

  const notebookEditor = useWorkspaceNotebookEditor({
    editingNotebook,
    setEditingNotebook,
    setNotebooks,
    selectedRef,
    setSelectedNote,
    setNotebookId,
    setView,
    openMobileList,
  });

  const noteSync = useWorkspaceNoteSync({
    userId,
    ready,
    initialLinkedNoteId,
    pendingLinkedNoteRef,
    selectedRef,
    activeNoteIdRef,
    noteAbortRef,
    noteOpeningRef,
    noteLoadRequestRef,
    splitSelectedRef,
    splitNoteIdRef,
    splitAbortRef,
    splitNoteOpeningRef,
    splitLoadRequestRef,
    pendingSavesRef,
    failedSavesRef,
    editorMarkdownDirtyNoteRef,
    splitMarkdownDirtyNoteRef,
    notesRef,
    replaceList,
    setSelectedNote,
    setSplitSelectedNote,
    setNoteReloadToken,
    setSplitNoteReloadToken,
    setSaveState,
    setSplitSaveState,
    setIsNoteLoading,
    setView,
    setNotebookId,
    setQuery,
    setCardEditingNoteId,
    selectNote,
    openMobileNote,
    closeSplitRef,
    markNoteMissing,
    clearPendingForNote,
    removeFromList,
    invalidateCollections,
    reloadNotes,
    requestConfirm,
    notifyWarning,
    notifyError,
    navigate,
  });

  const actions = useWorkspaceActions({
    userId,
    ready,
    currentUserKey,
    navigate,
    setThemePreference,
    openWorkspaceMenu,
    dialogs,
    panels,
    preferences,
    searchState,
    collection,
    taskData,
    editorState,
    editorDrafts,
    splitState,
    notebookData,
    notices,
    lifecycle,
    saveQueue,
    exportState,
    noteCreation: { ...noteCreation, revealCreatedNote },
    notebookEditor,
    noteSync,
    listChanges,
    toggleViewLayout,
    invalidateCollections,
    reloadNotes,
    invalidateInactiveNoteLists: noteList.invalidateInactiveNoteLists,
    navigationIntentRef,
    searchOriginRef,
    flushEditorDraftRef,
    cardGridScrollPositionRef,
    kanbanReturnRef,
    realtimeRefreshTimerRef,
    pendingRealtimeRefreshRef,
    persistRef,
    mobile,
  });

  return {
    exportState,
    lifecycle,
    noteList,
    onNoteChange,
    noteCreation,
    notebookEditor,
    noteSync,
    ...actions,
  };
}
