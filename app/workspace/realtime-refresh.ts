import type { WorkspaceChangeMessage } from "../../shared/realtime";

export type RealtimeRefreshPlan = {
  notebooks: boolean;
  notes: boolean;
  tasks: boolean;
  kanban: boolean;
  memos: boolean;
  selected: boolean;
  noteIds: Set<string>;
};

export function emptyRealtimeRefreshPlan(): RealtimeRefreshPlan {
  return {
    notebooks: false,
    notes: false,
    tasks: false,
    kanban: false,
    memos: false,
    selected: false,
    noteIds: new Set(),
  };
}

/**
 * noteId 事件只刷新单行，避免把已加载的多页列表重置回第一页；
 * 无 noteId 或笔记本变更可能改变顺序/归属，必须整表刷新。
 */
export function accumulateRealtimeRefresh(
  plan: RealtimeRefreshPlan,
  message?: WorkspaceChangeMessage,
  searchActive = false,
): RealtimeRefreshPlan {
  if (!message) {
    plan.notebooks = true;
    plan.notes = true;
    plan.tasks = true;
    plan.kanban = true;
    plan.memos = true;
    plan.selected = true;
    return plan;
  }
  if (message.resource === "memos") {
    plan.memos = true;
    return plan;
  }
  if (message.resource === "notebooks") {
    plan.notebooks = true;
    plan.notes = true;
    plan.tasks = true;
    plan.kanban = true;
    plan.selected = true;
    return plan;
  }
  plan.tasks = true;
  plan.kanban = true;
  if (message.noteId) {
    plan.noteIds.add(message.noteId);
    // 摘要无法判断正文是否仍匹配搜索；新增匹配也可能不在当前列表。
    if (searchActive) plan.notes = true;
  } else {
    plan.notes = true;
    plan.selected = true;
  }
  return plan;
}
