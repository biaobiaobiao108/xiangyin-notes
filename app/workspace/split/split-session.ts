import type { Dispatch, SetStateAction } from "react";
import type { Note, NoteSummary, Notebook } from "../../../shared/types";
import { ApiError, api } from "../../api";
import { noteMetadataSnapshot } from "../helpers";
import { loadNoteSession, needsEditorReloadAfterLoad } from "../notes/note-session";
import type { ConfirmRequest } from "../dialogs";
import { noteSaveFailureState } from "../../services/note-save-engine";
import type { NoteSaveQueuePort, SaveState } from "../../services/note-save-model";
import type { ViewLayout } from "../use-workspace-preferences";

type Ref<T> = { current: T };
type Setter<T> = Dispatch<SetStateAction<T>>;
type Queue = NoteSaveQueuePort;
type SearchResult = { id: string; query: string; token: number } | null;

export type UseWorkspaceSplitOptions = {
  userId: string | null;
  ready: boolean;
  splitNoteId: string | null;
  splitNoteIdRef: Ref<string | null>;
  splitSelectedRef: Ref<Note | null>;
  splitLoadRequestRef: Ref<number>;
  splitNoteOpeningRef: Ref<Promise<void> | null>;
  splitAbortRef: Ref<AbortController | null>;
  splitMarkdownReaderRef: Ref<((noteId: string) => string | null) | null>;
  splitMarkdownDirtyNoteRef: Ref<string | null>;
  closeSplitRef: Ref<() => void>;
  pendingSavesRef: Queue["pendingSavesRef"];
  failedSavesRef: Queue["failedSavesRef"];
  markNoteMissing: Queue["markNoteMissing"];
  clearPendingForNote: Queue["clearPendingForNote"];
  persistRef: Ref<Queue["persist"]>;
  persist: Queue["persist"];
  trashOperationsRef: Ref<Set<string>>;
  notesRef: Ref<NoteSummary[]>;
  notebooks: Notebook[];
  setSplitIsNoteLoading: Setter<boolean>;
  setSplitSaveState: Setter<SaveState>;
  setSplitNoteId: Setter<string | null>;
  setSplitSelectedNote: Setter<Note | null>;
  setSplitNoteReloadToken: Setter<number>;
  setActivePane: Setter<"primary" | "secondary">;
  setResultSearch: Setter<SearchResult>;
  requestConfirm: (request: Omit<ConfirmRequest, "id">) => void;
  notifyWarning: (message: string) => void;
  isMobileViewport: boolean;
  viewLayout: ViewLayout;
  cardEditingNoteId: string | null;
  selectedId: string | null;
  setCardEditingNoteId: Setter<string | null>;
  selectNote: (id: string | null) => void;
  setSplitPickerOpen: Setter<boolean>;
  setEditorFocusNoteId: Setter<string | null>;
  setSidebarCollapsed: Setter<boolean>;
  replaceList: (notes: NoteSummary[]) => void;
  focusSplitPane?: () => void;
};

export function flushSecondaryNoteDraft(options: UseWorkspaceSplitOptions) {
  const split = options.splitSelectedRef.current;
  if (split && !options.trashOperationsRef.current.has(split.id)) {
    const md = options.splitMarkdownReaderRef.current?.(split.id);
    if (md != null && md !== split.contentMarkdown) {
      const next = { ...split, contentMarkdown: md };
      options.splitSelectedRef.current = next;
      options.persistRef.current(next, ["contentMarkdown"]);
    }
  }
}

export async function fetchSplitNoteSession(
  options: UseWorkspaceSplitOptions,
  id: string,
  discardRecovery = false,
) {
  if (!options.userId || options.splitNoteIdRef.current !== id) return;
  options.splitAbortRef.current?.abort();
  const controller = new AbortController();
  options.splitAbortRef.current = controller;
  options.splitLoadRequestRef.current += 1;
  const requestId = options.splitLoadRequestRef.current;
  const isCurrent = () =>
    requestId === options.splitLoadRequestRef.current &&
    options.splitNoteIdRef.current === id &&
    !controller.signal.aborted;
  options.setSplitIsNoteLoading(true);
  const pendingNote = options.pendingSavesRef.current.get(id);
  const failedSave = options.failedSavesRef.current.get(id);
  const displayed = options.splitSelectedRef.current;
  options.setSplitSaveState(
    failedSave ? noteSaveFailureState(failedSave) : pendingNote ? "saving" : "idle",
  );
  try {
    const result = await loadNoteSession({
      userId: options.userId,
      noteId: id,
      getCurrent: () => options.splitSelectedRef.current,
      pendingAtStart: pendingNote,
      discardRecovery,
      signal: controller.signal,
      fetchServerNote: (signal) => api.getNote(id, { signal }).then((response) => response.note),
      pendingSaves: options.pendingSavesRef.current,
      failedSaves: options.failedSavesRef.current,
      trashOperations: options.trashOperationsRef.current,
      isCurrent,
      clearPending: options.clearPendingForNote,
    });
    if (!isCurrent()) return;
    if (result.kind === "stale") {
      options.setSplitIsNoteLoading(false);
      return;
    }
    if (result.kind === "missing") {
      if (options.splitSelectedRef.current?.id !== id) flushSecondaryNoteDraft(options);
      options.splitSelectedRef.current = result.note;
      options.setSplitSelectedNote(noteMetadataSnapshot(result.note));
      options.markNoteMissing(id, result.reason);
      options.setSplitIsNoteLoading(false);
      if (
        (discardRecovery || options.splitMarkdownDirtyNoteRef.current !== id) &&
        needsEditorReloadAfterLoad(result, displayed)
      ) {
        options.setSplitNoteReloadToken((value) => value + 1);
      }
      return;
    }
    if (result.recovery) {
      const remainingDrafts = result.recovery.otherDraft ? "。重新打开笔记可继续处理其他草稿" : "";
      if (result.recovery.conflict) {
        options.setSplitSaveState("conflict");
        options.notifyWarning(
          `已保留未保存草稿；服务器版本已变化，请先复制需要的修改再重新载入${remainingDrafts}`,
        );
      } else {
        options.notifyWarning(`已恢复一份未保存草稿${remainingDrafts}`);
      }
    }
    if (options.splitSelectedRef.current?.id !== id) flushSecondaryNoteDraft(options);
    options.splitSelectedRef.current = result.display;
    options.setSplitSelectedNote(noteMetadataSnapshot(result.display));
    options.setSplitIsNoteLoading(false);
    if (discardRecovery) options.setSplitSaveState("idle");
    if (
      (discardRecovery || options.splitMarkdownDirtyNoteRef.current !== id) &&
      needsEditorReloadAfterLoad(result, displayed, discardRecovery)
    ) {
      options.setSplitNoteReloadToken((value) => value + 1);
    }
    if (result.retryDraft) options.persistRef.current(result.retryDraft);
  } catch (reason) {
    if (!isCurrent()) return;
    if (reason instanceof Error && reason.name === "AbortError") return;
    options.notifyWarning(
      reason instanceof ApiError && reason.status === 401
        ? "登录状态已失效，请重新登录"
        : "打开分屏笔记失败，请重试",
    );
    options.setSplitIsNoteLoading(false);
    if (discardRecovery) return;
    options.setSplitNoteId(null);
    options.setSplitSelectedNote(null);
    options.splitSelectedRef.current = null;
    options.setActivePane("primary");
  }
}

export function applySplitNoteChange(
  options: UseWorkspaceSplitOptions,
  noteId: string,
  patch: { title?: string; contentMarkdown?: string; notebookId?: string },
) {
  const current = options.splitSelectedRef.current;
  if (!current || current.id !== noteId || options.trashOperationsRef.current.has(noteId)) return;
  if (
    (patch.title === undefined || patch.title === current.title) &&
    (patch.contentMarkdown === undefined || patch.contentMarkdown === current.contentMarkdown) &&
    (patch.notebookId === undefined || patch.notebookId === current.notebookId)
  ) {
    return;
  }
  const targetNotebook = patch.notebookId
    ? options.notebooks.find((nb) => nb.id === patch.notebookId)
    : undefined;
  const next = {
    ...current,
    ...patch,
    ...(targetNotebook ? { notebookName: targetNotebook.name } : {}),
  };
  options.splitSelectedRef.current = next;
  const contentOnlyChange =
    patch.contentMarkdown !== undefined &&
    patch.title === undefined &&
    patch.notebookId === undefined;
  if (!contentOnlyChange) {
    options.setSplitSelectedNote(noteMetadataSnapshot(next));
    const summaryPatch: Partial<NoteSummary> = {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.notebookId !== undefined ? { notebookId: patch.notebookId } : {}),
      ...(targetNotebook ? { notebookName: targetNotebook.name } : {}),
    };
    options.replaceList(
      options.notesRef.current.map((note) =>
        note.id === current.id ? { ...note, ...summaryPatch } : note,
      ),
    );
  }
  options.persist(next, Object.keys(patch) as Array<"title" | "contentMarkdown" | "notebookId">);
}
