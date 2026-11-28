import { useRef, useState } from "react";

export function useWorkspacePanels() {
  const [tasksOpen, setTasksOpen] = useState(false);
  const [kanbanOpen, setKanbanOpen] = useState(false);
  const [memosOpen, setMemosOpen] = useState(false);
  const [memoRefreshToken, setMemoRefreshToken] = useState(0);
  const [cardEditingNoteId, setCardEditingNoteId] = useState<string | null>(null);
  const mobileEditorVisitedRef = useRef(false);

  return {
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
