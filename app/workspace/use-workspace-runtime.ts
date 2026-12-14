import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { NavigateFunction } from "react-router";
import type { NoteView } from "../../shared/types";
import type { useContextMenu } from "../context-menu";
import type { ThemePreference } from "../theme";
import type { RealtimeRefreshPlan } from "./realtime-refresh";
import type { MobileListContext, MobilePage, useMobileNavigation } from "./use-mobile-navigation";
import type { useNotices } from "./use-notices";
import { useWorkspaceActions } from "./actions/use-workspace-actions";
import type { useWorkspaceCollectionState } from "./notes/use-workspace-collection-state";
import type { useWorkspaceDialogs } from "./use-workspace-dialogs";
import type { useWorkspaceEditorState } from "./use-workspace-editor-state";
import { useWorkspaceExport } from "./actions/use-workspace-export";
import { useWorkspaceLifecycle } from "./use-workspace-lifecycle";
import { useWorkspaceNoteRuntime } from "./notes/use-workspace-note-runtime";
import type { useWorkspaceNotebookData } from "./use-workspace-notebook-data";
import { useWorkspaceNotebookEditor } from "./use-workspace-notebook-editor";
import type { useWorkspacePanels } from "./panels/use-workspace-panels";
import type { useWorkspacePersistence } from "./drafts/use-workspace-persistence";
import type { useWorkspacePreferences } from "./use-workspace-preferences";
import type { useWorkspaceSearchState } from "./commands/use-workspace-search-state";
import type { useWorkspaceSplitState } from "./split/use-workspace-split-state";
import type { useWorkspaceTaskData } from "./panels/use-workspace-task-data";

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
  const { editingNotebook, setEditingNotebook } = dialogs;
  const { setTasksOpen, setKanbanOpen, setMemosOpen, setCardEditingNoteId } = panels;
  const { focusMode } = preferences;
  const { setView, setNotebookId, setQuery } = collection;
  const {
    selectedId,
    setSelectedNote,
    selectedRef,
    noteLoadRequestRef,
    noteAbortRef,
    isNoteLoading,
    setOutlineOpen,
    resetOutline,
    selectNote,
  } = editorState;
  const { isMobileViewport, mobilePage, openMobileList } = mobile;
  const { notifyError, notifyWarning, notifyInfo } = notices;
  const { setNotebooks, refreshNotebooks, invalidateNotebookRequests } = notebookData;
  const { autoReadingMode, setAutoReadingMode } = splitState;
  const { saveQueue, persistRef } = persistence;
  const { editorDrafts } = persistence;
  const { flushPendingSaves, flushDraftRecoveries, hasUnsavedWork } = saveQueue;

  const exportState = useWorkspaceExport({
    activePane: splitState.splitNoteId && !isMobileViewport ? splitState.activePane : "primary",
    splitSelectedRef: splitState.splitSelectedRef,
    splitIsNoteLoading: splitState.splitIsNoteLoading,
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

  const noteRuntime = useWorkspaceNoteRuntime({
    userId,
    ready,
    initialLinkedNoteId,
    pendingLinkedNoteRef,
    navigate,
    collection,
    editorState,
    splitState,
    notebookData,
    notices,
    mobile,
    persistence,
    dialogs,
    setWorkbenchOpen: panels.setWorkbenchOpen,
    setMemosOpen,
    setCardEditingNoteId,
    flushEditorDraftRef,
    searchOriginRef,
  });
  const { noteList } = noteRuntime;

  const lifecycle = useWorkspaceLifecycle({
    ready,
    focusMode,
    autoReadingMode,
    isMobileViewport,
    mobilePage,
    isNoteLoading,
    selectedId,
    refreshNotebooks,
    reloadNotes: noteList.reload,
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
    setWorkbenchOpen: panels.setWorkbenchOpen,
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
    noteCreation: noteRuntime.noteCreation,
    notebookEditor,
    noteSync: noteRuntime.noteSync,
    listChanges: noteRuntime.listChanges,
    toggleViewLayout,
    invalidateCollections,
    reloadNotes: noteList.reload,
    clearTrashNoteListCaches: noteList.clearTrashNoteListCaches,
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
    onNoteChange: noteRuntime.onNoteChange,
    noteCreation: noteRuntime.noteCreation,
    notebookEditor,
    noteSync: noteRuntime.noteSync,
    ...actions,
  };
}
