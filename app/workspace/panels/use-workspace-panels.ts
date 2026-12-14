import { useRef } from "react";
import { useWorkspaceUISlice } from "../workspace-ui-store";

export function useWorkspacePanels() {
  const {
    workbenchOpen,
    setWorkbenchOpen,
    tasksOpen,
    kanbanOpen,
    memosOpen,
    memoRefreshToken,
    cardEditingNoteId,
    setTasksOpen,
    setKanbanOpen,
    setMemosOpen,
    setMemoRefreshToken,
    setCardEditingNoteId,
  } = useWorkspaceUISlice((state) => ({
    workbenchOpen: state.destination === "workbench",
    setWorkbenchOpen: state.setWorkbenchOpen,
    tasksOpen: state.destination === "tasks",
    kanbanOpen: state.destination === "kanban",
    memosOpen: state.destination === "memos",
    memoRefreshToken: state.memoRefreshToken,
    cardEditingNoteId: state.cardEditingNoteId,
    setTasksOpen: state.setTasksOpen,
    setKanbanOpen: state.setKanbanOpen,
    setMemosOpen: state.setMemosOpen,
    setMemoRefreshToken: state.setMemoRefreshToken,
    setCardEditingNoteId: state.setCardEditingNoteId,
  }));
  const mobileEditorVisitedRef = useRef(false);

  return {
    workbenchOpen,
    setWorkbenchOpen,
    tasksOpen,
    setTasksOpen,
    kanbanOpen,
    setKanbanOpen,
    memosOpen,
    setMemosOpen,
    memoRefreshToken,
    setMemoRefreshToken,
    cardEditingNoteId,
    setCardEditingNoteId,
    mobileEditorVisitedRef,
  };
}
