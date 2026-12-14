import { useCallback, useRef } from "react";
import type { NoteView } from "../../../shared/types";
import {
  applyWorkspaceQueryChange,
  navigateToKanbanNote,
  navigateToNotebook,
  navigateToView,
  openCollectionDestination,
  type UseWorkspaceNavigationOptions,
} from "./workspace-navigation-actions";

export function useWorkspaceNavigation(options: UseWorkspaceNavigationOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const selectView = useCallback((next: NoteView) => {
    navigateToView(optionsRef.current, next);
  }, []);

  const openTasks = useCallback(() => openCollectionDestination(optionsRef.current, "tasks"), []);
  const openKanban = useCallback(() => openCollectionDestination(optionsRef.current, "kanban"), []);
  const openMemos = useCallback(() => openCollectionDestination(optionsRef.current, "memos"), []);

  const openKanbanNote = useCallback((noteId: string) => {
    navigateToKanbanNote(optionsRef.current, noteId);
  }, []);

  const selectNotebook = useCallback((notebookIdToSelect: string) => {
    navigateToNotebook(optionsRef.current, notebookIdToSelect);
  }, []);

  const changeQuery = useCallback((next: string) => {
    applyWorkspaceQueryChange(optionsRef.current, next);
  }, []);

  const handleQueryDraftChange = useCallback(
    (next: string) => {
      optionsRef.current.setQueryDraft(next);
      if (!next) changeQuery("");
    },
    [changeQuery],
  );

  const submitQuery = useCallback(() => {
    changeQuery(optionsRef.current.queryDraft.trim());
  }, [changeQuery]);

  return {
    openWorkbench: () => openCollectionDestination(optionsRef.current, "workbench"),
    openWorkbenchNote: (id: string) => navigateToKanbanNote(optionsRef.current, id, false),
    selectView,
    openTasks,
    openKanban,
    openMemos,
    openKanbanNote,
    selectNotebook,
    changeQuery,
    handleQueryDraftChange,
    submitQuery,
  };
}
