import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { isMissingNoteError } from "../../services/note-save-engine";
import type { NoteSaveHost, NoteSaveQueuePort } from "../../services/note-save-model";
import type { RegisterTaskToggle } from "../../../shared/types";
import { useNoteSaveQueue } from "./use-note-save-queue";
import type { useWorkspaceCollectionState } from "../notes/use-workspace-collection-state";
import { useWorkspaceEditorDrafts } from "./use-workspace-editor-drafts";
import type { useWorkspaceEditorState } from "../use-workspace-editor-state";
import type { useWorkspaceSplitState } from "../split/use-workspace-split-state";
import type { useWorkspaceTaskData } from "../panels/use-workspace-task-data";

type EditorState = ReturnType<typeof useWorkspaceEditorState>;
type SplitState = ReturnType<typeof useWorkspaceSplitState>;
type CollectionState = ReturnType<typeof useWorkspaceCollectionState>;
type TaskData = ReturnType<typeof useWorkspaceTaskData>;

type UseWorkspacePersistenceOptions = {
  userId: string | null;
  flushEditorDraftRef: MutableRefObject<() => void>;
  selectedRef: EditorState["selectedRef"];
  notesRef: CollectionState["notesRef"];
  activeNoteIdRef: EditorState["activeNoteIdRef"];
  noteOpeningRef: EditorState["noteOpeningRef"];
  splitSelectedRef: SplitState["splitSelectedRef"];
  splitNoteIdRef: SplitState["splitNoteIdRef"];
  splitNoteOpeningRef: SplitState["splitNoteOpeningRef"];
  splitMarkdownReaderRef: SplitState["splitMarkdownReaderRef"];
  trashOperationsRef: CollectionState["trashOperationsRef"];
  replaceList: CollectionState["replaceList"];
  setSelectedNoteMetadata: EditorState["setSelectedNoteMetadata"];
  setSplitSelectedNoteMetadata: SplitState["setSplitSelectedNoteMetadata"];
  splitSaveState: SplitState["splitSaveState"];
  setSplitSaveState: SplitState["setSplitSaveState"];
  setNoteReloadToken: EditorState["setNoteReloadToken"];
  setSplitNoteReloadToken: SplitState["setSplitNoteReloadToken"];
  handleSearchableFieldsSaved: CollectionState["handleSearchableFieldsSaved"];
  notifyError: (message: string) => void;
  setTaskRefreshToken: TaskData["setTaskRefreshToken"];
};

export function useWorkspacePersistence({
  userId,
  flushEditorDraftRef,
  selectedRef,
  notesRef,
  activeNoteIdRef,
  noteOpeningRef,
  splitSelectedRef,
  splitNoteIdRef,
  splitNoteOpeningRef,
  splitMarkdownReaderRef,
  trashOperationsRef,
  replaceList,
  setSelectedNoteMetadata,
  setSplitSelectedNoteMetadata,
  splitSaveState,
  setSplitSaveState,
  setNoteReloadToken,
  setSplitNoteReloadToken,
  handleSearchableFieldsSaved,
  notifyError,
  setTaskRefreshToken,
}: UseWorkspacePersistenceOptions) {
  const persistRef = useRef<NoteSaveQueuePort["persist"]>(() => undefined);
  const editorDrafts = useWorkspaceEditorDrafts({
    flushEditorDraftRef,
    selectedRef,
    splitSelectedRef,
    splitMarkdownReaderRef,
    trashOperationsRef,
    persistRef,
  });

  const taskTogglesRef = useRef(new Map<string, Parameters<RegisterTaskToggle>[1]>());
  const registerTaskToggle = useCallback<RegisterTaskToggle>((noteId, apply) => {
    const editors = taskTogglesRef.current;
    editors.set(noteId, apply);
    return () => {
      if (editors.get(noteId) === apply) editors.delete(noteId);
    };
  }, []);

  const handleTaskContentChanged = useCallback<NonNullable<NoteSaveHost["onTaskContentChanged"]>>(
    (task, canPatchEditor) => {
      const { noteId } = task;
      if (canPatchEditor && taskTogglesRef.current.get(noteId)?.(task)) return;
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
    onTaskContentChanged: handleTaskContentChanged,
  });

  persistRef.current = saveQueue.persist;

  const taskSaveStateRef = useRef({ saveState: saveQueue.saveState, splitSaveState });
  useEffect(() => {
    const previous = taskSaveStateRef.current;
    const didSave =
      (saveQueue.saveState === "saved" && previous.saveState !== "saved") ||
      (splitSaveState === "saved" && previous.splitSaveState !== "saved");
    taskSaveStateRef.current = { saveState: saveQueue.saveState, splitSaveState };
    if (didSave) setTaskRefreshToken((value) => value + 1);
  }, [saveQueue.saveState, setTaskRefreshToken, splitSaveState]);

  const isMissingDraft = useCallback(
    (noteId: string) => isMissingNoteError(saveQueue.failedSavesRef.current.get(noteId)),
    [saveQueue.failedSavesRef],
  );

  return {
    editorDrafts,
    registerTaskToggle,
    saveQueue,
    persistRef,
    isMissingDraft,
  };
}
