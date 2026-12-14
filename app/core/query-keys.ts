import type { KanbanStatus, NoteView } from "../../shared/types";

export type TaskQueryFilters = {
  status: "open" | "done" | "all";
  notebookId: string;
};

export type NoteListQueryScope = {
  view: NoteView;
  notebookId?: string;
  query: string;
  searchMode?: "keyword" | "semantic";
};

export function effectiveNoteSearchMode(scope: NoteListQueryScope) {
  return scope.query.trim() && scope.view !== "trash" && scope.searchMode === "semantic"
    ? "semantic"
    : "keyword";
}

export const queryKeys = {
  workbench: (user: string) => ["desk", user] as const,
  notebooks: (userId: string) => ["notebooks", userId] as const,
  tasks: (userId: string, filters: TaskQueryFilters) => ["tasks", userId, filters] as const,
  tasksPrefix: (userId: string) => ["tasks", userId] as const,
  kanban: (userId: string, status: KanbanStatus) => ["kanban", userId, status] as const,
  kanbanPrefix: (userId: string) => ["kanban", userId] as const,
  notes: {
    all: (userId: string) => ["notes", userId] as const,
    list: (userId: string, scope: NoteListQueryScope) => {
      const { view, query, notebookId } = scope;
      const normalized: NoteListQueryScope = {
        view,
        query,
        ...(notebookId !== undefined ? { notebookId } : {}),
        ...(effectiveNoteSearchMode(scope) === "semantic" ? { searchMode: "semantic" } : {}),
      };
      return ["notes", userId, "list", normalized] as const;
    },
    listPrefix: (userId: string) => ["notes", userId, "list"] as const,
    detail: (userId: string, noteId: string) => ["notes", userId, "detail", noteId] as const,
  },
};
