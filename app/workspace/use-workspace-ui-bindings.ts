import type { useWorkspaceCommandActions } from "./use-workspace-command-actions";
import type { useWorkspaceContentActions } from "./use-workspace-content-actions";
import { useWorkspaceRealtimeRefresh } from "./use-workspace-realtime-refresh";
import { useWorkspaceShortcuts } from "./use-workspace-shortcuts";
import { useWorkspaceUiActions } from "./use-workspace-ui-actions";
import type { UiBindingSources } from "./workspace-action-types";

type ContentActions = ReturnType<typeof useWorkspaceContentActions>;
type CommandActions = ReturnType<typeof useWorkspaceCommandActions>;

/** Connects keyboard, realtime and UI commands to the action groups above. */
export function useWorkspaceUiBindings(
  {
    ready,
    currentUserKey,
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
    exportState,
    noteCreation,
    notebookEditor,
    noteSync,
    listChanges,
    toggleViewLayout,
    reloadNotes,
    invalidateInactiveNoteLists,
    navigationIntentRef,
    kanbanReturnRef,
    cardGridScrollPositionRef,
    flushEditorDraftRef,
    realtimeRefreshTimerRef,
    pendingRealtimeRefreshRef,
    mobile,
  }: UiBindingSources,
  content: ContentActions,
  command: CommandActions,
) {
  const { setEditingNotebook, confirmRequest, setConfirmRequest, requestConfirm } = dialogs;
  const { setKanbanOpen, memosOpen, setMemoRefreshToken, cardEditingNoteId, setCardEditingNoteId } =
    panels;
  const { sidebarCollapsed, setSidebarCollapsed, focusMode, viewLayout } = preferences;
  const { commandOpen, inNoteSearchQuery, resultSearch, searchRef } = searchState;
  const {
    view,
    query,
    deferredQuery,
    totalNotes,
    notesRef,
    selectedNoteIds,
    clearNoteSelection,
    pendingTrashCount,
    emptyingTrash,
  } = collection;
  const { setTaskRefreshToken } = taskData;
  const { selectedId, selectedRef, outlineNavigateRef, selectNote, setEditorFocusNoteId } =
    editorState;
  const {
    splitNoteId,
    splitSelectedRef,
    setSplitNoteId,
    splitOutlineNavigateRef,
    activePane,
    setActivePane,
    setSplitPickerOpen,
    splitPickerOpen,
    autoReadingMode,
    toggleAutoReadingMode,
    exitAutoReadingMode,
  } = splitState;
  const { notebooks, refreshNotebooks } = notebookData;
  const { notifyError, notifyWarning, notifyInfo } = notices;
  const { imageExportSnapshot } = exportState;
  const { createNoteHere, createNoteInInbox, revealCreatedNote } = noteCreation;
  const { createNotebook } = notebookEditor;
  const { refreshSelectedNoteFromRemote, refreshSplitNoteFromRemote } = noteSync;
  const { patchNoteFromRemote } = listChanges;
  const { openMobileHome, backMobilePage, isMobileViewport } = mobile;
  const { trashActions, kanbanData, collectionActions, splitActions } = content;
  const { navigation, commands, searchActions } = command;
  const { openKanbanNote, changeQuery, selectNotebook, selectView } = navigation;
  const { openCommandMenu, openReplaceInCurrentNote } = commands;
  const { handleClearInNoteSearch, locateSearchResult } = searchActions;
  const { handleNoteSwipeAction, restoreSelectedNotes, deleteSelectedNotes, emptyTrash } =
    trashActions;
  const {
    kanbanColumnsRef,
    handleMoveCard,
    handleRemoveCard,
    handleTrashCard,
    handleCreateNoteInColumn,
    handleAddExistingNote,
    handleToggleFavoriteCard,
  } = kanbanData;
  const { deleteNotebook, handleMoveNotesToNotebook, handleToggleFavoriteNote } = collectionActions;
  const { closeSplit, openInSplit } = splitActions;

  const toggleSidebar = () =>
    isMobileViewport ? openMobileHome() : setSidebarCollapsed((value) => !value);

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
    toggleSidebar,
    toggleFocusMode: preferences.toggleFocusMode,
    toggleTypewriterMode: preferences.toggleTypewriterMode,
    exitFocusMode: preferences.exitFocusMode,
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
    outlineOpen: editorState.outlineOpen,
    closeOutline: editorState.closeOutline,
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
    setMemoRefreshToken,
    setTaskRefreshToken,
    setKanbanRefreshToken: kanbanData.setKanbanRefreshToken,
    refreshNotebooks,
    reloadNotes,
    invalidateInactiveNoteLists,
    activeNoteIdRef: editorState.activeNoteIdRef,
    splitNoteIdRef: splitState.splitNoteIdRef,
    refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote,
    patchNoteFromRemote,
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
    closeOutline: editorState.closeOutline,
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
      noteSelectionRef: collection.noteSelectionRef,
      toggleNoteSelection: collection.toggleNoteSelection,
      splitNoteId,
      activePane,
      selectedId,
      setActivePane,
      setEditorFocusNoteId,
      flushSecondaryDraft: splitActions.flushSecondaryDraft,
      setSplitNoteId,
      selectNote,
      setNoteSelectionAnchor: collection.setNoteSelectionAnchor,
      openMobileNote: mobile.openMobileNote,
      setCardEditingNoteId,
    },
    contextMenu: {
      openWorkspaceMenu,
      searchRef,
      changeQuery,
      openKanbanNote,
      handleToggleFavoriteKanbanCard: handleToggleFavoriteCard,
      kanbanColumnsRef,
      handleMoveKanbanCard: handleMoveCard,
      handleRemoveKanbanCard: handleRemoveCard,
      handleTrashKanbanCard: handleTrashCard,
      handleCreateNoteInKanbanColumn: handleCreateNoteInColumn,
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
      handleAddExistingNoteToKanban: handleAddExistingNote,
      notebooks,
      selectNotebook,
      createNoteInNotebook: noteCreation.createNoteInNotebook,
      sidebarCollapsed,
      selectView,
      handleCollapseSidebar: toggleSidebar,
      closeOutline: editorState.closeOutline,
      query,
      totalNotes,
      toggleViewLayout,
      emptyTrash,
    },
  });

  return { uiActions };
}
