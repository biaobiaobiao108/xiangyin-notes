import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { loadSelectedNoteSession, type SelectedNoteSessionOptions } from "./selected-note-session";

type UseSelectedNoteLoaderOptions = Omit<SelectedNoteSessionOptions, "queryClient"> & {
  ready: boolean;
  selectedId: string | null;
  noteAbortRef: MutableRefObject<AbortController | null>;
  noteOpeningRef: MutableRefObject<Promise<void> | null>;
};

export function useSelectedNoteLoader(options: UseSelectedNoteLoaderOptions) {
  const queryClient = useQueryClient();
  const optionsRef = useRef({ ...options, queryClient });
  optionsRef.current = { ...options, queryClient };
  const { userId, ready, selectedId } = options;

  const loadSelectedNote = useCallback((id: string) => {
    return loadSelectedNoteSession(optionsRef.current, id);
  }, []);

  useEffect(() => {
    const current = optionsRef.current;
    if (!ready || !selectedId) {
      current.flushEditorDraftRef.current();
      current.noteAbortRef.current?.abort();
      current.noteOpeningRef.current = null;
      current.activeNoteIdRef.current = null;
      current.selectedRef.current = null;
      current.setIsNoteLoading(false);
      current.setSelectedNote(null);
      return;
    }
    const opening = loadSelectedNote(selectedId);
    current.noteOpeningRef.current = opening;
    void opening.finally(() => {
      if (current.noteOpeningRef.current === opening) current.noteOpeningRef.current = null;
    });
  }, [loadSelectedNote, ready, selectedId, userId]);

  return loadSelectedNote;
}
