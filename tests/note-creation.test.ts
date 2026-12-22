import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { ApiError, api } from "../app/api";
import { useWorkspaceNoteCreation } from "../app/workspace/notes/use-workspace-note-creation";
import type { NoteDraft } from "../app/workspace/helpers";
import type { Note } from "../shared/types";

const draft: NoteDraft = {
  id: crypto.randomUUID(),
  version: 4,
  title: "恢复草稿",
  contentMarkdown: "草稿正文",
  notebookId: "inbox",
  isFavorite: false,
  deletedAt: null,
};

const existingNote: Note = {
  ...draft,
  version: 5,
  notebookName: "收件箱",
  preview: "",
  tags: [],
  thumbnail: null,
  createdAt: 1,
  updatedAt: 2,
};

let createSpy: ReturnType<typeof spyOn<typeof api, "createNote">> | undefined;
let getSpy: ReturnType<typeof spyOn<typeof api, "getNote">> | undefined;

function captureCreation() {
  let creation!: ReturnType<typeof useWorkspaceNoteCreation>;
  renderToString(
    createElement(function Harness() {
      creation = useWorkspaceNoteCreation({
        view: "all",
        notebooks: [],
        revealCreatedNote: () => undefined,
        flushEditorDraft: () => undefined,
        refreshNotebooks: async () => undefined,
        notifyError: () => undefined,
        navigate: () => undefined,
      });
      return null;
    }),
  );
  return creation;
}

afterEach(() => {
  createSpy?.mockRestore();
  getSpy?.mockRestore();
  createSpy = undefined;
  getSpy = undefined;
});

describe("recovered note creation", () => {
  test("reuses an unchanged note when the original ID already exists", async () => {
    createSpy = spyOn(api, "createNote").mockRejectedValueOnce(
      new ApiError(409, "NOTE_EXISTS", "指定 ID 的笔记已存在"),
    );
    getSpy = spyOn(api, "getNote").mockResolvedValueOnce({ note: existingNote });

    const saved = await captureCreation().createRecoveredNote(draft);

    expect(saved).toBe(existingNote);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  test.each(["trashed", "permanently deleted"])("creates a new ID for a %s note", async (state) => {
    const deletedNote = { ...existingNote, deletedAt: 123 };
    createSpy = spyOn(api, "createNote").mockImplementation(async (payload) => {
      if (payload.id === draft.id) throw new ApiError(409, "NOTE_EXISTS", "指定 ID 的笔记已存在");
      return {
        note: {
          ...existingNote,
          id: payload.id!,
          title: payload.title ?? "",
          contentMarkdown: payload.contentMarkdown ?? "",
          deletedAt: null,
        },
      };
    });
    getSpy = spyOn(api, "getNote");
    if (state === "trashed") getSpy.mockResolvedValueOnce({ note: deletedNote });
    else getSpy.mockRejectedValueOnce(new ApiError(404, "NOTE_NOT_FOUND", "笔记不存在"));

    const saved = await captureCreation().createRecoveredNote(draft);

    expect(saved.id).not.toBe(draft.id);
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(createSpy.mock.calls[1]?.[0]).toMatchObject({
      title: draft.title,
      contentMarkdown: draft.contentMarkdown,
    });
  });
});
