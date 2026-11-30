import { describe, expect, test } from "bun:test";
import {
  initialWorkspaceDestinationState,
  workspaceDestinationReducer,
} from "../app/workspace/commands/workspace-destinations";

describe("workspace destinations", () => {
  test("opens one collection at a time and exits card editing", () => {
    const editing = workspaceDestinationReducer(initialWorkspaceDestinationState, {
      type: "set-card-editing",
      value: "note-1",
    });
    const tasks = workspaceDestinationReducer(editing, { type: "open", destination: "tasks" });
    const kanban = workspaceDestinationReducer(tasks, { type: "open", destination: "kanban" });

    expect(tasks.destination).toBe("tasks");
    expect(tasks.cardEditingNoteId).toBeNull();
    expect(kanban.destination).toBe("kanban");
  });

  test("closing an inactive panel does not close the active destination", () => {
    const tasks = workspaceDestinationReducer(initialWorkspaceDestinationState, {
      type: "open",
      destination: "tasks",
    });
    const unrelatedClose = workspaceDestinationReducer(tasks, {
      type: "set-panel",
      destination: "kanban",
      value: false,
    });

    expect(unrelatedClose).toBe(tasks);
  });

  test("functional setters receive the current panel state", () => {
    const tasks = workspaceDestinationReducer(initialWorkspaceDestinationState, {
      type: "open",
      destination: "tasks",
    });
    const closed = workspaceDestinationReducer(tasks, {
      type: "set-panel",
      destination: "tasks",
      value: (current) => !current,
    });
    const unchanged = workspaceDestinationReducer(closed, {
      type: "set-panel",
      destination: "tasks",
      value: (current) => current,
    });

    expect(closed.destination).toBe("none");
    expect(unchanged).toBe(closed);
  });

  test("opening a card editor closes collection destinations", () => {
    const memos = workspaceDestinationReducer(initialWorkspaceDestinationState, {
      type: "open",
      destination: "memos",
    });
    const editing = workspaceDestinationReducer(memos, {
      type: "set-card-editing",
      value: "note-2",
    });

    expect(editing.destination).toBe("none");
    expect(editing.cardEditingNoteId).toBe("note-2");
  });

  test("memo refresh updates do not change the active destination", () => {
    const memos = workspaceDestinationReducer(initialWorkspaceDestinationState, {
      type: "open",
      destination: "memos",
    });
    const refreshed = workspaceDestinationReducer(memos, {
      type: "update-memo-refresh",
      value: (current) => current + 1,
    });

    expect(refreshed.destination).toBe("memos");
    expect(refreshed.memoRefreshToken).toBe(1);
  });
});
