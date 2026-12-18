import type { Dispatch, SetStateAction } from "react";
import type { NoteView } from "../../../shared/types";
import type { NoteSaveQueuePort } from "../../services/note-save-engine";
import type { useMobileNavigation } from "../use-mobile-navigation";
import type { ViewLayout } from "../use-workspace-preferences";

type Ref<T> = { current: T };
type Setter<T> = Dispatch<SetStateAction<T>>;
type Mobile = ReturnType<typeof useMobileNavigation>;
type Queue = NoteSaveQueuePort;

export type UseWorkspaceNavigationOptions = {
  view: NoteView;
  notebookId?: string;
  query: string;
  queryDraft: string;
  navigationIntentRef: Ref<number>;
  setView: Setter<NoteView>;
  setNotebookId: Setter<string | undefined>;
  setQuery: (value: string) => void;
  setQueryDraft: Setter<string>;
  setTasksOpen: Setter<boolean>;
  setKanbanOpen: Setter<boolean>;
  setWorkbenchOpen?: (open: boolean) => void;
  setMemosOpen: Setter<boolean>;
  setCardEditingNoteId: Setter<string | null>;
  kanbanReturnRef: Ref<boolean>;
  searchOriginRef: Ref<{ view: NoteView; notebookId?: string } | null>;
  requestListTransition: () => void;
  refreshNotes: () => void;
  openMobileList: Mobile["openMobileList"];
  openMobileWorkbench: Mobile["openMobileWorkbench"];
  openMobileTasks: Mobile["openMobileTasks"];
  openMobileKanban: Mobile["openMobileKanban"];
  openMobileMemos: Mobile["openMobileMemos"];
  openMobileNote: Mobile["openMobileNote"];
  flushSecondaryDraft: () => void;
  flushPendingSaves: Queue["flushPendingSaves"];
  hasUnsavedWork: Queue["hasUnsavedWork"];
  flushDraftRecoveries: () => void;
  notifyWarning: (message: string) => void;
  flushEditorDraftRef: Ref<() => void>;
  splitNoteId: string | null;
  closeSplit: () => void;
  viewLayout: ViewLayout;
  selectNote: (id: string | null) => void;
};

export function navigateToView(options: UseWorkspaceNavigationOptions, next: NoteView) {
  options.navigationIntentRef.current += 1;
  options.setTasksOpen(false);
  options.setKanbanOpen(false);
  options.setWorkbenchOpen?.(false);
  options.setMemosOpen(false);
  options.kanbanReturnRef.current = false;
  if (options.view !== next || options.notebookId || options.query) {
    options.requestListTransition();
  }
  options.searchOriginRef.current = null;
  options.setQuery("");
  options.setView(next);
  options.setNotebookId(undefined);
  options.setCardEditingNoteId(null);
  options.openMobileList({ view: next, notebookId: undefined, query: "", searchOrigin: null });
}

export async function openCollectionDestination(
  options: UseWorkspaceNavigationOptions,
  collection: "workbench" | "tasks" | "kanban" | "memos",
) {
  const intent = ++options.navigationIntentRef.current;
  options.flushSecondaryDraft();
  await options.flushPendingSaves("now");
  if (intent !== options.navigationIntentRef.current) return;
  if (options.hasUnsavedWork()) {
    // 失败草稿落盘为恢复记录后允许切换面板；返回该笔记时走既有草稿恢复流程。
    options.flushDraftRecoveries();
    const label = { workbench: "工作台", tasks: "任务", kanban: "看板", memos: "随记" }[collection];
    options.notifyWarning(`有笔记保存失败，草稿已保留，可继续查看${label}`);
  }
  options.setQuery("");
  options.setView("all");
  options.setNotebookId(undefined);
  options.setTasksOpen(collection === "tasks");
  options.setKanbanOpen(collection === "kanban");
  options.setMemosOpen(collection === "memos");
  options.kanbanReturnRef.current = false;
  if (collection === "workbench") {
    options.setWorkbenchOpen?.(true);
    options.openMobileWorkbench({
      view: "all",
      notebookId: undefined,
      query: "",
      searchOrigin: null,
    });
    return;
  }
  const openMobile = {
    tasks: options.openMobileTasks,
    kanban: options.openMobileKanban,
    memos: options.openMobileMemos,
  };
  openMobile[collection]({ view: "all", notebookId: undefined, query: "", searchOrigin: null });
}

export function navigateToKanbanNote(
  options: UseWorkspaceNavigationOptions,
  noteId: string,
  fromKanban = true,
) {
  options.navigationIntentRef.current += 1;
  options.flushEditorDraftRef.current();
  options.flushSecondaryDraft();
  options.setWorkbenchOpen?.(false);
  options.kanbanReturnRef.current = fromKanban;
  options.setKanbanOpen(false);
  options.setQuery("");
  options.setView("all");
  options.setNotebookId(undefined);
  if (options.splitNoteId) options.closeSplit();
  options.setCardEditingNoteId(options.viewLayout === "cards" ? noteId : null);
  options.selectNote(noteId);
  options.openMobileNote({ view: "all", notebookId: undefined, query: "", noteId });
}

export function navigateToNotebook(
  options: UseWorkspaceNavigationOptions,
  notebookIdToSelect: string,
) {
  options.navigationIntentRef.current += 1;
  options.setTasksOpen(false);
  options.setKanbanOpen(false);
  options.setWorkbenchOpen?.(false);
  options.setMemosOpen(false);
  options.kanbanReturnRef.current = false;
  if (options.notebookId !== notebookIdToSelect || options.view !== "all" || options.query) {
    options.requestListTransition();
  }
  options.searchOriginRef.current = null;
  options.setQuery("");
  options.setNotebookId(notebookIdToSelect);
  options.setView("all");
  options.setCardEditingNoteId(null);
  options.openMobileList({
    view: "all",
    notebookId: notebookIdToSelect,
    query: "",
    searchOrigin: null,
  });
}

export function applyWorkspaceQueryChange(options: UseWorkspaceNavigationOptions, next: string) {
  options.navigationIntentRef.current += 1;
  options.setTasksOpen(false);
  options.setKanbanOpen(false);
  options.setWorkbenchOpen?.(false);
  options.setMemosOpen(false);
  options.kanbanReturnRef.current = false;
  if (next) {
    if (!options.query) {
      options.requestListTransition();
      options.searchOriginRef.current = { view: options.view, notebookId: options.notebookId };
    }
    options.setQuery(next);
    options.setView("all");
    options.setNotebookId(undefined);
    options.openMobileList({
      view: "all",
      notebookId: undefined,
      query: next,
      searchOrigin: options.searchOriginRef.current,
    });
    if (next === options.query) options.refreshNotes();
    return;
  }
  if (options.query) options.requestListTransition();
  const origin = options.searchOriginRef.current;
  options.searchOriginRef.current = null;
  options.setQuery("");
  options.setView(origin?.view ?? "all");
  options.setNotebookId(origin?.notebookId);
}
