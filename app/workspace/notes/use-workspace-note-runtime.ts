import type { MutableRefObject } from "react";
import type { NavigateFunction } from "react-router";
import type { Note, NoteSummary, NoteView } from "../../../shared/types";
import { noteMetadataSnapshot, toNoteSummary } from "../helpers";
import type { useWorkspaceCollectionState } from "./use-workspace-collection-state";
import type { useWorkspaceDialogs } from "../use-workspace-dialogs";
import type { useWorkspaceEditorState } from "../use-workspace-editor-state";
import { useWorkspaceListChanges } from "./use-workspace-list-changes";
import { useWorkspaceNoteCreation } from "./use-workspace-note-creation";
import { useWorkspaceNoteChange } from "./use-workspace-note-change";
import { useWorkspaceNoteList } from "./use-workspace-note-list";
import { useWorkspaceNoteSync } from "./use-workspace-note-sync";
import type { useWorkspaceNotebookData } from "../use-workspace-notebook-data";
import type { useNotices } from "../use-notices";
import type { useWorkspacePersistence } from "../drafts/use-workspace-persistence";
import type { useWorkspaceSplitState } from "../split/use-workspace-split-state";
import type { useMobileNavigation } from "../use-mobile-navigation";
import { useSelectedNoteLoader } from "./use-selected-note-loader";

const EMPTY_NOTE_LIST: NoteSummary[] = [];

type Options = {
  userId: string | null;
  ready: boolean;
  initialLinkedNoteId: string | null;
  pendingLinkedNoteRef: MutableRefObject<string | null>;
  navigate: NavigateFunction;
  collection: ReturnType<typeof useWorkspaceCollectionState>;
  editorState: ReturnType<typeof useWorkspaceEditorState>;
  splitState: ReturnType<typeof useWorkspaceSplitState>;
  notebookData: ReturnType<typeof useWorkspaceNotebookData>;
  notices: ReturnType<typeof useNotices>;
  mobile: ReturnType<typeof useMobileNavigation>;
  persistence: ReturnType<typeof useWorkspacePersistence>;
  dialogs: ReturnType<typeof useWorkspaceDialogs>;
  setMemosOpen: (value: boolean) => void;
  setCardEditingNoteId: React.Dispatch<React.SetStateAction<string | null>>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
};

/** Owns note loading, list projection, draft persistence and remote reconciliation. */
export function useWorkspaceNoteRuntime({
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
  setMemosOpen,
  setCardEditingNoteId,
  flushEditorDraftRef,
  searchOriginRef,
}: Options) {
  const {
    view,
    setView,
    notebookId,
    setNotebookId,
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
    listTransitionToken,
    playListTransition,
    playPendingListTransition,
    nextNotesCursorRef,
    trashOperationsRef,
    listScope,
    listScopeRef,
    clearNoteSelection,
    pruneNoteSelectionTo,
  } = collection;
  const {
    selectedId,
    setSelectedId,
    selectedIdRef,
    setSelectedNote,
    selectedRef,
    activeNoteIdRef,
    noteLoadRequestRef,
    noteAbortRef,
    noteOpeningRef,
    setIsNoteLoading,
    setNoteReloadToken,
    setEditorFocusNoteId,
    selectNote,
  } = editorState;
  const { openMobileNote } = mobile;
  const { notifyError, notifyWarning } = notices;
  const { notebooks, refreshNotebooks } = notebookData;
  const {
    splitNoteIdRef,
    closeSplitRef,
    setSplitSelectedNote,
    splitSelectedRef,
    splitNoteOpeningRef,
    setSplitSaveState,
    setSplitNoteReloadToken,
    splitLoadRequestRef,
    splitAbortRef,
    splitMarkdownDirtyNoteRef,
  } = splitState;
  const { editorDrafts, saveQueue, persistRef, isMissingDraft } = persistence;
  const { editorMarkdownDirtyNoteRef, flushActiveEditorDraft } = editorDrafts;
  const {
    setSaveState,
    pendingSavesRef,
    failedSavesRef,
    missingDraftNotes,
    persist,
    markNoteMissing,
    clearPendingForNote,
  } = saveQueue;

  const noteList = useWorkspaceNoteList({
    userId,
    view,
    notebookId,
    deferredQuery,
    listScope,
    notebooks,
    notesReloadToken,
    pendingTrashCount: collection.pendingTrashCount,
    emptyingTrash: collection.emptyingTrash,
    pendingLinkedNoteRef,
    nextNotesCursorRef,
    trashOperationsRef,
    selectedRef,
    selectedIdRef,
    isMissingDraft,
    missingDraftNotes,
    notesRef,
    setHasMoreNotes,
    setTotalNotes,
    setSelectedId,
    replaceList,
    pruneNoteSelectionTo,
    playPendingListTransition,
    notifyError,
    navigate,
  });

  const listStatus: "loading" | "ready" | "error" =
    deferredQuery !== collection.query
      ? "loading"
      : noteList.loadedScope === listScope
        ? "ready"
        : noteList.failedScope === listScope
          ? "error"
          : "loading";
  const visibleNotes = listStatus === "ready" ? notes : EMPTY_NOTE_LIST;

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
    updatedPageBoundaryRef: noteList.updatedPageBoundaryRef,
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
    editorMarkdownDirtyNoteRef,
    markNoteMissing,
    trashOperationsRef,
    persistRef,
    flushEditorDraftRef,
    setEditorFocusNoteId,
    setIsNoteLoading,
    setNoteReloadToken,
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

  const revealCreatedNote = (note: Note, target: { view: NoteView; notebookId?: string }) => {
    flushEditorDraftRef.current();
    setMemosOpen(false);
    notebookData.invalidateNotebookRequests();
    noteList.invalidateAllNoteLists();
    searchOriginRef.current = null;
    setView(target.view);
    setNotebookId(target.notebookId);
    setQuery("");
    const alreadyInList = notesRef.current.some((currentNote) => currentNote.id === note.id);
    replaceList([
      toNoteSummary(note),
      ...notesRef.current.filter((currentNote) => currentNote.id !== note.id),
    ]);
    if (!alreadyInList) setTotalNotes((value) => value + 1);
    playListTransition();
    setSelectedNote(noteMetadataSnapshot(note));
    setIsNoteLoading(false);
    selectedRef.current = note;
    activeNoteIdRef.current = note.id;
    clearPendingForNote(note.id);
    setEditorFocusNoteId(note.id);
    setSelectedId(note.id);
    setCardEditingNoteId(note.id);
    openMobileNote({ ...target, query: "", noteId: note.id, searchOrigin: null });
  };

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
    invalidateCollections: notebookData.invalidateNotebookRequests,
    reloadNotes: noteList.reloadNotes,
    requestConfirm: dialogs.requestConfirm,
    notifyWarning,
    notifyError,
    navigate,
  });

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
  return {
    noteList: {
      visibleNotes,
      status: listStatus,
      total: totalNotes,
      hasMore: hasMoreNotes,
      loadMore: noteList.loadMoreNotes,
      loadMoreError: noteList.loadMoreError,
      isLoadingMore: noteList.isLoadingMore,
      reload: noteList.reloadNotes,
      invalidateInactiveNoteLists: noteList.invalidateInactiveNoteLists,
      invalidateAllNoteLists: noteList.invalidateAllNoteLists,
      scope: listScope,
      transitionToken: listTransitionToken,
    },
    listChanges,
    onNoteChange,
    noteCreation: { ...noteCreation, revealCreatedNote },
    noteSync,
  };
}
