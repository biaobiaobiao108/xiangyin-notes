import { useTrashActions } from "./use-trash-actions";
import { useWorkspaceCollectionActions } from "./use-workspace-collection-actions";
import { useWorkspaceKanbanData } from "../panels/use-workspace-kanban-data";
import { useWorkspaceSplit } from "../split/use-workspace-split";
import { useWorkspaceTaskActions } from "./use-workspace-task-actions";
import { useWorkspaceWikiLinks } from "./use-workspace-wiki-links";
import type { ContentActionSources } from "./workspace-action-types";

/** Owns note mutations, collection actions, split editing and secondary content panels. */
export function useWorkspaceContentActions({
  userId,
  ready,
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
  saveQueue,
  noteCreation,
  noteSync,
  listChanges,
  mobile,
  persistRef,
  reloadNotes,
  invalidateCollections,
  flushEditorDraftRef,
  searchOriginRef,
}: ContentActionSources) {
  const { requestConfirm } = dialogs;
  const { kanbanOpen, setCardEditingNoteId } = panels;
  const { viewLayout } = preferences;
  const { setResultSearch } = searchState;
  const {
    view,
    notebookId,
    setView,
    setNotebookId,
    setQuery,
    totalNotes,
    setTotalNotes,
    notesRef,
    replaceList,
    noteSelectionRef,
    clearNoteSelection,
    listScopeRef,
    requestListTransition,
    trashOperationsRef,
    pendingTrashCount,
    setPendingTrashCount,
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
    selectNote,
  } = editorState;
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
    setActivePane,
    setSplitPickerOpen,
    closeSplitRef,
  } = splitState;
  const { notebooks, setNotebooks, refreshNotebooks } = notebookData;
  const { notifyError, notifyWarning, notifyInfo } = notices;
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
  const { createRecoveredNote } = noteCreation;
  const { refreshSelectedNoteFromRemote, refreshSplitNoteFromRemote } = noteSync;
  const { removeFromList, removeManyFromList } = listChanges;
  const { isMobileViewport, openMobileNote } = mobile;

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
  const { trashNote, trashNotes } = trashActions;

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
  const { setKanbanRefreshToken } = kanbanData;
  const collectionActions = useWorkspaceCollectionActions({
    view,
    notebookId,
    notebooks,
    selectedRef,
    splitSelectedRef,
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
    setEditingNotebook: dialogs.setEditingNotebook,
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
    refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote,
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
  const { handleToggleFavoriteNote } = collectionActions;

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
    cardEditingNoteId: panels.cardEditingNoteId,
    selectedId,
    setCardEditingNoteId,
    selectNote,
    setSplitPickerOpen,
    setEditorFocusNoteId,
    setSidebarCollapsed: preferences.setSidebarCollapsed,
    replaceList,
  });
  const { flushSecondaryDraft, closeSplit } = splitActions;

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
    deferredQuery: collection.deferredQuery,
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

  return { trashActions, kanbanData, collectionActions, splitActions, taskActions, wikiActions };
}
