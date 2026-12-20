import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { Note, NoteSummary, NoteView } from "../../../shared/types";
import { ApiError, api } from "../../api";
import { cacheServerNote } from "../../core/query-cache";
import { isMissingNoteError } from "../../services/note-save-engine";
import type { SaveState } from "../../services/note-save-model";
import type { ConfirmRequest } from "../dialogs";
import { readMissingNoteDraft } from "../drafts/draft-recovery";
import {
  errorMessage,
  noteMetadataSnapshot,
  toNoteDraft,
  toNoteSummary,
  type NoteDraft,
} from "../helpers";
import { refreshSelectedNote } from "./selected-note-sync";
import type { MobileListContext } from "../use-mobile-navigation";

export type UseWorkspaceNoteSyncOptions = {
  userId: string | null;
  ready: boolean;
  initialLinkedNoteId: string | null;
  linkedSnapshotRef: MutableRefObject<Note | null>;
  pendingLinkedNoteRef: MutableRefObject<string | null>;
  selectedRef: MutableRefObject<Note | null>;
  activeNoteIdRef: MutableRefObject<string | null>;
  noteAbortRef: MutableRefObject<AbortController | null>;
  noteOpeningRef: MutableRefObject<Promise<void> | null>;
  noteLoadRequestRef: MutableRefObject<number>;
  splitSelectedRef: MutableRefObject<Note | null>;
  splitNoteIdRef: MutableRefObject<string | null>;
  splitAbortRef: MutableRefObject<AbortController | null>;
  splitNoteOpeningRef: MutableRefObject<Promise<void> | null>;
  splitLoadRequestRef: MutableRefObject<number>;
  pendingSavesRef: MutableRefObject<Map<string, NoteDraft>>;
  failedSavesRef: MutableRefObject<Map<string, unknown>>;
  editorMarkdownDirtyNoteRef: MutableRefObject<string | null>;
  splitMarkdownDirtyNoteRef: MutableRefObject<string | null>;
  notesRef: MutableRefObject<NoteSummary[]>;
  replaceList: (notes: NoteSummary[]) => void;
  setSelectedNote: (note: Note | null) => void;
  setSplitSelectedNote: (note: Note | null) => void;
  setNoteReloadToken: Dispatch<SetStateAction<number>>;
  setSplitNoteReloadToken: Dispatch<SetStateAction<number>>;
  setSaveState: Dispatch<SetStateAction<SaveState>>;
  setSplitSaveState: Dispatch<SetStateAction<SaveState>>;
  setIsNoteLoading: Dispatch<SetStateAction<boolean>>;
  setView: Dispatch<SetStateAction<NoteView>>;
  setNotebookId: Dispatch<SetStateAction<string | undefined>>;
  setQuery: (next: string) => void;
  setCardEditingNoteId: Dispatch<SetStateAction<string | null>>;
  selectNote: (id: string | null) => void;
  openMobileNote: (context: MobileListContext) => void;
  closeSplitRef: MutableRefObject<() => void>;
  markNoteMissing: (noteId: string, reason: ApiError) => void;
  clearPendingForNote: (noteId: string, savedDraft?: NoteDraft) => void;
  removeFromList: (noteId: string) => void;
  invalidateCollections: () => void;
  reloadNotes: () => void;
  requestConfirm: (request: Omit<ConfirmRequest, "id">) => void;
  notifyWarning: (message: string) => void;
  notifyError: (message: string) => void;
  navigate: (to: string, options?: { replace?: boolean }) => void;
};

export function openInitialLinkedNote(
  options: UseWorkspaceNoteSyncOptions,
  queryClient: QueryClient,
  controller: AbortController,
) {
  const { userId, initialLinkedNoteId } = options;
  if (!userId || !initialLinkedNoteId) return;
  // Consume the link before creating page entries so returning to the list
  // and refreshing does not reopen the linked note.
  const linkedUrl = new URL(window.location.href);
  linkedUrl.searchParams.delete("note");
  window.history.replaceState(
    window.history.state,
    "",
    `${linkedUrl.pathname}${linkedUrl.search}${linkedUrl.hash}`,
  );
  void api
    .getNote(initialLinkedNoteId, { signal: controller.signal })
    .catch(async (error) => {
      if (!isMissingNoteError(error) || controller.signal.aborted) throw error;
      const note = await readMissingNoteDraft(userId, initialLinkedNoteId);
      if (!note || controller.signal.aborted) throw error;
      options.pendingSavesRef.current.set(note.id, toNoteDraft(note));
      options.markNoteMissing(note.id, error);
      return { note, localDraft: true as const };
    })
    .then((result) => {
      const { note } = result;
      const localDraft = "localDraft" in result;
      if (controller.signal.aborted) return;
      options.invalidateCollections();
      if (!localDraft) {
        cacheServerNote(queryClient, userId, note);
        options.linkedSnapshotRef.current = note;
      }
      options.selectedRef.current = note;
      options.setSelectedNote(noteMetadataSnapshot(note));
      options.setView(note.deletedAt !== null ? "trash" : "all");
      options.setNotebookId(note.deletedAt !== null ? undefined : note.notebookId);
      options.setQuery("");
      options.selectNote(note.id);
      options.setCardEditingNoteId(note.id);
      options.openMobileNote({
        view: note.deletedAt !== null ? "trash" : "all",
        notebookId: note.deletedAt !== null ? undefined : note.notebookId,
        query: "",
        noteId: note.id,
        searchOrigin: null,
      });
    })
    .catch((error) => {
      if (!controller.signal.aborted) {
        options.notifyError(errorMessage(error, "无法打开链接中的笔记"));
      }
    })
    .finally(() => {
      if (controller.signal.aborted) return;
      options.pendingLinkedNoteRef.current = null;
      const url = new URL(window.location.href);
      url.searchParams.delete("note");
      window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}${url.hash}`,
      );
      options.reloadNotes();
    });
}

export function refreshPrimaryNoteFromRemote(
  options: UseWorkspaceNoteSyncOptions,
  queryClient: QueryClient,
  noteId: string,
) {
  return refreshSelectedNote(noteId, {
    selectedRef: options.selectedRef,
    activeNoteIdRef: options.activeNoteIdRef,
    noteAbortRef: options.noteAbortRef,
    noteOpeningRef: options.noteOpeningRef,
    noteLoadRequestRef: options.noteLoadRequestRef,
    hasPendingWork: (id) =>
      options.pendingSavesRef.current.has(id) ||
      options.failedSavesRef.current.has(id) ||
      options.editorMarkdownDirtyNoteRef.current === id,
    onConflict: () => {
      options.setSaveState("conflict");
      options.notifyWarning("当前笔记已在其他设备更新，请先保存或重新载入");
    },
    onMissingWithDraft: options.markNoteMissing,
    onUpdated: (note, reloadEditor = true, serverNote = note) => {
      if (options.userId) cacheServerNote(queryClient, options.userId, serverNote);
      options.setSelectedNote(noteMetadataSnapshot(note));
      options.replaceList(
        options.notesRef.current.map((n) =>
          n.id === noteId ? { ...n, ...toNoteSummary(note) } : n,
        ),
      );
      if (reloadEditor) {
        options.setNoteReloadToken((value) => value + 1);
        options.setSaveState("idle");
      }
    },
    onUnauthorized: () => options.navigate(`/login${window.location.search}`, { replace: true }),
    onNotFound: (id) => {
      if (options.notesRef.current.some((note) => note.id === id)) options.removeFromList(id);
      else if (options.activeNoteIdRef.current === id) options.selectNote(null);
    },
    onError: () => options.notifyError("同步当前笔记失败，请稍后重试"),
  });
}

export function refreshSecondaryNoteFromRemote(
  options: UseWorkspaceNoteSyncOptions,
  queryClient: QueryClient,
  noteId: string,
) {
  return refreshSelectedNote(noteId, {
    selectedRef: options.splitSelectedRef,
    activeNoteIdRef: options.splitNoteIdRef,
    noteAbortRef: options.splitAbortRef,
    noteOpeningRef: options.splitNoteOpeningRef,
    noteLoadRequestRef: options.splitLoadRequestRef,
    hasPendingWork: (id) =>
      options.pendingSavesRef.current.has(id) ||
      options.failedSavesRef.current.has(id) ||
      options.splitMarkdownDirtyNoteRef.current === id,
    onConflict: () => {
      options.setSplitSaveState("conflict");
      options.notifyWarning("分栏中的笔记已在其他设备更新，请先保存或重新载入");
    },
    onMissingWithDraft: options.markNoteMissing,
    onUpdated: (note, reloadEditor = true, serverNote = note) => {
      if (options.userId) cacheServerNote(queryClient, options.userId, serverNote);
      options.setSplitSelectedNote(noteMetadataSnapshot(note));
      options.replaceList(
        options.notesRef.current.map((n) =>
          n.id === noteId ? { ...n, ...toNoteSummary(note) } : n,
        ),
      );
      if (reloadEditor) {
        options.setSplitNoteReloadToken((value) => value + 1);
        options.setSplitSaveState("idle");
      }
    },
    onUnauthorized: () => options.navigate(`/login${window.location.search}`, { replace: true }),
    onNotFound: () => {
      if (options.splitNoteIdRef.current === noteId) options.closeSplitRef.current();
    },
    onError: () => options.notifyError("同步分栏笔记失败，请稍后重试"),
  });
}

export async function reloadActiveNoteFromRemote(
  options: UseWorkspaceNoteSyncOptions,
  queryClient: QueryClient,
) {
  const current = options.selectedRef.current;
  if (!current) return;
  options.noteAbortRef.current?.abort();
  const controller = new AbortController();
  options.noteAbortRef.current = controller;
  const requestId = ++options.noteLoadRequestRef.current;
  options.setIsNoteLoading(true);
  try {
    const result = await api.getNote(current.id, { signal: controller.signal });
    if (
      requestId !== options.noteLoadRequestRef.current ||
      options.selectedRef.current?.id !== result.note.id
    ) {
      return;
    }
    if (options.userId) cacheServerNote(queryClient, options.userId, result.note);
    options.clearPendingForNote(current.id);
    options.selectedRef.current = result.note;
    options.setSelectedNote(noteMetadataSnapshot(result.note));
    options.setNoteReloadToken((value) => value + 1);
    options.setSaveState("idle");
  } catch (reason) {
    if (reason instanceof Error && reason.name === "AbortError") return;
    if (requestId !== options.noteLoadRequestRef.current) return;
    options.notifyError("重新载入失败，请重试");
  } finally {
    if (requestId === options.noteLoadRequestRef.current) options.setIsNoteLoading(false);
  }
}
