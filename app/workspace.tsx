import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useContextMenu } from "./context-menu";
import { type Note, type NoteSummary, type NoteView, type User } from "../shared/types";
import { noteMetadataSnapshot, toNoteSummary } from "./workspace/helpers";
import { isMissingNoteError, useNoteSaveQueue } from "./workspace/use-note-save-queue";
import { emptyRealtimeRefreshPlan, type RealtimeRefreshPlan } from "./workspace/realtime-refresh";
import { useWorkspaceShortcuts } from "./workspace/use-workspace-shortcuts";
import { useTrashActions } from "./workspace/use-trash-actions";
import {
  useMobileNavigation,
  type MobileListContext,
  type MobilePage,
} from "./workspace/use-mobile-navigation";
import { useNotices } from "./workspace/use-notices";
import { useThemePreference } from "./theme";
import { useWorkspacePreferences } from "./workspace/use-workspace-preferences";
import { useWorkspaceTaskData } from "./workspace/use-workspace-task-data";
import { useWorkspaceKanbanData } from "./workspace/use-workspace-kanban-data";
import { useWorkspaceNotebookData } from "./workspace/use-workspace-notebook-data";
import { useWorkspaceExport } from "./workspace/use-workspace-export";
import { useWorkspaceSession } from "./workspace/use-workspace-session";
import { useWorkspaceNoteCreation } from "./workspace/use-workspace-note-creation";
import { useWorkspaceWikiLinks } from "./workspace/use-workspace-wiki-links";
import { useSelectedNoteLoader } from "./workspace/use-selected-note-loader";
import { useWorkspaceListChanges } from "./workspace/use-workspace-list-changes";
import { useWorkspaceRealtimeRefresh } from "./workspace/use-workspace-realtime-refresh";
import { useWorkspaceSearch } from "./workspace/use-workspace-search";
import { useWorkspaceNotebookEditor } from "./workspace/use-workspace-notebook-editor";
import { useWorkspaceNavigation } from "./workspace/use-workspace-navigation";
import { useWorkspaceTaskActions } from "./workspace/use-workspace-task-actions";
import { useWorkspaceSplit } from "./workspace/use-workspace-split";
import { useWorkspaceNoteList } from "./workspace/use-workspace-note-list";
import { useWorkspaceNoteChange } from "./workspace/use-workspace-note-change";
import { useWorkspaceNoteSync } from "./workspace/use-workspace-note-sync";
import { useWorkspaceCollectionActions } from "./workspace/use-workspace-collection-actions";
import { useWorkspaceLifecycle } from "./workspace/use-workspace-lifecycle";
import { useWorkspaceUiActions } from "./workspace/use-workspace-ui-actions";
import { useWorkspaceCommands } from "./workspace/use-workspace-commands";
import { useWorkspaceEditorDrafts } from "./workspace/use-workspace-editor-drafts";
import { useWorkspaceSplitState } from "./workspace/use-workspace-split-state";
import { WorkspaceLayout } from "./workspace/workspace-layout";
import { useWorkspaceDialogs } from "./workspace/use-workspace-dialogs";
import { useWorkspacePanels } from "./workspace/use-workspace-panels";
import { useWorkspaceCollectionState } from "./workspace/use-workspace-collection-state";
import { useWorkspaceEditorState } from "./workspace/use-workspace-editor-state";
import { useWorkspaceSearchState } from "./workspace/use-workspace-search-state";

export type { ViewLayout } from "./workspace/use-workspace-preferences";

const EMPTY_NOTE_LIST: NoteSummary[] = [];

export function Workspace() {
  const { ready, user, handleUnauthorized, connectionError, retry } = useWorkspaceSession();

  if (connectionError)
    return (
      <main className="app-loading" role="alert">
        <span>{connectionError}</span>
        <button className="secondary-button" type="button" onClick={retry}>
          重试
        </button>
      </main>
    );
  if (!ready || !user)
    return (
      <main className="app-loading">
        <span className="loading-ring" />
        <span>正在进入你的空间……</span>
      </main>
    );

  return <WorkspaceContent ready={ready} user={user} handleUnauthorized={handleUnauthorized} />;
}

type WorkspaceContentProps = {
  ready: boolean;
  user: User;
  handleUnauthorized: () => void;
};

function WorkspaceContent({ ready, user, handleUnauthorized }: WorkspaceContentProps) {
  const navigate = useNavigate();
  const { openMenu: openWorkspaceMenu, menu: workspaceMenu } = useContextMenu();
  const dialogs = useWorkspaceDialogs();
  const { editingNotebook, setEditingNotebook, confirmRequest, setConfirmRequest, requestConfirm } =
    dialogs;
  const panels = useWorkspacePanels();
  const {
    tasksOpen,
    setTasksOpen,
    kanbanOpen,
    setKanbanOpen,
    memosOpen,
    setMemosOpen,
    setMemoRefreshToken,
    cardEditingNoteId,
    setCardEditingNoteId,
  } = panels;
  const currentUserKey = user?.username ?? "";
  const userId = user?.id ?? null;
  const [initialLinkedNoteId] = useState(() =>
    new URLSearchParams(window.location.search).get("note"),
  );
  const pendingLinkedNoteRef = useRef(initialLinkedNoteId);
  const { preference: themePreference, setPreference: setThemePreference } = useThemePreference();
  const navigationIntentRef = useRef(0);
  const flushEditorDraftRef = useRef<() => void>(() => undefined);
  const preferences = useWorkspacePreferences();
  const {
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    focusMode,
    toggleFocusMode,
    exitFocusMode,
    toggleTypewriterMode,
    viewLayout,
    setViewLayout,
  } = preferences;
  const searchState = useWorkspaceSearchState();
  const {
    searchRef,
    commandOpen,
    setCommandOpen,
    setCommandInitialQuery,
    inNoteSearchQuery,
    setInNoteSearchQuery,
    resultSearch,
    setResultSearch,
    resultSearchTokenRef,
    setReplaceRequest,
  } = searchState;
  const collection = useWorkspaceCollectionState();
  const {
    view,
    setView,
    notebookId,
    setNotebookId,
    query,
    setQuery,
    queryDraft,
    setQueryDraft,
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
    listRequestRef,
    listAbortRef,
    nextNotesCursorRef,
    trashOperationsRef,
    pendingTrashCount,
    setPendingTrashCount,
    emptyingTrashRef,
    emptyingTrash,
    setEmptyingTrash,
    listScope,
    listScopeRef,
    selectedNoteIds,
    noteSelectionRef,
    clearNoteSelection,
    setNoteSelectionAnchor,
    toggleNoteSelection,
    pruneNoteSelectionTo,
  } = collection;
  const taskData = useWorkspaceTaskData(tasksOpen);
  const {
    setTaskRefreshToken,
    setTaskNavigation,
    taskNavigationTokenRef,
    setTaskBusy,
    applyTaskToggle,
    taskMutationsInFlightRef,
  } = taskData;
  const editorState = useWorkspaceEditorState({
    focusMode,
    navigationIntentRef,
    setMemosOpen,
    setInNoteSearchQuery,
    setResultSearch,
    setTaskNavigation,
    clearNoteSelection,
    flushEditorDraftRef,
    setCardEditingNoteId,
  });
  const {
    selectedId,
    setSelectedId,
    selectedIdRef,
    setSelectedNote,
    setSelectedNoteMetadata,
    selectedRef,
    activeNoteIdRef,
    noteLoadRequestRef,
    noteAbortRef,
    noteOpeningRef,
    isNoteLoading,
    setIsNoteLoading,
    setNoteReloadToken,
    outlineOpen,
    setOutlineOpen,
    outlineNavigateRef,
    resetOutline,
    closeOutline,
    setEditorFocusNoteId,
    selectNote,
  } = editorState;
  const searchOriginRef = useRef<{ view: NoteView; notebookId?: string } | null>(null);
  const cardGridScrollPositionRef = useRef<{ scope: string; top: number }>({ scope: "", top: 0 });
  const editorRegionRef = useRef<HTMLElement | null>(null);
  const mobileRestoreRef = useRef<(context: MobileListContext, page: MobilePage) => void>(
    () => undefined,
  );
  const mobile = useMobileNavigation(
    {
      view,
      notebookId,
      query,
      noteId: selectedId,
      searchOrigin: searchOriginRef.current,
      tasksOpen,
      kanbanOpen,
      memosOpen,
    },
    (context, page) => mobileRestoreRef.current(context, page),
  );
  const {
    isMobileViewport,
    mobilePage,
    openMobileList,
    openMobileNote,
    openMobileTasks,
    openMobileKanban,
    openMobileMemos,
    backMobilePage,
    openMobileHome,
  } = mobile;
  const kanbanReturnRef = useRef(false);
  const notices = useNotices();
  const { notifyError, notifyWarning, notifyInfo } = notices;
  const notebookData = useWorkspaceNotebookData({
    trashOperationsRef,
    emptyingTrashRef,
    notifyError,
  });
  const { notebooks, setNotebooks, refreshNotebooks, invalidateNotebookRequests } = notebookData;
  const realtimeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRealtimeRefreshRef = useRef<RealtimeRefreshPlan>(emptyRealtimeRefreshPlan());
  const splitState = useWorkspaceSplitState(selectedIdRef);
  const {
    splitNoteId,
    setSplitNoteId,
    splitNoteIdRef,
    autoReadingMode,
    setAutoReadingMode,
    toggleAutoReadingMode,
    exitAutoReadingMode,
    closeSplitRef,
    setSplitSelectedNote,
    splitSelectedRef,
    splitNoteOpeningRef,
    setSplitIsNoteLoading,
    splitSaveState,
    setSplitSaveState,
    setSplitNoteReloadToken,
    activePane,
    setActivePane,
    splitOutlineNavigateRef,
    splitLoadRequestRef,
    splitAbortRef,
    splitMarkdownReaderRef,
    splitMarkdownDirtyNoteRef,
    setSplitSelectedNoteMetadata,
    splitPickerOpen,
    setSplitPickerOpen,
  } = splitState;
  const toggleViewLayout = useCallback(() => {
    if (window.matchMedia("(max-width: 900px)").matches) return;
    setViewLayout((current) => {
      const next = current === "cards" ? "three-column" : "cards";
      if (next !== "cards") closeSplitRef.current();
      try {
        localStorage.setItem("xiangying_view_layout", next);
      } catch {}
      return next;
    });
    playListTransition();
  }, [closeSplitRef, playListTransition, setViewLayout]);
  const persistRef = useRef<ReturnType<typeof useNoteSaveQueue>["persist"]>(() => undefined);
  const editorDrafts = useWorkspaceEditorDrafts({
    flushEditorDraftRef,
    selectedRef,
    splitSelectedRef,
    splitMarkdownReaderRef,
    trashOperationsRef,
    persistRef,
  });
  const { editorMarkdownReaderRef, editorMarkdownDirtyNoteRef, flushActiveEditorDraft } =
    editorDrafts;
  const handleRewrittenContent = useCallback(
    (noteId: string) => {
      if (activeNoteIdRef.current === noteId) setNoteReloadToken((value) => value + 1);
      if (splitNoteIdRef.current === noteId) setSplitNoteReloadToken((value) => value + 1);
    },
    [activeNoteIdRef, setNoteReloadToken, setSplitNoteReloadToken, splitNoteIdRef],
  );
  const saveQueue = useNoteSaveQueue({
    userId,
    selectedRef,
    notesRef,
    activeNoteIdRef,
    noteOpeningRef,
    splitNoteOpeningRef,
    trashOperationsRef,
    flushEditorDraftRef,
    replaceList,
    setSelectedNote: setSelectedNoteMetadata,
    setToast: notifyError,
    splitSelectedRef,
    splitNoteIdRef,
    setSplitSelectedNote: setSplitSelectedNoteMetadata,
    setSplitSaveState,
    onSearchableFieldsSaved: handleSearchableFieldsSaved,
    onRewrittenContent: handleRewrittenContent,
  });
  const {
    saveState,
    setSaveState,
    pendingSavesRef,
    failedSavesRef,
    persist,
    runSave,
    saveImmediately,
    saveFavorite,
    moveNoteToNotebook,
    toggleNoteTask,
    deleteNotebookAndMoveNotes,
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
  const { imageExportSnapshot, handleExportNote, handleExportLibrary, handleExportImage } =
    exportState;
  const taskSaveStateRef = useRef({ saveState, splitSaveState });
  useEffect(() => {
    const previous = taskSaveStateRef.current;
    const didSave =
      (saveState === "saved" && previous.saveState !== "saved") ||
      (splitSaveState === "saved" && previous.splitSaveState !== "saved");
    taskSaveStateRef.current = { saveState, splitSaveState };
    if (tasksOpen && didSave) setTaskRefreshToken((value) => value + 1);
  }, [saveState, setTaskRefreshToken, splitSaveState, tasksOpen]);
  persistRef.current = persist;

  const invalidateCollections = useCallback(() => {
    listRequestRef.current += 1;
    invalidateNotebookRequests();
  }, [invalidateNotebookRequests, listRequestRef]);
  const isMissingDraft = useCallback(
    (noteId: string) => isMissingNoteError(failedSavesRef.current.get(noteId)),
    [failedSavesRef],
  );
  const {
    loadNotes,
    loadMoreNotes,
    isLoadingMore,
    reloadNotes,
    updatedPageBoundaryRef,
    loadedScope,
    failedScope,
  } = useWorkspaceNoteList({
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
    loadNotes,
    refreshNotebooks,
    reloadNotes,
    flushDraftRecoveries,
    hasUnsavedWork,
    notifyWarning,
    notifyInfo,
    setOutlineOpen,
    setAutoReadingMode,
    setHasMoreNotes,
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
    nextNotesCursorRef,
    listRequestRef,
    listAbortRef,
    noteLoadRequestRef,
    noteAbortRef,
    realtimeRefreshTimerRef,
  });
  const { pwaState } = lifecycle;
  const noteListState = {
    visibleNotes,
    status: listStatus,
    total: totalNotes,
    hasMore: hasMoreNotes,
    loadMore: loadMoreNotes,
    isLoadingMore,
    reload: reloadNotes,
    scope: listScope,
    transitionToken: listTransitionToken,
  } as const;
  const { removeFromList, patchNoteFromRemote, removeManyFromList } = useWorkspaceListChanges({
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
      searchOriginRef.current = null;
      setView(target.view);
      setNotebookId(target.notebookId);
      setQuery("");
      replaceList([
        toNoteSummary(note),
        ...notesRef.current.filter((currentNote) => currentNote.id !== note.id),
      ]);
      setTotalNotes((value) => value + 1);
      playListTransition();
      setSelectedNote(noteMetadataSnapshot(note));
      setIsNoteLoading(true);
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
      notesRef,
      openMobileNote,
      playListTransition,
      replaceList,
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
  const { createNoteHere, createNoteInInbox, createNoteInNotebook, createRecoveredNote } =
    noteCreation;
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
  const { createNotebook } = notebookEditor;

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
  const { refreshSelectedNoteFromRemote, refreshSplitNoteFromRemote } = noteSync;

  const trashActions = useTrashActions({
    state: { view, totalNotes, pendingTrashCount },
    refs: {
      selectedRef,
      notesRef,
      noteSelectionRef,
      listScopeRef,
      pendingSavesRef,
      trashOperationsRef,
      emptyingTrashRef,
      flushEditorDraftRef,
    },
    saveQueue: { runSave, saveImmediately, clearPendingForNote },
    list: {
      invalidateCollections,
      removeFromList,
      removeManyFromList,
      replaceList,
      selectNote,
      reloadNotes,
      refreshNotebooks,
    },
    ui: { setPendingTrashCount, setEmptyingTrash, setNotebooks, requestConfirm, notifyError },
  });
  const {
    moveToTrash,
    restoreFromTrash,
    trashNote,
    trashNotes,
    deleteSelectedNotes,
    restoreSelectedNotes,
    handleNoteSwipeAction,
    emptyTrash,
  } = trashActions;

  const kanbanData = useWorkspaceKanbanData({
    kanbanOpen,
    notebooks,
    notifyError,
    notifyInfo,
    onTrashCard: trashNote,
    refreshNotebooks,
    onToggleFavoriteNote: (target) => handleToggleFavoriteNote(target),
  });
  const {
    kanbanColumnsRef,
    setKanbanRefreshToken,
    handleMoveCard: handleMoveKanbanCard,
    handleRemoveCard: handleRemoveKanbanCard,
    handleTrashCard: handleTrashKanbanCard,
    handleCreateNoteInColumn: handleCreateNoteInKanbanColumn,
    handleAddExistingNote: handleAddExistingNoteToKanban,
    handleToggleFavoriteCard: handleToggleFavoriteKanbanCard,
  } = kanbanData;

  const collectionActions = useWorkspaceCollectionActions({
    view,
    notebookId,
    notebooks,
    kanbanOpen,
    tasksOpen,
    selectedRef,
    activeNoteIdRef,
    splitNoteIdRef,
    listScopeRef,
    trashOperationsRef,
    pendingSavesRef,
    failedSavesRef,
    flushEditorDraftRef,
    searchOriginRef,
    closeSplitRef,
    setNotebooks,
    setNotebookId,
    setView,
    setQuery,
    setTotalNotes,
    setSelectedNote,
    setEditingNotebook,
    setKanbanRefreshToken,
    setTaskRefreshToken,
    replaceList,
    removeFromList,
    removeManyFromList,
    clearNoteSelection,
    requestListTransition,
    invalidateCollections,
    refreshNotebooks,
    reloadNotes,
    loadNotes,
    refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote,
    splitSelectedRef,
    persist,
    runSave,
    saveImmediately,
    saveFavorite,
    moveNoteToNotebook,
    deleteNotebookAndMoveNotes,
    clearPendingForNote,
    createRecoveredNote,
    revealCreatedNote,
    trashNotes,
    requestConfirm,
    notifyInfo,
    notifyError,
  });
  const { deleteNotebook, toggleFavorite, handleToggleFavoriteNote, handleMoveNotesToNotebook } =
    collectionActions;

  const splitActions = useWorkspaceSplit({
    userId,
    ready,
    splitNoteId,
    splitNoteIdRef,
    splitSelectedRef,
    splitLoadRequestRef,
    splitNoteOpeningRef,
    splitAbortRef,
    splitMarkdownReaderRef,
    closeSplitRef,
    pendingSavesRef,
    failedSavesRef,
    markNoteMissing,
    clearPendingForNote,
    persistRef,
    persist,
    trashOperationsRef,
    notesRef,
    notebooks,
    setSplitIsNoteLoading,
    setSplitSaveState,
    setSplitNoteId,
    setSplitSelectedNote,
    setSplitNoteReloadToken,
    setActivePane,
    setResultSearch,
    requestConfirm,
    notifyWarning,
    isMobileViewport,
    viewLayout,
    cardEditingNoteId,
    selectedId,
    setCardEditingNoteId,
    selectNote,
    setSplitPickerOpen,
    setEditorFocusNoteId,
    setSidebarCollapsed,
    replaceList,
  });
  const { flushSecondaryDraft, closeSplit, openInSplit, handleToggleSplit } = splitActions;

  const {
    selectView,
    openTasks,
    openKanban,
    openMemos,
    openKanbanNote,
    selectNotebook,
    changeQuery,
    handleQueryDraftChange,
    submitQuery,
  } = useWorkspaceNavigation({
    view,
    notebookId,
    query,
    queryDraft,
    navigationIntentRef,
    setView,
    setNotebookId,
    setQuery,
    setQueryDraft,
    setTasksOpen,
    setKanbanOpen,
    setMemosOpen,
    setCardEditingNoteId,
    kanbanReturnRef,
    searchOriginRef,
    requestListTransition,
    openMobileList,
    openMobileTasks,
    openMobileKanban,
    openMobileMemos,
    openMobileNote,
    flushSecondaryDraft,
    flushPendingSaves,
    hasUnsavedWork,
    notifyWarning,
    flushEditorDraftRef,
    splitNoteId,
    closeSplit,
    viewLayout,
    selectNote,
  });
  const { openCommandMenu, openReplaceInCurrentNote, logout, command } = useWorkspaceCommands({
    ready,
    selectedRef,
    splitSelectedRef,
    editorMarkdownReaderRef,
    searchRef,
    activePane,
    splitNoteId,
    isMobileViewport,
    viewLayout,
    pwaState,
    flushPendingSaves,
    hasUnsavedWork,
    createNoteInInbox,
    openMobileList,
    openMobileHome,
    openKanban,
    handleToggleSplit,
    toggleViewLayout,
    toggleFocusMode,
    toggleAutoReadingMode,
    toggleTypewriterMode,
    toggleFavorite,
    moveToTrash,
    restoreFromTrash,
    handleExportImage,
    handleExportNote,
    handleExportLibrary,
    setSidebarCollapsed,
    setThemePreference,
    setCommandOpen,
    setCommandInitialQuery,
    setTasksOpen,
    setCardEditingNoteId,
    setReplaceRequest,
    notifyInfo,
    notifyWarning,
    notifyError,
    navigate,
  });
  useWorkspaceShortcuts({
    focusMode,
    autoReadingMode,
    autoReadingAvailable: !splitNoteId,
    exitAutoReadingMode,
    toggleAutoReadingMode,
    hasModalOpen: Boolean(
      commandOpen ||
      imageExportSnapshot ||
      editingNotebook !== undefined ||
      confirmRequest ||
      splitPickerOpen,
    ),
    // Escape 第 1 层：正文搜索高亮清除优先于退出沉浸模式。
    hasSearchHighlight: Boolean(inNoteSearchQuery.trim() || resultSearch),
    clearSearchHighlight: () => handleClearInNoteSearch(),
    toggleSidebar: () =>
      isMobileViewport ? openMobileHome() : setSidebarCollapsed((value) => !value),
    toggleFocusMode,
    toggleTypewriterMode,
    exitFocusMode,
    openCommandMenu,
    openReplace: openReplaceInCurrentNote,
    toggleViewLayout,
    isCardEditing: !isMobileViewport && viewLayout === "cards" && cardEditingNoteId !== null,
    onExitCardEditing: () => {
      closeSplit();
      setCardEditingNoteId(null);
      if (kanbanReturnRef.current) {
        setKanbanOpen(true);
        kanbanReturnRef.current = false;
      }
    },
    hasSelection: selectedNoteIds.size > 0,
    clearSelection: clearNoteSelection,
    outlineOpen,
    closeOutline,
    returnFocusToList: () => {
      if (kanbanReturnRef.current) {
        setKanbanOpen(true);
        kanbanReturnRef.current = false;
        return;
      }
      if (isMobileViewport) {
        backMobilePage();
        return;
      }
      if (viewLayout === "three-column" && selectedId) {
        const row = document.querySelector<HTMLButtonElement>(
          `[data-note-id="${CSS.escape(selectedId)}"] .note-row`,
        );
        row?.focus();
      }
    },
  });

  useWorkspaceRealtimeRefresh({
    ready,
    pendingRealtimeRefreshRef,
    realtimeRefreshTimerRef,
    deferredQuery,
    memosOpen,
    tasksOpen,
    kanbanOpen,
    setMemoRefreshToken,
    setTaskRefreshToken,
    setKanbanRefreshToken,
    refreshNotebooks,
    reloadNotes,
    activeNoteIdRef,
    splitNoteIdRef,
    refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote,
    patchNoteFromRemote,
  });
  const { selectTask, handleToggleTask, handleTaskNavigationMissing } = useWorkspaceTaskActions({
    flushEditorDraftRef,
    flushSecondaryDraft,
    selectedRef,
    splitSelectedRef,
    setQuery,
    setView,
    setNotebookId,
    splitNoteId,
    closeSplit,
    setCardEditingNoteId,
    viewLayout,
    selectNote,
    setTaskNavigation,
    setTaskRefreshToken,
    taskNavigationTokenRef,
    openMobileNote,
    taskMutationsInFlightRef,
    setTaskBusy,
    applyTaskToggle,
    flushPendingSaves,
    hasUnsavedWork,
    toggleNoteTask,
    notifyWarning,
    notifyError,
  });
  const {
    closeCommandMenu,
    handleSearchInCurrentNote,
    handleSearchGlobal,
    handleClearInNoteSearch,
    locateSearchResult,
  } = useWorkspaceSearch({
    setCommandOpen,
    setCommandInitialQuery,
    selectedRef,
    notifyWarning,
    setResultSearch,
    setInNoteSearchQuery,
    changeQuery,
    setSidebarCollapsed,
    setCardEditingNoteId,
    openMobileList,
    deferredQuery,
    resultSearchTokenRef,
  });
  const { handleNavigateWikiLinkPrimary, handleNavigateWikiLinkSplit, handleCreateAndLinkNote } =
    useWorkspaceWikiLinks({
      view,
      notebookId,
      notebooks,
      deferredQuery,
      listScopeRef,
      notesRef,
      replaceList,
      setTotalNotes,
      refreshNotebooks,
      selectedId,
      splitNoteId,
      selectNote,
      setActivePane,
      setSplitNoteId,
      flushSecondaryDraft,
      notifyError,
    });
  const uiActions = useWorkspaceUiActions({
    currentUserKey,
    isMobileViewport,
    viewLayout,
    selectedId,
    splitNoteId,
    selectedRef,
    splitSelectedRef,
    outlineNavigateRef,
    splitOutlineNavigateRef,
    navigationIntentRef,
    kanbanReturnRef,
    cardGridScrollPositionRef,
    flushEditorDraftRef,
    createNoteHere,
    createNoteInInbox,
    createNotebook,
    setEditingNotebook,
    requestConfirm,
    deleteNotebook,
    setConfirmRequest,
    setSplitPickerOpen,
    setEditorFocusNoteId,
    setCardEditingNoteId,
    setKanbanOpen,
    setTaskRefreshToken,
    openMobileHome,
    backMobilePage,
    closeOutline,
    closeSplit,
    handleMoveNotesToNotebook,
    handleNoteSwipeAction,
    changeQuery,
    revealCreatedNote,
    refreshNotebooks,
    notifyInfo,
    notifyWarning,
    notifyError,
    noteInteractions: {
      isMobileViewport,
      openInSplit,
      locateSearchResult,
      notesRef,
      noteSelectionRef,
      toggleNoteSelection,
      splitNoteId,
      activePane,
      selectedId,
      setActivePane,
      setEditorFocusNoteId,
      flushSecondaryDraft,
      setSplitNoteId,
      selectNote,
      setNoteSelectionAnchor,
      openMobileNote,
      setCardEditingNoteId,
    },
    contextMenu: {
      openWorkspaceMenu,
      searchRef,
      changeQuery,
      openKanbanNote,
      handleToggleFavoriteKanbanCard,
      kanbanColumnsRef,
      handleMoveKanbanCard,
      handleRemoveKanbanCard,
      handleTrashKanbanCard,
      handleCreateNoteInKanbanColumn,
      notesRef,
      pendingTrashCount,
      emptyingTrash,
      view,
      selectedNoteIds,
      clearNoteSelection,
      viewLayout,
      isMobileViewport,
      openInSplit,
      handleNoteSwipeAction,
      restoreSelectedNotes,
      deleteSelectedNotes,
      handleToggleFavoriteNote,
      handleAddExistingNoteToKanban,
      notebooks,
      selectNotebook,
      createNoteInNotebook,
      sidebarCollapsed,
      selectView,
      handleCollapseSidebar: toggleSidebar,
      closeOutline,
      query,
      totalNotes,
      toggleViewLayout,
      emptyTrash,
    },
  });
  return (
    <WorkspaceLayout
      currentUserKey={currentUserKey}
      handleUnauthorized={handleUnauthorized}
      mobile={mobile}
      panels={panels}
      preferences={preferences}
      themePreference={themePreference}
      searchState={searchState}
      collection={collection}
      taskData={taskData}
      kanbanData={kanbanData}
      editorState={editorState}
      editorDrafts={editorDrafts}
      splitState={splitState}
      notebookData={notebookData}
      notices={notices}
      lifecycle={lifecycle}
      noteList={noteListState}
      noteCreation={noteCreation}
      notebookEditor={notebookEditor}
      noteSync={noteSync}
      trashActions={trashActions}
      collectionActions={collectionActions}
      splitActions={splitActions}
      navigation={{
        selectView,
        openTasks,
        openKanban,
        openMemos,
        openKanbanNote,
        selectNotebook,
        handleQueryDraftChange,
        submitQuery,
      }}
      commands={{ logout, command, openReplaceInCurrentNote }}
      searchActions={{
        closeCommandMenu,
        handleSearchInCurrentNote,
        handleSearchGlobal,
        handleClearInNoteSearch,
      }}
      wikiActions={{
        handleNavigateWikiLinkPrimary,
        handleNavigateWikiLinkSplit,
        handleCreateAndLinkNote,
      }}
      taskActions={{ selectTask, handleToggleTask, handleTaskNavigationMissing }}
      uiActions={uiActions}
      saveQueue={saveQueue}
      exportState={exportState}
      dialogs={dialogs}
      workspaceMenu={workspaceMenu}
      onNoteChange={onNoteChange}
      kanbanReturnRef={kanbanReturnRef}
      editorRegionRef={editorRegionRef}
      cardGridScrollPositionRef={cardGridScrollPositionRef}
      splitMarkdownReaderRef={splitMarkdownReaderRef}
      splitMarkdownDirtyNoteRef={splitMarkdownDirtyNoteRef}
      trashOperationsRef={trashOperationsRef}
    />
  );
}
