import type { KanbanStatus, NoteView } from "../../shared/types";

export type TaskQueryFilters = {
  status: "open" | "done" | "all";
  notebookId: string;
};

export type NoteListQueryScope = {
  view: NoteView;
  notebookId?: string;
  query: string;
};

export const queryKeys = {
  notebooks: (userId: string) => ["notebooks", userId] as const,
  tasks: (userId: string, filters: TaskQueryFilters) => ["tasks", userId, filters] as const,
  kanban: (userId: string, status: KanbanStatus) => ["kanban", userId, status] as const,
  notes: {
    all: (userId: string) => ["notes", userId] as const,
    list: (userId: string, scope: NoteListQueryScope) => ["notes", userId, "list", scope] as const,
    detail: (userId: string, noteId: string) => ["notes", userId, "detail", noteId] as const,
  },
};
