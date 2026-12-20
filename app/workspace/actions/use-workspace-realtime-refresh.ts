import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../core/query-keys";
import { useCallback, type Dispatch, type SetStateAction } from "react";
import type { WorkspaceChangeMessage } from "../../../shared/realtime";
import {
  accumulateRealtimeRefresh,
  emptyRealtimeRefreshPlan,
  type RealtimeRefreshPlan,
} from "../realtime-refresh";
import { useWorkspaceRealtime } from "../use-realtime";
type Ref<T> = { current: T };
type Setter<T> = Dispatch<SetStateAction<T>>;
export function useWorkspaceRealtimeRefresh({
  currentUserKey,
  ready,
  pendingRealtimeRefreshRef,
  realtimeRefreshTimerRef,
  deferredQuery,
  memosOpen,
  setMemoRefreshToken,
  setTaskRefreshToken,
  setKanbanRefreshToken,
  refreshNotebooks,
  reloadNotes,
  invalidateInactiveNoteLists,
  activeNoteIdRef,
  splitNoteIdRef,
  refreshSelectedNoteFromRemote,
  refreshSplitNoteFromRemote,
  patchNoteFromRemote,
}: {
  currentUserKey: string;
  ready: boolean;
  pendingRealtimeRefreshRef: Ref<RealtimeRefreshPlan>;
  realtimeRefreshTimerRef: Ref<ReturnType<typeof setTimeout> | null>;
  deferredQuery: string;
  memosOpen: boolean;
  setMemoRefreshToken: Setter<number>;
  setTaskRefreshToken: Setter<number>;
  setKanbanRefreshToken: Setter<number>;
  refreshNotebooks: () => Promise<void>;
  reloadNotes: () => void;
  invalidateInactiveNoteLists: () => void;
  activeNoteIdRef: Ref<string | null>;
  splitNoteIdRef: Ref<string | null>;
  refreshSelectedNoteFromRemote: (id: string) => Promise<void>;
  refreshSplitNoteFromRemote: (id: string) => Promise<void>;
  patchNoteFromRemote: (id: string) => Promise<void>;
}) {
  const client = useQueryClient();
  const handleRealtimeChange = useCallback(
    (message?: WorkspaceChangeMessage) => {
      accumulateRealtimeRefresh(
        pendingRealtimeRefreshRef.current,
        message,
        Boolean(deferredQuery.trim()),
      );
      if (realtimeRefreshTimerRef.current !== null) return;
      realtimeRefreshTimerRef.current = setTimeout(() => {
        realtimeRefreshTimerRef.current = null;
        const next = pendingRealtimeRefreshRef.current;
        pendingRealtimeRefreshRef.current = emptyRealtimeRefreshPlan();
        if (next.memos && memosOpen) setMemoRefreshToken((value) => value + 1);
        if (next.memos || next.tasks || next.notes || next.noteIds.size || next.notebooks)
          void client.invalidateQueries({ queryKey: queryKeys.workbench(currentUserKey) });
        if (next.tasks) setTaskRefreshToken((value) => value + 1);
        if (next.kanban) setKanbanRefreshToken((value) => value + 1);
        if (next.notebooks) void refreshNotebooks();
        const activeId = activeNoteIdRef.current;
        const activeRefresh =
          activeId && (next.selected || next.noteIds.has(activeId))
            ? refreshSelectedNoteFromRemote(activeId)
            : null;
        if (next.notes) {
          // The list can retain the active note. Refresh its membership before
          // using that snapshot when a remote change moves it out of the view.
          if (activeRefresh) void activeRefresh.finally(reloadNotes);
          else reloadNotes();
        }
        if (next.noteIds.size) invalidateInactiveNoteLists();
        const currentSplitId = splitNoteIdRef.current;
        if (currentSplitId && (next.selected || next.noteIds.has(currentSplitId))) {
          void refreshSplitNoteFromRemote(currentSplitId);
        }
        for (const noteId of next.noteIds) {
          if (!next.notes && noteId !== activeId && noteId !== currentSplitId)
            void patchNoteFromRemote(noteId);
        }
      }, 50);
    },
    [
      client,
      currentUserKey,
      deferredQuery,
      memosOpen,
      activeNoteIdRef,
      pendingRealtimeRefreshRef,
      realtimeRefreshTimerRef,
      patchNoteFromRemote,
      refreshNotebooks,
      refreshSelectedNoteFromRemote,
      refreshSplitNoteFromRemote,
      reloadNotes,
      invalidateInactiveNoteLists,
      setKanbanRefreshToken,
      setMemoRefreshToken,
      setTaskRefreshToken,
      splitNoteIdRef,
    ],
  );
  useWorkspaceRealtime({ ready, onChange: handleRealtimeChange });
}
