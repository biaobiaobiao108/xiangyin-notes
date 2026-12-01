import type { TaskSummary } from "../../../shared/types";
import { readResizedElementHeight } from "../virtual-note-list-layout";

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
  const offsets = new Array<number>(rows.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    offsets[index + 1] =
      offsets[index]! +
      (row.firstGroup
        ? 0
        : (heights.get(row.id) ?? estimatedTaskRowHeight(row, groupHeaderHeight)));
  }
  return offsets;
}

export function indexAtTaskOffset(offsets: readonly number[], offset: number) {
  const count = offsets.length - 1;
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.min(low, count);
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

export function observeTaskListContainer(options: {
  container: HTMLDivElement;
  contentInsetRef: { current: number };
  onViewport: (next: { top: number; height: number }) => void;
  onGroupHeaderHeight: (height: number) => void;
}) {
  const { container, contentInsetRef, onViewport, onGroupHeaderHeight } = options;
  let scrollFrame = 0;
  let viewportHeight = container.clientHeight || 800;
  const updateViewport = () => {
    onViewport({ top: container.scrollTop - contentInsetRef.current, height: viewportHeight });
  };
  const updateGeometry = () => {
    const header = container.querySelector<HTMLElement>(".tasks-virtual-sticky-header");
    const inset = header?.getBoundingClientRect().height ?? 0;
    contentInsetRef.current = inset;
    if (inset > 0) onGroupHeaderHeight(inset);
    viewportHeight = container.clientHeight || viewportHeight;
    updateViewport();
  };
  const onScroll = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      updateViewport();
    });
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateGeometry);
  resizeObserver?.observe(container);
  const header = container.querySelector<HTMLElement>(".tasks-virtual-sticky-header");
  if (header) resizeObserver?.observe(header);
  container.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", updateGeometry, { passive: true });
  updateGeometry();
  return () => {
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    container.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", updateGeometry);
    resizeObserver?.disconnect();
  };
}

export function createTaskRowsResizeObserver(options: {
  container: HTMLDivElement;
  contentInsetRef: { current: number };
  offsetsRef: { current: readonly number[] };
  indexByIdRef: { current: ReadonlyMap<string, number> };
  rowsRef: { current: readonly TaskVirtualRow[] };
  heightsRef: { current: Map<string, number> };
  groupHeaderHeight: number;
  onAdjustedViewportTop: (top: number) => void;
  onMeasured: () => void;
}) {
  const {
    container,
    contentInsetRef,
    offsetsRef,
    indexByIdRef,
    rowsRef,
    heightsRef,
    groupHeaderHeight,
    onAdjustedViewportTop,
    onMeasured,
  } = options;
  return new ResizeObserver((entries) => {
    const anchorIndex = indexAtTaskOffset(
      offsetsRef.current,
      Math.max(0, container.scrollTop - contentInsetRef.current),
    );
    let anchorAdjustment = 0;
    let changed = false;
    for (const entry of entries) {
      const element = entry.target as HTMLLIElement;
      const rowId = element.dataset.taskRowId;
      const index = rowId ? indexByIdRef.current.get(rowId) : undefined;
      if (!rowId || index === undefined) continue;
      const nextHeight = readResizedElementHeight(entry, element);
      if (!Number.isFinite(nextHeight) || nextHeight <= 0) continue;
      const previousHeight =
        heightsRef.current.get(rowId) ??
        estimatedTaskRowHeight(rowsRef.current[index]!, groupHeaderHeight);
      if (Math.abs(previousHeight - nextHeight) < 0.75) continue;
      heightsRef.current.set(rowId, nextHeight);
      if (index < anchorIndex) anchorAdjustment += nextHeight - previousHeight;
      changed = true;
    }
    if (!changed) return;
    if (anchorAdjustment !== 0) {
      container.scrollTop += anchorAdjustment;
      onAdjustedViewportTop(container.scrollTop - contentInsetRef.current);
    }
    onMeasured();
  });
}
