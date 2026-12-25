import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useWorkspaceListChanges } from "../app/workspace/notes/use-workspace-list-changes";
import type { NoteSummary } from "../shared/types";

function note(id: string, updatedAt: number): NoteSummary {
  return {
    id,
    title: id,
    preview: "",
    tags: [],
    thumbnail: null,
    notebookId: "inbox",
    notebookName: "收件箱",
    isFavorite: false,
    deletedAt: null,
    version: 1,
    createdAt: updatedAt,
    updatedAt,
  };
}

function captureListChanges() {
  const notesRef = { current: [note("one", 3), note("two", 2), note("three", 1)] };
  const activeNoteIdRef = { current: "two" as string | null };
  const selected: Array<string | null> = [];
  const cacheRemoved: string[] = [];
  let changes!: ReturnType<typeof useWorkspaceListChanges>;
  const originalDocument = globalThis.document;
  const originalElement = globalThis.Element;
  (globalThis as unknown as { document: unknown }).document = { activeElement: null };
  (globalThis as unknown as { Element: unknown }).Element = class {};
  renderToString(
    createElement(function Harness() {
      changes = useWorkspaceListChanges({
        notesRef,
        replaceList: (next) => {
          notesRef.current = next;
        },
        setTotalNotes: () => undefined,
        activeNoteIdRef,
        removeNotesFromCaches: (ids) => cacheRemoved.push(...ids),
        selectNote: (id) => selected.push(id),
        setCardEditingNoteId: () => undefined,
        splitNoteIdRef: { current: null },
        closeSplitRef: { current: () => undefined },
        listScopeRef: { current: "scope" },
        listScope: "scope",
        nextNotesCursorRef: { current: null },
        updatedPageBoundaryRef: { current: null },
        notebooks: [
          {
            id: "inbox",
            name: "收件箱",
            color: "#000",
            icon: "inbox",
            isSystem: true,
            count: 3,
            updatedAt: 0,
          },
        ],
        view: "all",
        deferredQuery: "",
        clearNoteSelection: () => undefined,
      });
      return null;
    }),
  );
  return {
    changes,
    notesRef,
    activeNoteIdRef,
    selected,
    cacheRemoved,
    restore: () => {
      (globalThis as unknown as { document: unknown }).document = originalDocument;
      (globalThis as unknown as { Element: unknown }).Element = originalElement;
    },
  };
}

describe("workspace list removal", () => {
  test("a late unfavorite cannot remove or deselect a note in a different scope", () => {
    const captured = captureListChanges();
    try {
      captured.changes.removeFromList("two", { favoriteScope: "previous" });
      expect(captured.notesRef.current.map((item) => item.id)).toEqual(["one", "two", "three"]);
      expect(captured.selected).toEqual([]);
    } finally {
      captured.restore();
    }
  });

  test("can remove a row without changing the active note", () => {
    const captured = captureListChanges();
    try {
      captured.changes.removeFromList("two", { selectNext: false });

      expect(captured.notesRef.current.map((item) => item.id)).toEqual(["one", "three"]);
      expect(captured.activeNoteIdRef.current).toBe("two");
      expect(captured.selected).toEqual([]);
      expect(captured.cacheRemoved).toEqual(["two"]);
    } finally {
      captured.restore();
    }
  });

  test("still selects the neighboring note for a normal removal", () => {
    const captured = captureListChanges();
    try {
      captured.changes.removeFromList("two");

      expect(captured.notesRef.current.map((item) => item.id)).toEqual(["one", "three"]);
      expect(captured.selected).toEqual(["three"]);
      expect(captured.cacheRemoved).toEqual(["two"]);
    } finally {
      captured.restore();
    }
  });

  test("purges every removed row from cached note lists for batch removal", () => {
    const captured = captureListChanges();
    try {
      captured.changes.removeManyFromList(["one", "three"]);

      expect(captured.notesRef.current.map((item) => item.id)).toEqual(["two"]);
      expect(captured.cacheRemoved).toEqual(["one", "three"]);
    } finally {
      captured.restore();
    }
  });
});
