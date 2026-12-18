import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { useWorkspaceExport } from "../app/workspace/actions/use-workspace-export";
import {
  openCollectionDestination,
  type UseWorkspaceNavigationOptions,
} from "../app/workspace/commands/workspace-navigation-actions";
import type { Note } from "../shared/types";

function note(id: string): Note {
  return {
    id,
    title: id,
    contentMarkdown: "正文",
    notebookId: "inbox",
    notebookName: "收件箱",
    isFavorite: false,
    version: 1,
    deletedAt: null,
    createdAt: 1,
    updatedAt: 1,
  } as Note;
}

describe("per-note save failures do not block unrelated work", () => {
  test("exporting a saved note proceeds while another note has a failed draft", async () => {
    const flushed: Array<string | undefined> = [];
    const warnings: string[] = [];
    const anchors: Array<{ href: string }> = [];
    const originalDocument = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => {
        const anchor = {
          href: "",
          click() {},
          remove() {},
        };
        anchors.push(anchor);
        return anchor;
      },
      body: { appendChild() {} },
    };
    let exporter!: ReturnType<typeof useWorkspaceExport>;
    try {
      renderToString(
        React.createElement(function Harness() {
          exporter = useWorkspaceExport({
            activePane: "primary",
            splitSelectedRef: { current: null },
            splitIsNoteLoading: false,
            selectedRef: { current: note("note-b") },
            isNoteLoading: false,
            flushEditorDraftRef: { current: () => undefined },
            flushPendingSaves: async (_mode, noteId) => {
              flushed.push(noteId);
            },
            // note-a 冲突未保存；note-b 已保存。
            hasUnsavedWork: (noteId) => noteId !== "note-b",
            notifyWarning: (message) => warnings.push(message),
            notifyError: (message) => warnings.push(message),
          });
          return null;
        }),
      );
      await exporter.handleExportNote();
    } finally {
      (globalThis as unknown as { document: unknown }).document = originalDocument;
    }
    expect(flushed).toEqual(["note-b"]);
    expect(warnings).toEqual([]);
    expect(anchors.map((anchor) => anchor.href)).toEqual(["/api/notes/note-b/export"]);
  });

  test("collection navigation persists failed drafts and proceeds", async () => {
    const calls: string[] = [];
    const options = {
      view: "all",
      query: "",
      queryDraft: "",
      navigationIntentRef: { current: 0 },
      setView: () => calls.push("setView"),
      setNotebookId: () => calls.push("setNotebookId"),
      setQuery: () => calls.push("setQuery"),
      setQueryDraft: () => undefined,
      setTasksOpen: (open: boolean) => calls.push(`tasks:${open}`),
      setKanbanOpen: () => undefined,
      setMemosOpen: () => undefined,
      setCardEditingNoteId: () => undefined,
      kanbanReturnRef: { current: false },
      searchOriginRef: { current: null },
      requestListTransition: () => undefined,
      refreshNotes: () => undefined,
      openMobileList: () => undefined,
      openMobileWorkbench: () => undefined,
      openMobileTasks: () => calls.push("openMobileTasks"),
      openMobileKanban: () => undefined,
      openMobileMemos: () => undefined,
      openMobileNote: () => undefined,
      flushSecondaryDraft: () => undefined,
      flushPendingSaves: async () => undefined,
      hasUnsavedWork: () => true,
      flushDraftRecoveries: () => calls.push("flushDraftRecoveries"),
      notifyWarning: (message: string) => calls.push(`warning:${message}`),
      flushEditorDraftRef: { current: () => undefined },
      splitNoteId: null,
      closeSplit: () => undefined,
      viewLayout: "three-column",
      selectNote: () => undefined,
    } as unknown as UseWorkspaceNavigationOptions;
    await openCollectionDestination(options, "tasks");
    expect(calls).toContain("flushDraftRecoveries");
    expect(calls).toContain("tasks:true");
    expect(calls).toContain("openMobileTasks");
  });
});
