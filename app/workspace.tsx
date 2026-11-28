import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useContextMenu } from "./context-menu";
import { type Note, type NoteSummary, type NoteView, type User } from "../shared/types";
import { noteMetadataSnapshot, toNoteSummary } from "./workspace/helpers";
import { isMissingNoteError, useNoteSaveQueue } from "./workspace/use-note-save-queue";
import { emptyRealtimeRefreshPlan, type RealtimeRefreshPlan } from "./workspace/realtime-refresh";
import {
  useMobileNavigation,
  type MobileListContext,
  type MobilePage,
} from "./workspace/use-mobile-navigation";
import { useNotices } from "./workspace/use-notices";
import { useThemePreference } from "./theme";
import { useWorkspacePreferences } from "./workspace/use-workspace-preferences";
import { useWorkspaceTaskData } from "./workspace/use-workspace-task-data";
import { useWorkspaceNotebookData } from "./workspace/use-workspace-notebook-data";
import { useWorkspaceExport } from "./workspace/use-workspace-export";
import { useWorkspaceSession } from "./workspace/use-workspace-session";
import { useWorkspaceNoteCreation } from "./workspace/use-workspace-note-creation";
import { useSelectedNoteLoader } from "./workspace/use-selected-note-loader";
import { useWorkspaceListChanges } from "./workspace/use-workspace-list-changes";
import { useWorkspaceNotebookEditor } from "./workspace/use-workspace-notebook-editor";
import { useWorkspaceNoteList } from "./workspace/use-workspace-note-list";
import { useWorkspaceNoteChange } from "./workspace/use-workspace-note-change";
import { useWorkspaceNoteSync } from "./workspace/use-workspace-note-sync";
import { useWorkspaceLifecycle } from "./workspace/use-workspace-lifecycle";
import { useWorkspaceEditorDrafts } from "./workspace/use-workspace-editor-drafts";
import { useWorkspaceSplitState } from "./workspace/use-workspace-split-state";
import { WorkspaceLayout } from "./workspace/workspace-layout";
import { useWorkspaceDialogs } from "./workspace/use-workspace-dialogs";
import { useWorkspacePanels } from "./workspace/use-workspace-panels";
import { useWorkspaceCollectionState } from "./workspace/use-workspace-collection-state";
import { useWorkspaceEditorState } from "./workspace/use-workspace-editor-state";
import { useWorkspaceSearchState } from "./workspace/use-workspace-search-state";
import { useWorkspaceActions } from "./workspace/use-workspace-actions";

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
  const { editingNotebook, setEditingNotebook, requestConfirm } = dialogs;
  const panels = useWorkspacePanels();
  const {
    tasksOpen,
    setTasksOpen,
    kanbanOpen,
    setKanbanOpen,
    memosOpen,
    setMemosOpen,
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
  const { focusMode, setViewLayout } = preferences;
  const searchState = useWorkspaceSearchState();
  const { setInNoteSearchQuery, setResultSearch } = searchState;
  const collection = useWorkspaceCollectionState();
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
    setNotesReloadToken,
    handleSearchableFieldsSaved,
    listTransitionToken,
    playListTransition,
    playPendingListTransition,
    listRequestRef,
    listAbortRef,
    nextNotesCursorRef,
    trashOperationsRef,
    emptyingTrashRef,
    listScope,
    listScopeRef,
    clearNoteSelection,
    pruneNoteSelectionTo,
  } = collection;
  const taskData = useWorkspaceTaskData(tasksOpen);
  const { setTaskRefreshToken, setTaskNavigation } = taskData;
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
    setOutlineOpen,
    resetOutline,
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
  const { isMobileViewport, mobilePage, openMobileList, openMobileNote } = mobile;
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
    splitNoteIdRef,
    autoReadingMode,
    setAutoReadingMode,
    closeSplitRef,
    setSplitSelectedNote,
    splitSelectedRef,
    splitNoteOpeningRef,
    splitSaveState,
    setSplitSaveState,
    setSplitNoteReloadToken,
    splitLoadRequestRef,
    splitAbortRef,
    splitMarkdownReaderRef,
    splitMarkdownDirtyNoteRef,
    setSplitSelectedNoteMetadata,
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
  const { editorMarkdownDirtyNoteRef, flushActiveEditorDraft } = editorDrafts;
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
  void createNoteHere;
  void createNoteInInbox;
  void createNoteInNotebook;
  void createRecoveredNote;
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

  const {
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
  } = useWorkspaceActions({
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
      navigation={navigation}
      commands={commands}
      searchActions={searchActions}
      wikiActions={wikiActions}
      taskActions={taskActions}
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
