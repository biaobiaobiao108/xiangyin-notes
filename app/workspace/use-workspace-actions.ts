import type { MutableRefObject, RefObject } from "react";
import type { NavigateFunction } from "react-router";
import type { Note, NoteSummary, NoteView } from "../../shared/types";
import type { useContextMenu } from "../context-menu";
import type { ThemePreference } from "../theme";
import type { RealtimeRefreshPlan } from "./realtime-refresh";
import type { useMobileNavigation } from "./use-mobile-navigation";
import type { useNoteSaveQueue } from "./use-note-save-queue";
import type { useNotices } from "./use-notices";
import { useTrashActions } from "./use-trash-actions";
import { useWorkspaceCollectionActions } from "./use-workspace-collection-actions";
import type { useWorkspaceCollectionState } from "./use-workspace-collection-state";
import { useWorkspaceCommands } from "./use-workspace-commands";
import type { useWorkspaceDialogs } from "./use-workspace-dialogs";
import type { useWorkspaceEditorDrafts } from "./use-workspace-editor-drafts";
import type { useWorkspaceEditorState } from "./use-workspace-editor-state";
import type { useWorkspaceExport } from "./use-workspace-export";
import { useWorkspaceKanbanData } from "./use-workspace-kanban-data";
import type { useWorkspaceLifecycle } from "./use-workspace-lifecycle";
import type { useWorkspaceListChanges } from "./use-workspace-list-changes";
import { useWorkspaceNavigation } from "./use-workspace-navigation";
import type { useWorkspaceNoteCreation } from "./use-workspace-note-creation";
import type { useWorkspaceNoteSync } from "./use-workspace-note-sync";
import type { useWorkspaceNotebookData } from "./use-workspace-notebook-data";
import type { useWorkspaceNotebookEditor } from "./use-workspace-notebook-editor";
import type { useWorkspacePanels } from "./use-workspace-panels";
import type { useWorkspacePreferences } from "./use-workspace-preferences";
import { useWorkspaceRealtimeRefresh } from "./use-workspace-realtime-refresh";
import { useWorkspaceSearch } from "./use-workspace-search";
import type { useWorkspaceSearchState } from "./use-workspace-search-state";
import { useWorkspaceShortcuts } from "./use-workspace-shortcuts";
import { useWorkspaceSplit } from "./use-workspace-split";
import type { useWorkspaceSplitState } from "./use-workspace-split-state";
import { useWorkspaceTaskActions } from "./use-workspace-task-actions";
import type { useWorkspaceTaskData } from "./use-workspace-task-data";
import { useWorkspaceUiActions } from "./use-workspace-ui-actions";
import { useWorkspaceWikiLinks } from "./use-workspace-wiki-links";

export type UseWorkspaceActionsOptions = {
  userId: string | null;
  ready: boolean;
  currentUserKey: string;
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
  editorDrafts: ReturnType<typeof useWorkspaceEditorDrafts>;
  splitState: ReturnType<typeof useWorkspaceSplitState>;
  notebookData: ReturnType<typeof useWorkspaceNotebookData>;
  notices: ReturnType<typeof useNotices>;
  lifecycle: ReturnType<typeof useWorkspaceLifecycle>;
  saveQueue: ReturnType<typeof useNoteSaveQueue>;
  exportState: ReturnType<typeof useWorkspaceExport>;
  noteCreation: ReturnType<typeof useWorkspaceNoteCreation> & {
    revealCreatedNote: (note: Note, target: { view: NoteView; notebookId?: string }) => void;
  };
  notebookEditor: ReturnType<typeof useWorkspaceNotebookEditor>;
  noteSync: ReturnType<typeof useWorkspaceNoteSync>;
  listChanges: ReturnType<typeof useWorkspaceListChanges>;
  toggleViewLayout: () => void;
  invalidateCollections: () => void;
  loadNotes: (options?: { reset?: boolean }) => Promise<void>;
  reloadNotes: () => void;
  navigationIntentRef: MutableRefObject<number>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  cardGridScrollPositionRef: MutableRefObject<Map<string, number>>;
  kanbanReturnRef: MutableRefObject<boolean>;
  realtimeRefreshTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  pendingRealtimeRefreshRef: MutableRefObject<RealtimeRefreshPlan>;
  persistRef: MutableRefObject<ReturnType<typeof useNoteSaveQueue>["persist"]>;
  mobile: ReturnType<typeof useMobileNavigation>;
};

export function useWorkspaceActions({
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
  noteCreation,
  notebookEditor,
  noteSync,
  listChanges,
  toggleViewLayout,
  invalidateCollections,
  loadNotes,
  reloadNotes,
  navigationIntentRef,
  searchOriginRef,
  flushEditorDraftRef,
  cardGridScrollPositionRef,
  kanbanReturnRef,
  realtimeRefreshTimerRef,
  pendingRealtimeRefreshRef,
  persistRef,
  mobile,
}: UseWorkspaceActionsOptions) {
  const { setEditingNotebook, confirmRequest, setConfirmRequest, requestConfirm } = dialogs;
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
  const {
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    focusMode,
    toggleFocusMode,
    exitFocusMode,
    toggleTypewriterMode,
    viewLayout,
  } = preferences;
  const {
    commandOpen,
    setCommandOpen,
    setCommandInitialQuery,
    inNoteSearchQuery,
    setInNoteSearchQuery,
    resultSearch,
    setResultSearch,
    resultSearchTokenRef,
    setReplaceRequest,
    searchRef,
  } = searchState;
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
    totalNotes,
    setTotalNotes,
    notesRef,
    replaceList,
    selectedNoteIds,
    noteSelectionRef,
    toggleNoteSelection,
    clearNoteSelection,
    setNoteSelectionAnchor,
    listScopeRef,
    requestListTransition,
    trashOperationsRef,
    pendingTrashCount,
    setPendingTrashCount,
    emptyingTrash,
    setEmptyingTrash,
    emptyingTrashRef,
  } = collection;
  const {
    setTaskRefreshToken,
    setTaskNavigation,
    taskNavigationTokenRef,
    taskMutationsInFlightRef,
    setTaskBusy,
    applyTaskToggle,
  } = taskData;
  const {
    selectedId,
    selectedRef,
    activeNoteIdRef,
    setSelectedNote,
    setEditorFocusNoteId,
    outlineOpen,
    closeOutline,
    outlineNavigateRef,
    selectNote,
  } = editorState;
  const { editorMarkdownReaderRef } = editorDrafts;
  const {
    splitNoteId,
    setSplitNoteId,
    splitNoteIdRef,
    splitSelectedRef,
    splitLoadRequestRef,
    splitNoteOpeningRef,
    splitAbortRef,
    splitMarkdownReaderRef,
    setSplitSelectedNote,
    setSplitNoteReloadToken,
    setSplitIsNoteLoading,
    setSplitSaveState,
    activePane,
    setActivePane,
    splitPickerOpen,
    setSplitPickerOpen,
    closeSplitRef,
    splitOutlineNavigateRef,
    autoReadingMode,
    toggleAutoReadingMode,
    exitAutoReadingMode,
  } = splitState;
  const { notebooks, setNotebooks, refreshNotebooks } = notebookData;
  const { notifyError, notifyWarning, notifyInfo } = notices;
  const { pwaState } = lifecycle;
  const {
    pendingSavesRef,
    failedSavesRef,
    persist,
    runSave,
    saveImmediately,
    saveFavorite,
    moveNoteToNotebook,
    deleteNotebookAndMoveNotes,
    flushPendingSaves,
    hasUnsavedWork,
    markNoteMissing,
    clearPendingForNote,
    toggleNoteTask,
  } = saveQueue;
  const { imageExportSnapshot, handleExportNote, handleExportLibrary, handleExportImage } =
    exportState;
  const { createNoteHere, createNoteInInbox, createNoteInNotebook, createRecoveredNote } =
    noteCreation;
  const { createNotebook } = notebookEditor;
  const { refreshSelectedNoteFromRemote, refreshSplitNoteFromRemote } = noteSync;
  const { removeFromList, patchNoteFromRemote, removeManyFromList } = listChanges;
  const {
    openMobileHome,
    openMobileList,
    openMobileTasks,
    openMobileKanban,
    openMobileMemos,
    openMobileNote,
    backMobilePage,
    isMobileViewport,
  } = mobile;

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
    userId,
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
    revealCreatedNote: noteCreation.revealCreatedNote,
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

  const navigation = useWorkspaceNavigation({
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
  const { openKanban, openKanbanNote, selectNotebook, changeQuery, selectView } = navigation;

  const commands = useWorkspaceCommands({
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
  const { openCommandMenu, openReplaceInCurrentNote } = commands;

  const searchActions = useWorkspaceSearch({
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
  const { handleClearInNoteSearch, locateSearchResult } = searchActions;

  useWorkspaceShortcuts({
    focusMode,
    autoReadingMode,
    autoReadingAvailable: !splitNoteId,
    exitAutoReadingMode,
    toggleAutoReadingMode,
    hasModalOpen: Boolean(
      commandOpen ||
      imageExportSnapshot ||
      dialogs.editingNotebook !== undefined ||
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

  const taskActions = useWorkspaceTaskActions({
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

  const wikiActions = useWorkspaceWikiLinks({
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
    revealCreatedNote: noteCreation.revealCreatedNote,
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

  return {
    trashActions,
    kanbanData,
    collectionActions,
    splitActions,
    navigation,
    commands,
    searchActions,
    wikiActions,
    taskActions,
    uiActions,
  };
}

// Keep unused type imports referenced for strict TS checks if needed
export type { NoteSummary, RefObject };
