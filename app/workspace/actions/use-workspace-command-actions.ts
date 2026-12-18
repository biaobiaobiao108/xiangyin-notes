import { useWorkspaceCommands } from "../commands/use-workspace-commands";
import { useWorkspaceNavigation } from "../commands/use-workspace-navigation";
import { useWorkspaceSearch } from "../commands/use-workspace-search";
import type { CommandActionSources } from "./workspace-action-types";
import type { useWorkspaceContentActions } from "./use-workspace-content-actions";

type ContentActions = ReturnType<typeof useWorkspaceContentActions>;

export function useWorkspaceCommandActions(
  {
    ready,
    navigate,
    setThemePreference,
    panels,
    preferences,
    searchState,
    collection,
    editorState,
    editorDrafts,
    splitState,
    notices,
    lifecycle,
    saveQueue,
    exportState,
    noteCreation,
    toggleViewLayout,
    flushEditorDraftRef,
    navigationIntentRef,
    searchOriginRef,
    kanbanReturnRef,
    reloadNotes,
    mobile,
  }: CommandActionSources,
  content: ContentActions,
) {
  const { setTasksOpen, setKanbanOpen, setMemosOpen, setCardEditingNoteId } = panels;
  const { setSidebarCollapsed, viewLayout, toggleFocusMode, toggleTypewriterMode } = preferences;
  const { setCommandOpen, setCommandInitialQuery, setReplaceRequest, searchRef } = searchState;
  const {
    view,
    notebookId,
    query,
    queryDraft,
    setView,
    setNotebookId,
    setQuery,
    setQueryDraft,
    requestListTransition,
    deferredQuery,
  } = collection;
  const { selectedRef } = editorState;
  const { editorMarkdownReaderRef } = editorDrafts;
  const { splitNoteId, splitSelectedRef, activePane, toggleAutoReadingMode } = splitState;
  const { notifyError, notifyWarning, notifyInfo } = notices;
  const { pwaState } = lifecycle;
  const { flushPendingSaves, flushDraftRecoveries, hasUnsavedWork } = saveQueue;
  const { createNoteInInbox } = noteCreation;
  const {
    openMobileHome,
    openMobileList,
    openMobileWorkbench,
    openMobileTasks,
    openMobileKanban,
    openMobileMemos,
    openMobileNote,
    isMobileViewport,
  } = mobile;
  const { handleExportImage, handleExportNote, handleExportNoteZip, handleExportLibrary } =
    exportState;
  const { splitActions, trashActions, collectionActions } = content;
  const { flushSecondaryDraft, closeSplit, handleToggleSplit } = splitActions;
  const { moveToTrash, restoreFromTrash } = trashActions;
  const { toggleFavorite } = collectionActions;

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
    setWorkbenchOpen: panels.setWorkbenchOpen,
    setMemosOpen,
    setCardEditingNoteId,
    kanbanReturnRef,
    searchOriginRef,
    requestListTransition,
    refreshNotes: reloadNotes,
    openMobileList,
    openMobileWorkbench,
    openMobileTasks,
    openMobileKanban,
    openMobileMemos,
    openMobileNote,
    flushSecondaryDraft,
    flushPendingSaves,
    hasUnsavedWork,
    flushDraftRecoveries,
    notifyWarning,
    flushEditorDraftRef,
    splitNoteId,
    closeSplit,
    viewLayout,
    selectNote: editorState.selectNote,
  });
  const { openKanban, changeQuery } = navigation;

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
    handleExportNoteZip,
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

  const searchActions = useWorkspaceSearch({
    setCommandOpen,
    setCommandInitialQuery,
    selectedRef,
    notifyWarning,
    setResultSearch: searchState.setResultSearch,
    setInNoteSearchQuery: searchState.setInNoteSearchQuery,
    changeQuery,
    setSidebarCollapsed,
    setCardEditingNoteId,
    openMobileList,
    deferredQuery,
    searchMode: collection.searchMode,
    resultSearchTokenRef: searchState.resultSearchTokenRef,
    notesRef: collection.notesRef,
  });

  return { navigation, commands, searchActions };
}
