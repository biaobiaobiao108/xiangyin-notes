import type { InfiniteData } from "@tanstack/react-query";
import type { TaskSummary } from "../../../shared/types";

export type WorkspaceTaskStatus = "open" | "done" | "all";

export type TaskPage = {
  status: WorkspaceTaskStatus;
  tasks: TaskSummary[];
  total?: number;
  nextCursor: string | null;
};

export type TaskPages = InfiniteData<TaskPage, string | undefined>;

export function applyTaskToggleToPages(
  current: TaskPages,
  task: TaskSummary,
  version: number,
): TaskPages {
  const status = current.pages[0]?.status;
  if (!status) return current;
  let removed = 0;
  const pages = current.pages.map((page) => ({
    ...page,
    tasks: page.tasks.flatMap((row) => {
      if (row.noteId !== task.noteId || row.version !== task.version) return [row];
      if (row.ordinal !== task.ordinal) return [{ ...row, version }];
      if (status === "all") return [{ ...row, version, done: !row.done }];
      removed += 1;
      return [];
    }),
  }));
  if (removed && pages[0]) {
    pages[0] = {
      ...pages[0],
      total: Math.max(0, (pages[0].total ?? 0) - removed),
    };
  }
  return { ...current, pages };
}
