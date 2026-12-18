import { describe, expect, test } from "bun:test";
import {
  MobileNavigationHistory,
  mobilePageForContext,
  shouldShowTasksPanel,
  shouldShowKanbanPanel,
  shouldShowMemoPage,
  shouldShowMobileHome,
  type MobileListContext,
} from "../app/workspace/use-mobile-navigation";

class TestHistory {
  entries: unknown[] = [{ idx: 2, key: "router-key", usr: { retained: true } }];
  index = 0;
  get state() {
    return this.entries[this.index];
  }
  replaceState(state: unknown) {
    this.entries[this.index] = structuredClone(state);
  }
  pushState(state: unknown) {
    this.entries.splice(++this.index);
    this.entries.push(structuredClone(state));
  }
  go(delta: number) {
    this.index += delta;
  }
}
const context: MobileListContext = {
  view: "all",
  query: "",
  noteId: null,
  searchOrigin: null,
};

describe("mobile page navigation", () => {
  test("returning to mobile width derives the page from the current desktop panels", () => {
    expect(mobilePageForContext(context)).toBe("list");
    expect(mobilePageForContext({ ...context, noteId: "n1" })).toBe("editor");
    expect(mobilePageForContext({ ...context, noteId: "n1", tasksOpen: true })).toBe("tasks");
    expect(mobilePageForContext({ ...context, noteId: "n1", kanbanOpen: true })).toBe("kanban");
    expect(mobilePageForContext({ ...context, memosOpen: true })).toBe("memos");
    expect(mobilePageForContext({ ...context, workbenchOpen: true })).toBe("home");
  });
  test("fresh workbench launch keeps home behind it for system back", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(
      history,
      { ...context, workbenchOpen: true },
      "desk",
    );
    expect(history.entries).toHaveLength(2);
    expect(history.index).toBe(1);

    navigation.back();
    expect(navigation.restore(history.state)).toMatchObject({
      page: "home",
      context: { workbenchOpen: false },
    });
    history.go(1);
    expect(navigation.restore(history.state)).toMatchObject({
      page: "home",
      context: { workbenchOpen: true },
    });
  });
  test("opening workbench from mobile home adds a history step", () => {
    const history = new TestHistory();
    const home = { ...context, workbenchOpen: false };
    const navigation = new MobileNavigationHistory(history, home, "session");
    expect(navigation.open("home", { ...context, workbenchOpen: true })).toBe(true);
    expect(navigation.open("home", { ...context, workbenchOpen: true })).toBe(false);
    expect(history.entries).toHaveLength(2);

    navigation.back();
    expect(navigation.restore(history.state)).toMatchObject({
      page: "home",
      context: { workbenchOpen: false },
    });
  });
  test("same-page updates do not create a forward navigation", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    expect(navigation.open("list", context)).toBe(true);
    expect(navigation.open("list", { ...context, query: "设计" })).toBe(false);
    expect(navigation.open("editor", { ...context, noteId: "note" })).toBe(true);
    expect(history.entries).toHaveLength(3);
  });
  test("workbench notes return directly to the workbench", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(
      history,
      { ...context, workbenchOpen: true },
      "desk",
    );
    navigation.open("editor", { ...context, noteId: "n" });
    navigation.back();
    expect(navigation.restore(history.state)).toMatchObject({
      page: "home",
      context: { workbenchOpen: true },
    });
  });
  test("task panel stays visible while open except in the mobile editor", () => {
    expect(shouldShowTasksPanel(true, true, "home")).toBe(true);
    expect(shouldShowTasksPanel(true, true, "list")).toBe(true);
    expect(shouldShowTasksPanel(true, true, "tasks")).toBe(true);
    expect(shouldShowTasksPanel(true, true, "editor")).toBe(false);
    expect(shouldShowTasksPanel(true, false, "editor")).toBe(true);
    expect(shouldShowTasksPanel(false, true, "home")).toBe(false);
  });
  test("kanban panel stays visible while open except in the mobile editor", () => {
    expect(shouldShowKanbanPanel(true, true, "home")).toBe(true);
    expect(shouldShowKanbanPanel(true, true, "list")).toBe(true);
    expect(shouldShowKanbanPanel(true, true, "kanban")).toBe(true);
    expect(shouldShowKanbanPanel(true, true, "editor")).toBe(false);
    expect(shouldShowKanbanPanel(true, false, "editor")).toBe(true);
    expect(shouldShowKanbanPanel(false, true, "home")).toBe(false);
  });
  test("memo page is a mobile destination only while the memo page is open", () => {
    expect(shouldShowMemoPage(true, false, "home")).toBe(true);
    expect(shouldShowMemoPage(true, true, "memos")).toBe(true);
    expect(shouldShowMemoPage(true, true, "home")).toBe(false);
    expect(shouldShowMemoPage(false, true, "memos")).toBe(false);
  });
  test("mobile home stays behind the workbench without remaining active", () => {
    expect(shouldShowMobileHome("home", false, false, false, false)).toBe(true);
    expect(shouldShowMobileHome("home", true, false, false, false)).toBe(false);
    expect(shouldShowMobileHome("home", false, true, false, false)).toBe(false);
    expect(shouldShowMobileHome("list", false, false, false, false)).toBe(false);
  });
  test("tasks are a history destination so system back returns to home", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    navigation.open("tasks", context);
    expect(history.entries).toHaveLength(2);
    expect(navigation.restore(history.state)?.page).toBe("tasks");

    navigation.open("editor", { ...context, noteId: "task-note" });
    navigation.back();
    expect(navigation.restore(history.state)?.page).toBe("tasks");
    navigation.back();
    expect(navigation.restore(history.state)?.page).toBe("home");
    history.go(1);
    expect(navigation.restore(history.state)?.page).toBe("tasks");
  });
  test("kanban is a history destination so system back returns to home", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    navigation.open("kanban", context);
    expect(history.entries).toHaveLength(2);
    expect(navigation.restore(history.state)?.page).toBe("kanban");

    navigation.open("editor", { ...context, noteId: "kanban-note" });
    navigation.back();
    expect(navigation.restore(history.state)?.page).toBe("kanban");
    navigation.back();
    expect(navigation.restore(history.state)?.page).toBe("home");
    history.go(1);
    expect(navigation.restore(history.state)?.page).toBe("kanban");
  });
  test("memos are a history destination so system back returns to home", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    navigation.open("memos", { ...context, memosOpen: true });
    expect(history.entries).toHaveLength(2);
    expect(navigation.restore(history.state)?.page).toBe("memos");

    navigation.back();
    expect(navigation.restore(history.state)?.page).toBe("home");
    history.go(1);
    expect(navigation.restore(history.state)?.page).toBe("memos");
  });
  test("home → notebook list → note; browser back and forward retain the list context", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    const list = {
      ...context,
      notebookId: "work",
      query: "#设计",
      searchOrigin: { view: "all" as const, notebookId: "work" },
    };
    navigation.open("list", list);
    navigation.open("editor", { ...list, noteId: "note-1" });
    navigation.back();
    const restored = navigation.restore(history.state);
    expect(restored?.page).toBe("list");
    expect(restored?.context).toEqual(list);
    history.go(1);
    expect(navigation.restore(history.state)?.context.noteId).toBe("note-1");
    navigation.home();
    expect(navigation.restore(history.state)?.page).toBe("home");
    expect(history.index).toBe(0);
  });
  test("home compose and direct note links insert a real list return destination", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    navigation.open("editor", { ...context, view: "trash", noteId: "deleted-note" });
    expect(history.entries).toHaveLength(3);
    navigation.back();
    expect(navigation.restore(history.state)?.context.view).toBe("trash");
    navigation.back();
    expect(navigation.restore(history.state)?.page).toBe("home");
  });
  test("typing search replaces the list entry without growing history", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "session");
    navigation.open("list", context);
    for (const query of ["设", "设计", "设计笔记", ""])
      navigation.open("list", { ...context, query });
    navigation.update({ ...context, query: "设计" });
    expect(history.entries).toHaveLength(2);
    expect((history.state as { idx: number; key: string; usr: unknown }).idx).toBe(2);
    expect((history.state as { key: string }).key).toBe("router-key");
    expect((history.state as { usr: unknown }).usr).toEqual({ retained: true });
  });
  test("reload starts at home while preserving the history base and Router fields", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "old-session");
    navigation.open("editor", { ...context, noteId: "note" });
    const reloaded = new MobileNavigationHistory(history, context, "new-session");
    expect(reloaded.page).toBe("home");
    expect(history.state).toMatchObject({
      idx: 2,
      key: "router-key",
      usr: { retained: true },
      xiangyingMobile: { session: "old-session", page: "home", depth: 2 },
    });
    reloaded.home();
    expect(history.index).toBe(0);
    expect(reloaded.restore(history.state)?.page).toBe("home");
  });
  test("reload then browser back can open another list and return back or home", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "old-session");
    navigation.open("editor", { ...context, noteId: "note" });
    const reloaded = new MobileNavigationHistory(history, context, "new-session");
    history.go(-1);
    expect(reloaded.restore(history.state)?.page).toBe("list");
    reloaded.open("list", { ...context, notebookId: "another" });
    reloaded.back();
    expect(reloaded.restore(history.state)?.page).toBe("home");
    reloaded.open("list", { ...context, notebookId: "another" });
    reloaded.open("editor", { ...context, noteId: "another-note" });
    reloaded.home();
    expect(history.index).toBe(0);
    expect(reloaded.restore(history.state)?.page).toBe("home");
  });
  test("repeated reloads preserve browser forward and an accurate home destination", () => {
    const history = new TestHistory();
    const navigation = new MobileNavigationHistory(history, context, "first-session");
    navigation.open("editor", { ...context, noteId: "note" });
    new MobileNavigationHistory(history, context, "second-session");
    const reloaded = new MobileNavigationHistory(history, context, "third-session");
    history.go(-1);
    expect(reloaded.restore(history.state)?.page).toBe("list");
    history.go(1);
    expect(reloaded.restore(history.state)?.page).toBe("home");
    reloaded.open("list", context);
    reloaded.home();
    expect(history.index).toBe(0);
    expect(reloaded.restore(history.state)?.page).toBe("home");
  });
  test("foreign and malformed history states are ignored", () => {
    const history = new TestHistory();
    const reloaded = new MobileNavigationHistory(history, context, "session");
    expect(
      reloaded.restore({
        xiangyingMobile: { session: "foreign", page: "editor", depth: 1, context },
      }),
    ).toBeNull();
    expect(
      reloaded.restore({
        xiangyingMobile: { session: "session", page: "editor", depth: -1, context },
      }),
    ).toBeNull();
    expect(reloaded.restore(null)).toBeNull();
    expect(reloaded.restore({ idx: 1 })).toBeNull();
    reloaded.back();
    expect(history.index).toBe(0);
  });
});
