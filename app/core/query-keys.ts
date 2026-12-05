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

export const queryKeys = {
  notebooks: (userId: string) => ["notebooks", userId] as const,
  tasks: (userId: string, filters: TaskQueryFilters) => ["tasks", userId, filters] as const,
  tasksPrefix: (userId: string) => ["tasks", userId] as const,
  kanban: (userId: string, status: KanbanStatus) => ["kanban", userId, status] as const,
  kanbanPrefix: (userId: string) => ["kanban", userId] as const,
  notes: {
    all: (userId: string) => ["notes", userId] as const,
    list: (userId: string, scope: NoteListQueryScope) => ["notes", userId, "list", scope] as const,
    listPrefix: (userId: string) => ["notes", userId, "list"] as const,
    detail: (userId: string, noteId: string) => ["notes", userId, "detail", noteId] as const,
  },
};
