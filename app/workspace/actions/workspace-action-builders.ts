import type { NoteSummary } from "../../../shared/types";
import type { ContentActionSources, UiBindingSources } from "./workspace-action-types";
import type { UseTrashActionsOptions } from "./trash-commands";
import type { UseWorkspaceCollectionActionsOptions } from "./collection-commands";
import type { UseWorkspaceShortcutsOptions } from "./workspace-keyboard";
import type { WorkspaceUiActionsOptions } from "./workspace-ui-action-types";
import type { useWorkspaceContentActions } from "./use-workspace-content-actions";
import type { useWorkspaceCommandActions } from "./use-workspace-command-actions";

export function buildTrashActionsOptions(sources: ContentActionSources): UseTrashActionsOptions {
  const {
    collection,
    editorState,
    saveQueue,
    listChanges,
    notebookData,
    dialogs,
    notices,
    reloadNotes,
    clearTrashNoteListCaches,
    invalidateCollections,
    flushEditorDraftRef,
  } = sources;
  return {
    state: {
      view: collection.view,
      totalNotes: collection.totalNotes,
      pendingTrashCount: collection.pendingTrashCount,
    },
    refs: {
      selectedRef: editorState.selectedRef,
      notesRef: collection.notesRef,
      noteSelectionRef: collection.noteSelectionRef,
      listScopeRef: collection.listScopeRef,
      pendingSavesRef: saveQueue.pendingSavesRef,
      trashOperationsRef: collection.trashOperationsRef,
      emptyingTrashRef: collection.emptyingTrashRef,
      flushEditorDraftRef,
    },
    saveQueue: {
      runSave: saveQueue.runSave,
      saveImmediately: saveQueue.saveImmediately,
      clearPendingForNote: saveQueue.clearPendingForNote,
    },
    list: {
      invalidateCollections,
      removeFromList: listChanges.removeFromList,
      removeManyFromList: listChanges.removeManyFromList,
      clearTrashCaches: clearTrashNoteListCaches,
      replaceList: collection.replaceList,
      selectNote: editorState.selectNote,
      reloadNotes,
      refreshNotebooks: notebookData.refreshNotebooks,
    },
    ui: {
      setPendingTrashCount: collection.setPendingTrashCount,
      setEmptyingTrash: collection.setEmptyingTrash,
      setNotebooks: notebookData.setNotebooks,
      requestConfirm: dialogs.requestConfirm,
      notifyError: notices.notifyError,
    },
  };
}

export function buildCollectionActionsOptions(
  sources: ContentActionSources,
  extra: {
    setKanbanRefreshToken: React.Dispatch<React.SetStateAction<number>>;
    trashNotes: (ids: string[]) => Promise<void>;
  },
): UseWorkspaceCollectionActionsOptions {
  const {
    collection,
    notebookData,
    editorState,
    splitState,
    saveQueue,
    noteCreation,
    noteSync,
    listChanges,
    taskData,
    dialogs,
    notices,
    reloadNotes,
    invalidateCollections,
    flushEditorDraftRef,
    searchOriginRef,
  } = sources;
  return {
    view: collection.view,
    notebookId: collection.notebookId,
    notebooks: notebookData.notebooks,
    selectedRef: editorState.selectedRef,
    splitSelectedRef: splitState.splitSelectedRef,
    activeNoteIdRef: editorState.activeNoteIdRef,
    splitNoteIdRef: splitState.splitNoteIdRef,
    listScopeRef: collection.listScopeRef,
    trashOperationsRef: collection.trashOperationsRef,
    pendingSavesRef: saveQueue.pendingSavesRef,
    failedSavesRef: saveQueue.failedSavesRef,
    flushEditorDraftRef,
    searchOriginRef,
    closeSplitRef: splitState.closeSplitRef,
    setNotebooks: notebookData.setNotebooks,
    setNotebookId: collection.setNotebookId,
    setView: collection.setView,
    setQuery: collection.setQuery,
    setTotalNotes: collection.setTotalNotes,
    setSelectedNote: editorState.setSelectedNote,
    setEditingNotebook: dialogs.setEditingNotebook,
    setKanbanRefreshToken: extra.setKanbanRefreshToken,
    setTaskRefreshToken: taskData.setTaskRefreshToken,
    replaceList: collection.replaceList,
    removeFromList: listChanges.removeFromList,
    removeManyFromList: listChanges.removeManyFromList,
    clearNoteSelection: collection.clearNoteSelection,
    requestListTransition: collection.requestListTransition,
    invalidateCollections,
    refreshNotebooks: notebookData.refreshNotebooks,
    reloadNotes,
    refreshSelectedNoteFromRemote: noteSync.refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote: noteSync.refreshSplitNoteFromRemote,
    persist: saveQueue.persist,
    runSave: saveQueue.runSave,
    saveImmediately: saveQueue.saveImmediately,
    saveFavorite: saveQueue.saveFavorite,
    moveNoteToNotebook: saveQueue.moveNoteToNotebook,
    deleteNotebookAndMoveNotes: saveQueue.deleteNotebookAndMoveNotes,
    clearPendingForNote: saveQueue.clearPendingForNote,
    createRecoveredNote: noteCreation.createRecoveredNote,
    revealCreatedNote: noteCreation.revealCreatedNote,
    trashNotes: extra.trashNotes,
    requestConfirm: dialogs.requestConfirm,
    notifyInfo: notices.notifyInfo,
    notifyError: notices.notifyError,
  };
}

export function buildShortcutsOptions(
  sources: UiBindingSources,
  content: ReturnType<typeof useWorkspaceContentActions>,
  command: ReturnType<typeof useWorkspaceCommandActions>,
  toggleSidebar: () => void,
): UseWorkspaceShortcutsOptions {
  const {
    dialogs,
    panels,
    preferences,
    searchState,
    collection,
    editorState,
    splitState,
    exportState,
    kanbanReturnRef,
    mobile,
    toggleViewLayout,
  } = sources;
  const { closeSplit } = content.splitActions;
  return {
    focusMode: preferences.focusMode,
    autoReadingMode: splitState.autoReadingMode,
    autoReadingAvailable: !splitState.splitNoteId,
    exitAutoReadingMode: splitState.exitAutoReadingMode,
    toggleAutoReadingMode: splitState.toggleAutoReadingMode,
    hasModalOpen: Boolean(
      searchState.commandOpen ||
      exportState.imageExportSnapshot ||
      dialogs.editingNotebook !== undefined ||
      dialogs.confirmRequest ||
      splitState.splitPickerOpen,
    ),
    // Escape 第 1 层：正文搜索高亮清除优先于退出沉浸模式。
    hasSearchHighlight: Boolean(searchState.inNoteSearchQuery.trim() || searchState.resultSearch),
    clearSearchHighlight: () => command.searchActions.handleClearInNoteSearch(),
    toggleSidebar,
    toggleFocusMode: preferences.toggleFocusMode,
    toggleTypewriterMode: preferences.toggleTypewriterMode,
    exitFocusMode: preferences.exitFocusMode,
    openCommandMenu: command.commands.openCommandMenu,
    openReplace: command.commands.openReplaceInCurrentNote,
    toggleViewLayout,
    isCardEditing:
      !mobile.isMobileViewport &&
      preferences.viewLayout === "cards" &&
      panels.cardEditingNoteId !== null,
    onExitCardEditing: () => {
      closeSplit();
      panels.setCardEditingNoteId(null);
      if (kanbanReturnRef.current) {
        panels.setKanbanOpen(true);
        kanbanReturnRef.current = false;
      }
    },
    hasSelection: collection.selectedNoteIds.size > 0,
    clearSelection: collection.clearNoteSelection,
    outlineOpen: editorState.outlineOpen,
    closeOutline: editorState.closeOutlineAndRestoreFocus,
    returnFocusToList: () => {
      if (kanbanReturnRef.current) {
        panels.setKanbanOpen(true);
        kanbanReturnRef.current = false;
        return;
      }
      if (mobile.isMobileViewport) {
        mobile.backMobilePage();
        return;
      }
      if (preferences.viewLayout === "three-column" && editorState.selectedId) {
        const row = document.querySelector<HTMLButtonElement>(
          `[data-note-id="${CSS.escape(editorState.selectedId)}"] .note-row`,
        );
        row?.focus();
      }
    },
  };
}

export function buildUiActionsOptions(
  sources: UiBindingSources,
  content: ReturnType<typeof useWorkspaceContentActions>,
  command: ReturnType<typeof useWorkspaceCommandActions>,
  toggleSidebar: () => void,
): WorkspaceUiActionsOptions {
  const {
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
    noteCreation,
    notebookEditor,
    toggleViewLayout,
    navigationIntentRef,
    kanbanReturnRef,
    cardGridScrollPositionRef,
    flushEditorDraftRef,
    mobile,
  } = sources;
  const { trashActions, kanbanData, collectionActions, splitActions } = content;
  const { navigation } = command;
  return {
    currentUserKey,
    isMobileViewport: mobile.isMobileViewport,
    viewLayout: preferences.viewLayout,
    selectedId: editorState.selectedId,
    splitNoteId: splitState.splitNoteId,
    selectedRef: editorState.selectedRef,
    splitSelectedRef: splitState.splitSelectedRef,
    outlineNavigateRef: editorState.outlineNavigateRef,
    splitOutlineNavigateRef: splitState.splitOutlineNavigateRef,
    navigationIntentRef,
    kanbanReturnRef,
    cardGridScrollPositionRef,
    flushEditorDraftRef,
    createNoteHere: noteCreation.createNoteHere,
    createNoteInInbox: noteCreation.createNoteInInbox,
    createNotebook: notebookEditor.createNotebook,
    setEditingNotebook: dialogs.setEditingNotebook,
    requestConfirm: dialogs.requestConfirm,
    deleteNotebook: collectionActions.deleteNotebook,
    setConfirmRequest: dialogs.setConfirmRequest,
    setSplitPickerOpen: splitState.setSplitPickerOpen,
    setEditorFocusNoteId: editorState.setEditorFocusNoteId,
    setCardEditingNoteId: panels.setCardEditingNoteId,
    setKanbanOpen: panels.setKanbanOpen,
    setTaskRefreshToken: taskData.setTaskRefreshToken,
    openMobileHome: mobile.openMobileHome,
    backMobilePage: mobile.backMobilePage,
    closeOutline: editorState.closeOutline,
    closeSplit: splitActions.closeSplit,
    handleMoveNotesToNotebook: collectionActions.handleMoveNotesToNotebook,
    handleNoteSwipeAction: trashActions.handleNoteSwipeAction,
    changeQuery: navigation.changeQuery,
    revealCreatedNote: noteCreation.revealCreatedNote,
    refreshNotebooks: notebookData.refreshNotebooks,
    notifyInfo: notices.notifyInfo,
    notifyWarning: notices.notifyWarning,
    notifyError: notices.notifyError,
    noteInteractions: {
      isMobileViewport: mobile.isMobileViewport,
      openInSplit: splitActions.openInSplit,
      locateSearchResult: command.searchActions.locateSearchResult,
      notesRef: collection.notesRef,
      noteSelectionRef: collection.noteSelectionRef,
      toggleNoteSelection: collection.toggleNoteSelection,
      splitNoteId: splitState.splitNoteId,
      activePane: splitState.activePane,
      selectedId: editorState.selectedId,
      setActivePane: splitState.setActivePane,
      setEditorFocusNoteId: editorState.setEditorFocusNoteId,
      flushSecondaryDraft: splitActions.flushSecondaryDraft,
      setSplitNoteId: splitState.setSplitNoteId,
      selectNote: editorState.selectNote,
      setNoteSelectionAnchor: collection.setNoteSelectionAnchor,
      openMobileNote: mobile.openMobileNote,
      setCardEditingNoteId: panels.setCardEditingNoteId,
    },
    contextMenu: {
      openWorkspaceMenu,
      searchRef: searchState.searchRef,
      changeQuery: navigation.changeQuery,
      openKanbanNote: navigation.openKanbanNote,
      handleToggleFavoriteKanbanCard: kanbanData.handleToggleFavoriteCard,
      kanbanColumnsRef: kanbanData.kanbanColumnsRef,
      handleMoveKanbanCard: kanbanData.handleMoveCard,
      handleRemoveKanbanCard: kanbanData.handleRemoveCard,
      handleTrashKanbanCard: kanbanData.handleTrashCard,
      handleCreateNoteInKanbanColumn: kanbanData.handleCreateNoteInColumn,
      notesRef: collection.notesRef,
      pendingTrashCount: collection.pendingTrashCount,
      emptyingTrash: collection.emptyingTrash,
      view: collection.view,
      selectedNoteIds: collection.selectedNoteIds,
      clearNoteSelection: collection.clearNoteSelection,
      viewLayout: preferences.viewLayout,
      isMobileViewport: mobile.isMobileViewport,
      openInSplit: splitActions.openInSplit,
      handleNoteSwipeAction: trashActions.handleNoteSwipeAction,
      restoreSelectedNotes: trashActions.restoreSelectedNotes,
      deleteSelectedNotes: trashActions.deleteSelectedNotes,
      handleToggleFavoriteNote: (target: NoteSummary) =>
        collectionActions.handleToggleFavoriteNote(target),
      handleAddExistingNoteToKanban: kanbanData.handleAddExistingNote,
      notebooks: notebookData.notebooks,
      selectNotebook: navigation.selectNotebook,
      createNoteInNotebook: noteCreation.createNoteInNotebook,
      sidebarCollapsed: preferences.sidebarCollapsed,
      selectView: navigation.selectView,
      handleCollapseSidebar: toggleSidebar,
      closeOutline: editorState.closeOutlineAndRestoreFocus,
      query: collection.query,
      totalNotes: collection.totalNotes,
      toggleViewLayout,
      emptyTrash: trashActions.emptyTrash,
    },
  };
}
