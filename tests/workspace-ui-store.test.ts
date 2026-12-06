import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createWorkspaceUIStore } from "../app/workspace/workspace-ui-store";

const storage = new Map<string, string>();
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
});

afterEach(() => {
  if (originalLocalStorage) Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("workspace UI store", () => {
  test("restores persisted preferences and writes them back", () => {
    storage.set("xiangying_focus_mode", "true");
    storage.set("xiangying_typewriter_mode", "true");
    storage.set("xiangying_view_layout", "cards");
    const store = createWorkspaceUIStore();

    expect(store.getState().focusMode).toBe(true);
    expect(store.getState().typewriterMode).toBe(true);
    expect(store.getState().viewLayout).toBe("cards");

    store.getState().toggleFocusMode();
    store.getState().toggleTypewriterMode();
    store.getState().setViewLayout("three-column");

    expect(storage.get("xiangying_focus_mode")).toBe("false");
    expect(storage.get("xiangying_typewriter_mode")).toBe("false");
    expect(store.getState().viewLayout).toBe("three-column");
  });

  test("falls back to three-column for invalid or unreadable layout storage", () => {
    storage.set("xiangying_view_layout", "grid");
    expect(createWorkspaceUIStore().getState().viewLayout).toBe("three-column");

    storage.delete("xiangying_view_layout");
    expect(createWorkspaceUIStore().getState().viewLayout).toBe("three-column");

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error("storage blocked");
        },
      },
    });
    expect(createWorkspaceUIStore().getState().viewLayout).toBe("three-column");
  });

  test("keeps task, kanban and memo destinations mutually exclusive", () => {
    const store = createWorkspaceUIStore();

    store.getState().setTasksOpen(true);
    expect(store.getState().destination).toBe("tasks");

    store.getState().setKanbanOpen(true);
    expect(store.getState().destination).toBe("kanban");

    store.getState().setMemosOpen(true);
    expect(store.getState().destination).toBe("memos");

    store.getState().setMemosOpen(false);
    expect(store.getState().destination).toBe("none");
  });

  test("card editing closes collection destinations and clearing it keeps the current destination", () => {
    const store = createWorkspaceUIStore();

    store.getState().setTasksOpen(true);
    store.getState().setCardEditingNoteId("note-1");
    expect(store.getState().destination).toBe("none");
    expect(store.getState().cardEditingNoteId).toBe("note-1");

    store.getState().setTasksOpen(true);
    store.getState().setCardEditingNoteId(null);
    expect(store.getState().destination).toBe("tasks");
    expect(store.getState().cardEditingNoteId).toBeNull();
  });

  test("stores command, search and replace UI without sharing it across stores", () => {
    const first = createWorkspaceUIStore();
    const second = createWorkspaceUIStore();

    first.getState().setCommandOpen(true);
    first.getState().setCommandInitialQuery("标签");
    first.getState().setInNoteSearchQuery("正文");
    first.getState().setResultSearch({ id: "note-1", query: "正文", token: 2 });
    first.getState().setReplaceRequest({ noteId: "note-1", token: 3, query: "正文" });

    expect(first.getState().commandOpen).toBe(true);
    expect(first.getState().resultSearch).toEqual({ id: "note-1", query: "正文", token: 2 });
    expect(second.getState().commandOpen).toBe(false);
    expect(second.getState().resultSearch).toBeNull();

    first.getState().handleReplaceRequestHandled(3);
    expect(first.getState().replaceRequest).toBeNull();
  });

  test("closes all destinations with the existing reducer semantics", () => {
    const store = createWorkspaceUIStore();
    store.getState().setKanbanOpen(true);
    store.getState().dispatchDestination({ type: "close-all" });
    expect(store.getState().destination).toBe("none");
  });
});
