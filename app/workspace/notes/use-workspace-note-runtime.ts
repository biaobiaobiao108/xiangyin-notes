import type { Note, NoteSummary, NoteView } from "../../../shared/types";
import { noteMetadataSnapshot, toNoteSummary } from "../helpers";
import { useWorkspaceListChanges } from "./use-workspace-list-changes";
import { useWorkspaceNoteCreation } from "./use-workspace-note-creation";
import { useWorkspaceNoteChange } from "./use-workspace-note-change";
import { useWorkspaceNoteList } from "./use-workspace-note-list";
import { useWorkspaceNoteSync } from "./use-workspace-note-sync";
import { useSelectedNoteLoader } from "./use-selected-note-loader";
import {
  buildNoteRuntimeSyncOptions,
  type UseWorkspaceNoteRuntimeOptions,
} from "./note-runtime-builders";

const EMPTY_NOTE_LIST: NoteSummary[] = [];

export function useWorkspaceNoteRuntime(options: UseWorkspaceNoteRuntimeOptions) {
  const {
    userId,
    ready,
    pendingLinkedNoteRef,
    navigate,
    collection,
    editorState,
    splitState,
    notebookData,
    notices,
    mobile,
    persistence,
    setWorkbenchOpen,
    setMemosOpen,
    setCardEditingNoteId,
    flushEditorDraftRef,
    searchOriginRef,
  } = options;
  const { editorDrafts, saveQueue, persistRef, isMissingDraft } = persistence;

  const noteList = useWorkspaceNoteList({
    userId,
    view: collection.view,
    notebookId: collection.notebookId,
    deferredQuery: collection.deferredQuery,
    searchMode: collection.searchMode,
    listScope: collection.listScope,
    notebooks: notebookData.notebooks,
    notesReloadToken: collection.notesReloadToken,
    pendingTrashCount: collection.pendingTrashCount,
    emptyingTrash: collection.emptyingTrash,
    pendingLinkedNoteRef,
    nextNotesCursorRef: collection.nextNotesCursorRef,
    trashOperationsRef: collection.trashOperationsRef,
    selectedRef: editorState.selectedRef,
    activeNoteIdRef: editorState.activeNoteIdRef,
    selectedIdRef: editorState.selectedIdRef,
    isMissingDraft,
    missingDraftNotes: saveQueue.missingDraftNotes,
    notesRef: collection.notesRef,
    setHasMoreNotes: collection.setHasMoreNotes,
    setTotalNotes: collection.setTotalNotes,
    setSelectedId: editorState.setSelectedId,
    replaceList: collection.replaceList,
    pruneNoteSelectionTo: collection.pruneNoteSelectionTo,
    playPendingListTransition: collection.playPendingListTransition,
    notifyError: notices.notifyError,
    navigate,
  });

  const listStatus: "loading" | "ready" | "error" =
    collection.deferredQuery !== collection.query
      ? "loading"
      : noteList.loadedScope === collection.listScope
        ? "ready"
        : noteList.failedScope === collection.listScope
          ? "error"
          : "loading";
  const visibleNotes = listStatus === "ready" ? collection.notes : EMPTY_NOTE_LIST;

  const listChanges = useWorkspaceListChanges({
    notesRef: collection.notesRef,
    replaceList: collection.replaceList,
    setTotalNotes: collection.setTotalNotes,
    activeNoteIdRef: editorState.activeNoteIdRef,
    selectNote: editorState.selectNote,
    setCardEditingNoteId,
    splitNoteIdRef: splitState.splitNoteIdRef,
    closeSplitRef: splitState.closeSplitRef,
    removeNotesFromCaches: noteList.removeNotesFromCaches,
    listScopeRef: collection.listScopeRef,
    listScope: collection.listScope,
    nextNotesCursorRef: collection.nextNotesCursorRef,
    updatedPageBoundaryRef: noteList.updatedPageBoundaryRef,
    notebooks: notebookData.notebooks,
    view: collection.view,
    deferredQuery: collection.deferredQuery,
    notebookId: collection.notebookId,
    clearNoteSelection: collection.clearNoteSelection,
  });

  useSelectedNoteLoader({
    userId,
    ready,
    selectedId: editorState.selectedId,
    selectedRef: editorState.selectedRef,
    activeNoteIdRef: editorState.activeNoteIdRef,
    noteLoadRequestRef: editorState.noteLoadRequestRef,
    noteAbortRef: editorState.noteAbortRef,
    noteOpeningRef: editorState.noteOpeningRef,
    linkedSnapshotRef: editorState.linkedSnapshotRef,
    pendingSavesRef: saveQueue.pendingSavesRef,
    failedSavesRef: saveQueue.failedSavesRef,
    editorMarkdownDirtyNoteRef: editorDrafts.editorMarkdownDirtyNoteRef,
    markNoteMissing: saveQueue.markNoteMissing,
    trashOperationsRef: collection.trashOperationsRef,
    persistRef,
    flushEditorDraftRef,
    setEditorFocusNoteId: editorState.setEditorFocusNoteId,
    setIsNoteLoading: editorState.setIsNoteLoading,
    setNoteReloadToken: editorState.setNoteReloadToken,
    setSaveState: saveQueue.setSaveState,
    setSelectedNote: editorState.setSelectedNote,
    setSelectedId: editorState.setSelectedId,
    setCardEditingNoteId,
    notifyWarning: notices.notifyWarning,
    notifyError: notices.notifyError,
    navigate,
  });

  const onNoteChange = useWorkspaceNoteChange({
    selectedRef: editorState.selectedRef,
    notesRef: collection.notesRef,
    trashOperationsRef: collection.trashOperationsRef,
    replaceList: collection.replaceList,
    setSelectedNote: editorState.setSelectedNote,
    persist: saveQueue.persist,
  });

  const revealCreatedNote = (note: Note, target: { view: NoteView; notebookId?: string }) => {
    flushEditorDraftRef.current();
    setWorkbenchOpen?.(false);
    setMemosOpen(false);
    notebookData.invalidateNotebookRequests();
    noteList.invalidateAllNoteLists();
    searchOriginRef.current = null;
    collection.setView(target.view);
    collection.setNotebookId(target.notebookId);
    collection.setQuery("");
    const alreadyInList = collection.notesRef.current.some(
      (currentNote) => currentNote.id === note.id,
    );
    collection.replaceList([
      toNoteSummary(note),
      ...collection.notesRef.current.filter((currentNote) => currentNote.id !== note.id),
    ]);
    if (!alreadyInList) collection.setTotalNotes((value) => value + 1);
    collection.playListTransition();
    // 新建笔记不可能已在副栏；若状态被污染，先关闭副栏保全草稿再设主栏。
    if (splitState.splitNoteIdRef.current === note.id) {
      splitState.closeSplitRef.current();
    }
    editorState.setSelectedNote(noteMetadataSnapshot(note));
    editorState.setIsNoteLoading(false);
    editorState.selectedRef.current = note;
    editorState.activeNoteIdRef.current = note.id;
    saveQueue.clearPendingForNote(note.id);
    editorState.setEditorFocusNoteId(note.id);
    editorState.setSelectedId(note.id);
    setCardEditingNoteId(note.id);
    mobile.openMobileNote({ ...target, query: "", noteId: note.id, searchOrigin: null });
  };

  const noteSync = useWorkspaceNoteSync(
    buildNoteRuntimeSyncOptions(options, noteList, listChanges.removeFromList),
  );

  const noteCreation = useWorkspaceNoteCreation({
    view: collection.view,
    notebookId: collection.notebookId,
    notebooks: notebookData.notebooks,
    revealCreatedNote,
    flushEditorDraft: editorDrafts.flushActiveEditorDraft,
    refreshNotebooks: notebookData.refreshNotebooks,
    notifyError: notices.notifyError,
    navigate,
  });

  return {
    noteList: {
      visibleNotes,
      semanticNotice: noteList.semanticNotice,
      semanticConfigError: noteList.semanticConfigError,
      status: listStatus,
      total: collection.totalNotes,
      hasMore: collection.hasMoreNotes,
      loadMore: noteList.loadMoreNotes,
      loadMoreError: noteList.loadMoreError,
      isLoadingMore: noteList.isLoadingMore,
      reload: noteList.reloadNotes,
      clearTrashNoteListCaches: noteList.clearTrashNoteListCaches,
      invalidateInactiveNoteLists: noteList.invalidateInactiveNoteLists,
      invalidateAllNoteLists: noteList.invalidateAllNoteLists,
      scope: collection.listScope,
      transitionToken: collection.listTransitionToken,
    },
    listChanges,
    onNoteChange,
    noteCreation: { ...noteCreation, revealCreatedNote },
    noteSync,
  };
}
