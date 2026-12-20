import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../api";
import {
  cacheServerNote,
  invalidateNoteLists,
  patchCachedServerNote,
} from "../../core/query-cache";
import { queryKeys } from "../../core/query-keys";
import { NoteSaveEngine } from "../../services/note-save-engine";
import type {
  NoteSaveDraftStorage,
  NoteSaveHost,
  NoteSaveQueuePort,
  SaveState,
} from "../../services/note-save-model";
import type { Note, NoteSummary } from "../../../shared/types";
import {
  clearDraftRecovery,
  listMissingDraftNotes,
  noteMatchesDraft,
  rememberMissingDraft,
  writeDraftRecovery,
} from "./draft-recovery";

export type UseNoteSaveQueueOptions = {
  userId: string | null;
  selectedRef: React.MutableRefObject<Note | null>;
  notesRef: React.MutableRefObject<NoteSummary[]>;
  activeNoteIdRef: React.MutableRefObject<string | null>;
  noteOpeningRef?: React.MutableRefObject<Promise<void> | null>;
  splitNoteOpeningRef?: React.MutableRefObject<Promise<void> | null>;
  trashOperationsRef: React.MutableRefObject<Set<string>>;
  flushEditorDraftRef: React.MutableRefObject<() => void>;
  replaceList: (notes: NoteSummary[]) => void;
  setSelectedNote: (note: Note | null) => void;
  setToast: (toast: string) => void;
  splitSelectedRef?: React.MutableRefObject<Note | null>;
  splitNoteIdRef?: React.MutableRefObject<string | null>;
  setSplitSelectedNote?: (note: Note | null) => void;
  setSplitSaveState?: (state: SaveState) => void;
  onSearchableFieldsSaved?: () => void;
  onTaskContentChanged?: NoteSaveHost["onTaskContentChanged"];
};

const draftStorage: NoteSaveDraftStorage = {
  listMissing: listMissingDraftNotes,
  write: writeDraftRecovery,
  clear: clearDraftRecovery,
  rememberMissing: rememberMissingDraft,
  matchesDraft: noteMatchesDraft,
};

export function useNoteSaveQueue(options: UseNoteSaveQueueOptions) {
  const queryClient = useQueryClient();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const engine = useMemo(
    () =>
      new NoteSaveEngine({
        userId: options.userId,
        api,
        storage: draftStorage,
        host: {
          getSelectedNote: () => optionsRef.current.selectedRef.current,
          setSelectedNote: (note) => {
            optionsRef.current.selectedRef.current = note;
            optionsRef.current.setSelectedNote(note);
          },
          getActiveNoteId: () => optionsRef.current.activeNoteIdRef.current,
          getNoteOpening: () => optionsRef.current.noteOpeningRef?.current ?? null,
          getNotes: () => optionsRef.current.notesRef.current,
          replaceList: (notes) => optionsRef.current.replaceList(notes),
          getTrashOperations: () => optionsRef.current.trashOperationsRef.current,
          flushEditorDraft: () => optionsRef.current.flushEditorDraftRef.current(),
          setToast: (message) => optionsRef.current.setToast(message),
          getSplitSelectedNote: optionsRef.current.splitSelectedRef
            ? () => optionsRef.current.splitSelectedRef?.current ?? null
            : undefined,
          setSplitSelectedNote: optionsRef.current.splitSelectedRef
            ? (note) => {
                if (optionsRef.current.splitSelectedRef)
                  optionsRef.current.splitSelectedRef.current = note;
                optionsRef.current.setSplitSelectedNote?.(note);
              }
            : undefined,
          getSplitNoteId: optionsRef.current.splitNoteIdRef
            ? () => optionsRef.current.splitNoteIdRef?.current ?? null
            : undefined,
          getSplitNoteOpening: () => optionsRef.current.splitNoteOpeningRef?.current ?? null,
          setSplitSaveState: (state) => optionsRef.current.setSplitSaveState?.(state),
          onSearchableFieldsSaved: () => {
            void invalidateNoteLists(queryClient, options.userId);
            if (options.userId)
              void queryClient.invalidateQueries({
                queryKey: queryKeys.kanbanPrefix(options.userId),
              });
            optionsRef.current.onSearchableFieldsSaved?.();
          },
          onTaskContentChanged: (task, canPatchEditor) =>
            optionsRef.current.onTaskContentChanged?.(task, canPatchEditor),
          cacheNote: (note) => {
            if (options.userId) cacheServerNote(queryClient, options.userId, note);
          },
          patchCachedNote: (noteId, patch) => {
            if (options.userId) patchCachedServerNote(queryClient, options.userId, noteId, patch);
          },
          removeCachedNote: (noteId) => {
            if (options.userId)
              queryClient.removeQueries({
                queryKey: queryKeys.notes.detail(options.userId, noteId),
              });
          },
        },
      }),
    [options.userId, queryClient],
  );
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const pendingSavesRef = useMemo(() => ({ current: engine.pendingSaves }), [engine]);
  const failedSavesRef = useMemo(() => ({ current: engine.failedSaves }), [engine]);

  useEffect(() => {
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!engine.hasUnsavedWork()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") void engine.flushPendingSaves("keepalive");
    };
    const flushWhenUnloading = () => {
      void engine.flushPendingSaves("keepalive");
    };
    const retryWhenOnline = () => {
      void engine.retryFailedSaves();
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    document.addEventListener("visibilitychange", flushWhenHidden);
    window.addEventListener("pagehide", flushWhenUnloading);
    window.addEventListener("online", retryWhenOnline);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      document.removeEventListener("visibilitychange", flushWhenHidden);
      window.removeEventListener("pagehide", flushWhenUnloading);
      window.removeEventListener("online", retryWhenOnline);
      engine.dispose();
    };
  }, [engine]);

  return {
    saveState: snapshot.saveState,
    setSaveState: engine.setSaveState,
    pendingSavesRef,
    failedSavesRef,
    missingDraftNotes: snapshot.missingDraftNotes,
    persist: engine.persist,
    runSave: engine.runSave,
    saveImmediately: engine.saveImmediately,
    saveFavorite: engine.saveFavorite,
    moveNoteToNotebook: engine.moveNoteToNotebook,
    toggleNoteTask: engine.toggleNoteTask,
    deleteNotebookAndMoveNotes: engine.deleteNotebookAndMoveNotes,
    saveNoteNow: engine.saveNoteNow,
    cancelSaveTimer: engine.cancelSaveTimer,
    flushPendingSaves: engine.flushPendingSaves,
    flushDraftRecoveries: engine.flushDraftRecoveries,
    retryFailedSaves: engine.retryFailedSaves,
    hasUnsavedWork: engine.hasUnsavedWork,
    markNoteMissing: engine.markNoteMissing,
    clearPendingForNote: engine.clearPendingForNote,
  } satisfies NoteSaveQueuePort;
}
