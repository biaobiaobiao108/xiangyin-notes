import type { TaskSummary } from "../../../shared/types";
import { virtualRowOffsets } from "../../core/virtual-list";

export const VIRTUALIZE_TASKS_AFTER = 140;
export const VIRTUAL_TASK_OVERSCAN_PX = 640;
const ESTIMATED_TASK_HEIGHT = 52;

export type TaskVirtualRow = {
  id: string;
  groupId: string;
  kind: "group" | "task";
  firstGroup?: boolean;
  task: TaskSummary;
};

export function taskGroupRowId(groupId: string) {
  return `group:${groupId}`;
}

export function taskRowId(task: TaskSummary) {
  return `task:${task.noteId}:${task.ordinal}`;
}

export function flattenTaskGroups(groups: readonly (readonly TaskSummary[])[]) {
  const rows: TaskVirtualRow[] = [];
  for (const group of groups) {
    const firstTask = group[0];
    if (!firstTask) continue;
    const groupId = firstTask.noteId;
    rows.push({
      id: taskGroupRowId(groupId),
      groupId,
      kind: "group",
      firstGroup: rows.length === 0,
      task: firstTask,
    });
    for (const task of group) rows.push({ id: taskRowId(task), groupId, kind: "task", task });
  }
  return rows;
}

export function taskGroupRowIds(groups: readonly (readonly TaskSummary[])[]) {
  const ids = new Set<string>();
  for (const group of groups) {
    const firstTask = group[0];
    if (!firstTask) continue;
    ids.add(taskGroupRowId(firstTask.noteId));
    for (const task of group) ids.add(taskRowId(task));
  }
  return ids;
}

export function estimatedTaskRowHeight(row: TaskVirtualRow, groupHeaderHeight: number) {
  if (row.kind === "group") return row.firstGroup ? 0 : groupHeaderHeight;
  return ESTIMATED_TASK_HEIGHT;
}

export function offsetsForTaskRows(
  rows: readonly TaskVirtualRow[],
  heights: Map<string, number>,
  groupHeaderHeight: number,
) {
  return virtualRowOffsets(rows, (row) =>
    row.firstGroup ? 0 : (heights.get(row.id) ?? estimatedTaskRowHeight(row, groupHeaderHeight)),
  );
}

export function resolveTaskTabFocusStep(options: {
  rows: readonly TaskVirtualRow[];
  indexById: ReadonlyMap<string, number>;
  target: HTMLElement;
  shiftKey: boolean;
  offsets: readonly number[];
  container: HTMLElement;
}) {
  const { rows, indexById, target, shiftKey, offsets, container } = options;
  const rowId = target.closest<HTMLElement>("[data-task-row-id]")?.dataset.taskRowId;
  const currentIndex = rowId ? indexById.get(rowId) : undefined;
  const currentRow = currentIndex === undefined ? undefined : rows[currentIndex];
  if (!rowId || currentIndex === undefined || currentRow?.kind !== "task") return null;
  const currentTabIndex = Number(
    target.closest<HTMLElement>("[data-task-tab-index]")?.dataset.taskTabIndex,
  );
  if (!Number.isInteger(currentTabIndex)) return null;
  if ((!shiftKey && currentTabIndex === 0) || (shiftKey && currentTabIndex === 1)) return null;

  const direction = shiftKey ? -1 : 1;
  let nextIndex = currentIndex + direction;
  while (nextIndex >= 0 && nextIndex < rows.length && rows[nextIndex]!.kind !== "task") {
    nextIndex += direction;
  }
  if (nextIndex < 0 || nextIndex >= rows.length) return null;
  const nextRow = rows[nextIndex]!;
  const nextTabIndex = shiftKey ? 1 : 0;
  const nextControl = container.querySelector<HTMLElement>(
    `[data-task-row-id="${CSS.escape(nextRow.id)}"] [data-task-tab-index="${nextTabIndex}"]`,
  );
  if (nextControl) return null;

  const nextTop = offsets[nextIndex]!;
  const nextHeight = offsets[nextIndex + 1]! - nextTop;
  const targetTop = shiftKey
    ? Math.max(0, nextTop - container.clientHeight + nextHeight + 80)
    : Math.max(0, nextTop - 80);
  return { rowId: nextRow.id, tabIndex: nextTabIndex, targetTop };
}
