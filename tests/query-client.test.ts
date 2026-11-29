import { describe, expect, test } from "bun:test";
import { ApiError } from "../app/api";
import { createAppQueryClient } from "../app/core/query-client";
import { queryKeys } from "../app/core/query-keys";

describe("app query client", () => {
  test("does not retry auth, missing or conflict responses", () => {
    const retry = createAppQueryClient().getDefaultOptions().queries?.retry;
    expect(typeof retry).toBe("function");
    if (typeof retry !== "function") return;

    for (const status of [400, 401, 403, 404, 409]) {
      expect(retry(0, new ApiError(status, "TEST", "test"))).toBe(false);
    }
    expect(retry(0, new ApiError(500, "TEST", "test"))).toBe(true);
    expect(retry(2, new ApiError(500, "TEST", "test"))).toBe(false);
    expect(retry(0, new Error("network"))).toBe(true);
  });

  test("scopes every query key by user and collection scope", () => {
    expect(queryKeys.notebooks("user-1")).toEqual(["notebooks", "user-1"]);
    expect(queryKeys.tasks("user-1", { status: "open", notebookId: "book" })).toEqual([
      "tasks",
      "user-1",
      { status: "open", notebookId: "book" },
    ]);
    expect(queryKeys.kanban("user-1", "doing")).toEqual(["kanban", "user-1", "doing"]);
    expect(queryKeys.notes.list("user-1", { view: "all", query: "正文" })).toEqual([
      "notes",
      "user-1",
      "list",
      { view: "all", query: "正文" },
    ]);
    expect(queryKeys.notes.detail("user-1", "note-1")).toEqual([
      "notes",
      "user-1",
      "detail",
      "note-1",
    ]);
  });
});
