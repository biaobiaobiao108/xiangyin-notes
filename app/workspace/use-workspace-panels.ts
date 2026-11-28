import { useCallback, useReducer, useRef, type SetStateAction } from "react";
import {
  initialWorkspaceDestinationState,
  workspaceDestinationReducer,
  type WorkspaceCollectionDestination,
} from "./workspace-destinations";

export function useWorkspacePanels() {
  const [state, dispatch] = useReducer(
    workspaceDestinationReducer,
    initialWorkspaceDestinationState,
  );
  const setPanel = useCallback(
    (destination: WorkspaceCollectionDestination, value: SetStateAction<boolean>) =>
      dispatch({ type: "set-panel", destination, value }),
    [],
  );
  const setTasksOpen = useCallback(
    (value: SetStateAction<boolean>) => setPanel("tasks", value),
    [setPanel],
  );
  const setKanbanOpen = useCallback(
    (value: SetStateAction<boolean>) => setPanel("kanban", value),
    [setPanel],
  );
  const setMemosOpen = useCallback(
    (value: SetStateAction<boolean>) => setPanel("memos", value),
    [setPanel],
  );
  const setMemoRefreshToken = useCallback(
    (value: SetStateAction<number>) => dispatch({ type: "update-memo-refresh", value }),
    [],
  );
  const setCardEditingNoteId = useCallback(
    (value: SetStateAction<string | null>) => dispatch({ type: "set-card-editing", value }),
    [],
  );
  const mobileEditorVisitedRef = useRef(false);

  return {
    tasksOpen: state.destination === "tasks",
    setTasksOpen,
    kanbanOpen: state.destination === "kanban",
    setKanbanOpen,
    memosOpen: state.destination === "memos",
    setMemosOpen,
    memoRefreshToken: state.memoRefreshToken,
    setMemoRefreshToken,
    cardEditingNoteId: state.cardEditingNoteId,
    setCardEditingNoteId,
    mobileEditorVisitedRef,
  };
}
