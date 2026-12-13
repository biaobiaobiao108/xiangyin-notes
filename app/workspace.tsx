import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useContextMenu } from "./context-menu";
import { type NoteView, type User } from "../shared/types";
import { emptyRealtimeRefreshPlan, type RealtimeRefreshPlan } from "./workspace/realtime-refresh";
import {
  useMobileNavigation,
  type MobileListContext,
  type MobilePage,
} from "./workspace/use-mobile-navigation";
import { useNotices } from "./workspace/use-notices";
import { useThemePreference } from "./theme";
import { useWorkspacePreferences } from "./workspace/use-workspace-preferences";
import { useWorkspaceTaskData } from "./workspace/panels/use-workspace-task-data";
import { useWorkspaceNotebookData } from "./workspace/use-workspace-notebook-data";
import { useWorkspaceSession } from "./workspace/use-workspace-session";
import { useWorkspaceSplitState } from "./workspace/split/use-workspace-split-state";
import { WorkspaceLayout } from "./workspace/workspace-layout";
import { useWorkspaceDialogs } from "./workspace/use-workspace-dialogs";
import { useWorkspacePanels } from "./workspace/panels/use-workspace-panels";
import { useWorkspaceCollectionState } from "./workspace/notes/use-workspace-collection-state";
import { useWorkspaceEditorState } from "./workspace/use-workspace-editor-state";
import { useWorkspaceSearchState } from "./workspace/commands/use-workspace-search-state";
import { useWorkspacePersistence } from "./workspace/drafts/use-workspace-persistence";
import { useWorkspaceRuntime } from "./workspace/use-workspace-runtime";
import { WorkspaceUIStoreProvider } from "./workspace/workspace-ui-store";
import { AppQueryProvider } from "./core/query-provider";

export type { ViewLayout } from "./workspace/use-workspace-preferences";

export function Workspace() {
  const { ready, user, handleUnauthorized, connectionError, retry } = useWorkspaceSession();

  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("note")) return;
    // Start the editor download while the session and linked note load.
    void import("./editor").catch((error: unknown) => console.warn("预加载编辑器失败", error));
  }, []);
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
  return (
    <WorkspaceUIStoreProvider>
      <AppQueryProvider>
        <WorkspaceContentBody ready={ready} user={user} handleUnauthorized={handleUnauthorized} />
      </AppQueryProvider>
    </WorkspaceUIStoreProvider>
  );
}

function WorkspaceContentBody({ ready, user, handleUnauthorized }: WorkspaceContentProps) {
  const navigate = useNavigate();
  const { openMenu: openWorkspaceMenu, menu: workspaceMenu } = useContextMenu();
  const dialogs = useWorkspaceDialogs();
  const panels = useWorkspacePanels();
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
  const searchState = useWorkspaceSearchState();
  const collection = useWorkspaceCollectionState();
  const taskData = useWorkspaceTaskData(panels.tasksOpen, userId);
  const editorState = useWorkspaceEditorState({
    focusMode: preferences.focusMode,
    navigationIntentRef,
    setMemosOpen: panels.setMemosOpen,
    setInNoteSearchQuery: searchState.setInNoteSearchQuery,
    setResultSearch: searchState.setResultSearch,
    setTaskNavigation: taskData.setTaskNavigation,
    clearNoteSelection: collection.clearNoteSelection,
    flushEditorDraftRef,
    setCardEditingNoteId: panels.setCardEditingNoteId,
  });

  const searchOriginRef = useRef<{ view: NoteView; notebookId?: string } | null>(null);
  const cardGridScrollPositionRef = useRef(new Map<string, number>());
  const editorRegionRef = useRef<HTMLElement | null>(null);
  const mobileRestoreRef = useRef<(context: MobileListContext, page: MobilePage) => void>(
    () => undefined,
  );
  const mobile = useMobileNavigation(
    {
      view: collection.view,
      notebookId: collection.notebookId,
      query: collection.query,
      noteId: editorState.selectedId,
      searchOrigin: searchOriginRef.current,
      tasksOpen: panels.tasksOpen,
      kanbanOpen: panels.kanbanOpen,
      memosOpen: panels.memosOpen,
    },
    (context, page) => mobileRestoreRef.current(context, page),
  );
  const kanbanReturnRef = useRef(false);
  const notices = useNotices();
  const notebookData = useWorkspaceNotebookData({
    userId,
    trashOperationsRef: collection.trashOperationsRef,
    emptyingTrashRef: collection.emptyingTrashRef,
    notifyError: notices.notifyError,
  });
  const realtimeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRealtimeRefreshRef = useRef<RealtimeRefreshPlan>(emptyRealtimeRefreshPlan());
  const splitState = useWorkspaceSplitState(editorState.selectedIdRef);

  const toggleViewLayout = useCallback(() => {
    if (window.matchMedia("(max-width: 900px)").matches) return;
    preferences.setViewLayout((current) => {
      const next = current === "cards" ? "three-column" : "cards";
      if (next !== "cards") splitState.closeSplitRef.current();
      try {
        localStorage.setItem("xiangying_view_layout", next);
      } catch {}
      return next;
    });
    collection.playListTransition();
  }, [collection, preferences, splitState.closeSplitRef]);

  const persistence = useWorkspacePersistence({
    userId,
    flushEditorDraftRef,
    selectedRef: editorState.selectedRef,
    notesRef: collection.notesRef,
    activeNoteIdRef: editorState.activeNoteIdRef,
    noteOpeningRef: editorState.noteOpeningRef,
    splitSelectedRef: splitState.splitSelectedRef,
    splitNoteIdRef: splitState.splitNoteIdRef,
    splitNoteOpeningRef: splitState.splitNoteOpeningRef,
    splitMarkdownReaderRef: splitState.splitMarkdownReaderRef,
    trashOperationsRef: collection.trashOperationsRef,
    replaceList: collection.replaceList,
    setSelectedNoteMetadata: editorState.setSelectedNoteMetadata,
    setSplitSelectedNoteMetadata: splitState.setSplitSelectedNoteMetadata,
    splitSaveState: splitState.splitSaveState,
    setSplitSaveState: splitState.setSplitSaveState,
    setNoteReloadToken: editorState.setNoteReloadToken,
    setSplitNoteReloadToken: splitState.setSplitNoteReloadToken,
    handleSearchableFieldsSaved: collection.handleSearchableFieldsSaved,
    notifyError: notices.notifyError,
    setTaskRefreshToken: taskData.setTaskRefreshToken,
  });

  const runtime = useWorkspaceRuntime({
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
    setNoteReloadToken: editorState.setNoteReloadToken,
  });

  return (
    <WorkspaceLayout
      currentUserKey={currentUserKey}
      handleUnauthorized={handleUnauthorized}
      mobile={mobile}
      themePreference={themePreference}
      collection={collection}
      taskData={taskData}
      kanbanData={runtime.kanbanData}
      editorState={editorState}
      editorDrafts={persistence.editorDrafts}
      registerTaskToggle={persistence.registerTaskToggle}
      splitState={splitState}
      notebookData={notebookData}
      notices={notices}
      lifecycle={runtime.lifecycle}
      noteList={runtime.noteList}
      noteCreation={runtime.noteCreation}
      notebookEditor={runtime.notebookEditor}
      noteSync={runtime.noteSync}
      trashActions={runtime.trashActions}
      collectionActions={runtime.collectionActions}
      splitActions={runtime.splitActions}
      navigation={runtime.navigation}
      commands={runtime.commands}
      searchActions={runtime.searchActions}
      wikiActions={runtime.wikiActions}
      taskActions={runtime.taskActions}
      uiActions={runtime.uiActions}
      saveQueue={persistence.saveQueue}
      exportState={runtime.exportState}
      dialogs={dialogs}
      workspaceMenu={workspaceMenu}
      onNoteChange={runtime.onNoteChange}
      kanbanReturnRef={kanbanReturnRef}
      editorRegionRef={editorRegionRef}
      cardGridScrollPositionRef={cardGridScrollPositionRef}
      splitMarkdownReaderRef={splitState.splitMarkdownReaderRef}
      splitMarkdownDirtyNoteRef={splitState.splitMarkdownDirtyNoteRef}
      trashOperationsRef={collection.trashOperationsRef}
    />
  );
}
