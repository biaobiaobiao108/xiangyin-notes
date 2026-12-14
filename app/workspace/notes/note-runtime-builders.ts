import type { MutableRefObject } from "react";
import type { NavigateFunction } from "react-router";
import type { NoteView } from "../../../shared/types";
import type { useWorkspaceCollectionState } from "./use-workspace-collection-state";
import type { useWorkspaceDialogs } from "../use-workspace-dialogs";
import type { useWorkspaceEditorState } from "../use-workspace-editor-state";
import type { useWorkspaceNotebookData } from "../use-workspace-notebook-data";
import type { useNotices } from "../use-notices";
import type { useWorkspacePersistence } from "../drafts/use-workspace-persistence";
import type { useWorkspaceSplitState } from "../split/use-workspace-split-state";
import type { useMobileNavigation } from "../use-mobile-navigation";
import type { useWorkspaceNoteList } from "./use-workspace-note-list";

export type UseWorkspaceNoteRuntimeOptions = {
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
  setWorkbenchOpen?: (v: boolean) => void;
  setMemosOpen: (value: boolean) => void;
  setCardEditingNoteId: React.Dispatch<React.SetStateAction<string | null>>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
};

export function buildNoteRuntimeSyncOptions(
  options: UseWorkspaceNoteRuntimeOptions,
  noteList: ReturnType<typeof useWorkspaceNoteList>,
  removeFromList: (noteId: string) => void,
) {
  const {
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
    setCardEditingNoteId,
  } = options;
  const { editorDrafts, saveQueue } = persistence;
  return {
    userId,
    ready,
    initialLinkedNoteId,
    pendingLinkedNoteRef,
    selectedRef: editorState.selectedRef,
    activeNoteIdRef: editorState.activeNoteIdRef,
    noteAbortRef: editorState.noteAbortRef,
    noteOpeningRef: editorState.noteOpeningRef,
    linkedSnapshotRef: editorState.linkedSnapshotRef,
    noteLoadRequestRef: editorState.noteLoadRequestRef,
    splitSelectedRef: splitState.splitSelectedRef,
    splitNoteIdRef: splitState.splitNoteIdRef,
    splitAbortRef: splitState.splitAbortRef,
    splitNoteOpeningRef: splitState.splitNoteOpeningRef,
    splitLoadRequestRef: splitState.splitLoadRequestRef,
    pendingSavesRef: saveQueue.pendingSavesRef,
    failedSavesRef: saveQueue.failedSavesRef,
    editorMarkdownDirtyNoteRef: editorDrafts.editorMarkdownDirtyNoteRef,
    splitMarkdownDirtyNoteRef: splitState.splitMarkdownDirtyNoteRef,
    notesRef: collection.notesRef,
    replaceList: collection.replaceList,
    setSelectedNote: editorState.setSelectedNote,
    setSplitSelectedNote: splitState.setSplitSelectedNote,
    setNoteReloadToken: editorState.setNoteReloadToken,
    setSplitNoteReloadToken: splitState.setSplitNoteReloadToken,
    setSaveState: saveQueue.setSaveState,
    setSplitSaveState: splitState.setSplitSaveState,
    setIsNoteLoading: editorState.setIsNoteLoading,
    setView: collection.setView,
    setNotebookId: collection.setNotebookId,
    setQuery: collection.setQuery,
    setCardEditingNoteId,
    selectNote: editorState.selectNote,
    openMobileNote: mobile.openMobileNote,
    closeSplitRef: splitState.closeSplitRef,
    markNoteMissing: saveQueue.markNoteMissing,
    clearPendingForNote: saveQueue.clearPendingForNote,
    removeFromList,
    invalidateCollections: notebookData.invalidateNotebookRequests,
    reloadNotes: noteList.reloadNotes,
    requestConfirm: dialogs.requestConfirm,
    notifyWarning: notices.notifyWarning,
    notifyError: notices.notifyError,
    navigate,
  };
}
