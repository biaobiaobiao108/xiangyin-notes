import { useTrashActions } from "./use-trash-actions";
import { useWorkspaceCollectionActions } from "./use-workspace-collection-actions";
import { useWorkspaceKanbanData } from "../panels/use-workspace-kanban-data";
import { useWorkspaceSplit } from "../split/use-workspace-split";
import { useWorkspaceTaskActions } from "./use-workspace-task-actions";
import { useWorkspaceWikiLinks } from "./use-workspace-wiki-links";
import {
  buildCollectionActionsOptions,
  buildTrashActionsOptions,
} from "./workspace-action-builders";
import type { ContentActionSources } from "./workspace-action-types";

/** Owns note mutations, collection actions, split editing and secondary content panels. */
export function useWorkspaceContentActions(sources: ContentActionSources) {
  const {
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
    mobile,
    persistRef,
    flushEditorDraftRef,
  } = sources;

  const trashActions = useTrashActions(buildTrashActionsOptions(sources));

  const kanbanData = useWorkspaceKanbanData({
    userId,
    kanbanOpen: panels.kanbanOpen,
    notebooks: notebookData.notebooks,
    notifyError: notices.notifyError,
    notifyInfo: notices.notifyInfo,
    onTrashCard: trashActions.trashNote,
    refreshNotebooks: notebookData.refreshNotebooks,
    onToggleFavoriteNote: (target) => collectionActions.handleToggleFavoriteNote(target),
  });

  const collectionActions = useWorkspaceCollectionActions(
    buildCollectionActionsOptions(sources, {
      setKanbanRefreshToken: kanbanData.setKanbanRefreshToken,
      trashNotes: trashActions.trashNotes,
    }),
  );

  const splitActions = useWorkspaceSplit({
    userId,
    ready,
    splitNoteId: splitState.splitNoteId,
    splitNoteIdRef: splitState.splitNoteIdRef,
    splitSelectedRef: splitState.splitSelectedRef,
    splitLoadRequestRef: splitState.splitLoadRequestRef,
    splitNoteOpeningRef: splitState.splitNoteOpeningRef,
    splitAbortRef: splitState.splitAbortRef,
    splitMarkdownReaderRef: splitState.splitMarkdownReaderRef,
    splitMarkdownDirtyNoteRef: splitState.splitMarkdownDirtyNoteRef,
    closeSplitRef: splitState.closeSplitRef,
    pendingSavesRef: saveQueue.pendingSavesRef,
    failedSavesRef: saveQueue.failedSavesRef,
    markNoteMissing: saveQueue.markNoteMissing,
    clearPendingForNote: saveQueue.clearPendingForNote,
    persistRef,
    persist: saveQueue.persist,
    trashOperationsRef: collection.trashOperationsRef,
    notesRef: collection.notesRef,
    notebooks: notebookData.notebooks,
    setSplitIsNoteLoading: splitState.setSplitIsNoteLoading,
    setSplitSaveState: splitState.setSplitSaveState,
    setSplitNoteId: splitState.setSplitNoteId,
    setSplitSelectedNote: splitState.setSplitSelectedNote,
    setSplitNoteReloadToken: splitState.setSplitNoteReloadToken,
    setActivePane: splitState.setActivePane,
    setResultSearch: searchState.setResultSearch,
    requestConfirm: dialogs.requestConfirm,
    notifyWarning: notices.notifyWarning,
    isMobileViewport: mobile.isMobileViewport,
    viewLayout: preferences.viewLayout,
    cardEditingNoteId: panels.cardEditingNoteId,
    selectedId: editorState.selectedId,
    setCardEditingNoteId: panels.setCardEditingNoteId,
    selectNote: editorState.selectNote,
    setSplitPickerOpen: splitState.setSplitPickerOpen,
    setEditorFocusNoteId: editorState.setEditorFocusNoteId,
    setSidebarCollapsed: preferences.setSidebarCollapsed,
    replaceList: collection.replaceList,
  });

  const taskActions = useWorkspaceTaskActions({
    flushEditorDraftRef,
    flushSecondaryDraft: splitActions.flushSecondaryDraft,
    selectedRef: editorState.selectedRef,
    splitSelectedRef: splitState.splitSelectedRef,
    setQuery: collection.setQuery,
    setView: collection.setView,
    setNotebookId: collection.setNotebookId,
    splitNoteId: splitState.splitNoteId,
    closeSplit: splitActions.closeSplit,
    setCardEditingNoteId: panels.setCardEditingNoteId,
    viewLayout: preferences.viewLayout,
    selectNote: editorState.selectNote,
    setTaskNavigation: taskData.setTaskNavigation,
    setTaskRefreshToken: taskData.setTaskRefreshToken,
    taskNavigationTokenRef: taskData.taskNavigationTokenRef,
    openMobileNote: mobile.openMobileNote,
    taskMutationsInFlightRef: taskData.taskMutationsInFlightRef,
    setTaskBusy: taskData.setTaskBusy,
    applyTaskToggle: taskData.applyTaskToggle,
    flushPendingSaves: saveQueue.flushPendingSaves,
    hasUnsavedWork: saveQueue.hasUnsavedWork,
    toggleNoteTask: saveQueue.toggleNoteTask,
    notifyWarning: notices.notifyWarning,
    notifyError: notices.notifyError,
  });

  const wikiActions = useWorkspaceWikiLinks({
    view: collection.view,
    notebookId: collection.notebookId,
    notebooks: notebookData.notebooks,
    deferredQuery: collection.deferredQuery,
    listScopeRef: collection.listScopeRef,
    notesRef: collection.notesRef,
    replaceList: collection.replaceList,
    setTotalNotes: collection.setTotalNotes,
    refreshNotebooks: notebookData.refreshNotebooks,
    selectedId: editorState.selectedId,
    splitNoteId: splitState.splitNoteId,
    selectNote: editorState.selectNote,
    setActivePane: splitState.setActivePane,
    setSplitNoteId: splitState.setSplitNoteId,
    flushSecondaryDraft: splitActions.flushSecondaryDraft,
    notifyError: notices.notifyError,
  });

  return { trashActions, kanbanData, collectionActions, splitActions, taskActions, wikiActions };
}
