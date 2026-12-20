import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { Note } from "../../../shared/types";
import { ApiError, api } from "../../api";
import {
  cacheServerNote,
  fetchServerNoteSnapshot,
  readCachedServerNote,
} from "../../core/query-cache";
import { queryKeys } from "../../core/query-keys";
import { isMissingNoteError, noteSaveFailureState } from "../../services/note-save-engine";
import type { SaveState } from "../../services/note-save-model";
import { clearMissingDraft } from "../drafts/draft-recovery";
import { noteMetadataSnapshot, type NoteDraft } from "../helpers";
import { loadNoteSession, needsEditorReloadAfterLoad } from "./note-session";
import { applyNoteDraft } from "../../services/note-save-model";

type Setter<T> = Dispatch<SetStateAction<T>>;

export type SelectedNoteSessionOptions = {
  userId: string | null;
  queryClient: QueryClient;
  linkedSnapshotRef: MutableRefObject<Note | null>;
  selectedRef: MutableRefObject<Note | null>;
  activeNoteIdRef: MutableRefObject<string | null>;
  noteLoadRequestRef: MutableRefObject<number>;
  pendingSavesRef: MutableRefObject<Map<string, NoteDraft>>;
  failedSavesRef: MutableRefObject<Map<string, unknown>>;
  editorMarkdownDirtyNoteRef: MutableRefObject<string | null>;
  markNoteMissing: (noteId: string, reason: ApiError) => void;
  trashOperationsRef: MutableRefObject<Set<string>>;
  persistRef: MutableRefObject<(note: Note | NoteDraft) => void>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  setEditorFocusNoteId: Setter<string | null>;
  setIsNoteLoading: Setter<boolean>;
  setNoteReloadToken: Setter<number>;
  setSaveState: Setter<SaveState>;
  setSelectedNote: (note: Note | null) => void;
  setSelectedId: Setter<string | null>;
  setCardEditingNoteId: Setter<string | null>;
  notifyWarning: (message: string) => void;
  notifyError: (message: string) => void;
  navigate: (path: string, options?: { replace?: boolean }) => void;
};

export async function loadSelectedNoteSession(options: SelectedNoteSessionOptions, id: string) {
  const {
    userId,
    queryClient,
    linkedSnapshotRef,
    selectedRef,
    activeNoteIdRef,
    noteLoadRequestRef,
    pendingSavesRef,
    failedSavesRef,
    editorMarkdownDirtyNoteRef,
    markNoteMissing,
    trashOperationsRef,
    persistRef,
    flushEditorDraftRef,
    setEditorFocusNoteId,
    setIsNoteLoading,
    setNoteReloadToken,
    setSaveState,
    setSelectedNote,
    setSelectedId,
    setCardEditingNoteId,
    notifyWarning,
    notifyError,
    navigate,
  } = options;
  if (!userId) return;
  void queryClient.cancelQueries({ queryKey: ["notes", userId, "detail"] });
  setEditorFocusNoteId((current) => (current === id ? current : null));
  const requestId = ++noteLoadRequestRef.current;
  let previousNote = selectedRef.current;
  if (previousNote?.id !== id) {
    flushEditorDraftRef.current();
    previousNote = selectedRef.current;
  }
  const detailKey = queryKeys.notes.detail(userId, id);
  const pendingNote = pendingSavesRef.current.get(id);
  const failedSave = failedSavesRef.current.get(id);
  const cachedNote = readCachedServerNote(queryClient, userId, id);
  // Consume only the snapshot from this deep link. Normal selections still revalidate.
  const linked = linkedSnapshotRef.current;
  linkedSnapshotRef.current = null;
  const initialNote = cachedNote ? applyNoteDraft(cachedNote, pendingNote) : null;
  activeNoteIdRef.current = id;
  if (initialNote) {
    selectedRef.current = initialNote;
    setSelectedNote(noteMetadataSnapshot(initialNote));
    setIsNoteLoading(false);
  } else {
    setIsNoteLoading(true);
  }
  setSaveState(failedSave ? noteSaveFailureState(failedSave) : pendingNote ? "saving" : "idle");
  try {
    const result = await loadNoteSession({
      userId,
      noteId: id,
      getCurrent: () => selectedRef.current,
      pendingAtStart: pendingNote,
      fetchServerNote: () =>
        linked && linked === previousNote && linked === cachedNote
          ? Promise.resolve(linked)
          : fetchServerNoteSnapshot(queryClient, userId, id, (requestSignal) =>
              api.getNote(id, { signal: requestSignal }).then((response) => response.note),
            ),
      pendingSaves: pendingSavesRef.current,
      failedSaves: failedSavesRef.current,
      trashOperations: trashOperationsRef.current,
      isCurrent: () => requestId === noteLoadRequestRef.current && activeNoteIdRef.current === id,
    });
    if (result.kind === "stale") return;
    if (result.kind === "missing") {
      if (selectedRef.current?.id !== id) flushEditorDraftRef.current();
      selectedRef.current = result.note;
      setSelectedNote(noteMetadataSnapshot(result.note));
      markNoteMissing(id, result.reason);
      setIsNoteLoading(false);
      if (
        editorMarkdownDirtyNoteRef.current !== id &&
        needsEditorReloadAfterLoad(result, initialNote)
      )
        setNoteReloadToken((value) => value + 1);
      return;
    }
    clearMissingDraft(userId, id);
    cacheServerNote(queryClient, userId, result.serverNote);
    if (result.recovery) {
      const remainingDrafts = result.recovery.otherDraft ? "。重新打开笔记可继续处理其他草稿" : "";
      if (result.recovery.conflict) {
        setSaveState("conflict");
        notifyWarning(
          `已保留未保存草稿；服务器版本已变化，请先复制需要的修改再重新载入${remainingDrafts}`,
        );
      } else {
        notifyWarning(`已恢复一份未保存草稿${remainingDrafts}`);
      }
    }
    if (selectedRef.current?.id !== id) flushEditorDraftRef.current();
    selectedRef.current = result.display;
    setSelectedNote(noteMetadataSnapshot(result.display));
    setIsNoteLoading(false);
    if (
      editorMarkdownDirtyNoteRef.current !== id &&
      needsEditorReloadAfterLoad(result, initialNote)
    )
      setNoteReloadToken((value) => value + 1);
    if (result.retryDraft) persistRef.current(result.retryDraft);
  } catch (reason) {
    if (requestId !== noteLoadRequestRef.current || activeNoteIdRef.current !== id) return;
    if (reason instanceof Error && reason.name === "AbortError") return;
    if (isMissingNoteError(reason)) {
      queryClient.removeQueries({ queryKey: detailKey });
    }
    setIsNoteLoading(false);
    if (reason instanceof ApiError && reason.status === 401) {
      navigate(`/login${window.location.search}`, { replace: true });
      return;
    }
    if (initialNote) {
      notifyError("刷新笔记失败，当前显示缓存内容");
      return;
    }
    if (previousNote) {
      const restoredNote = previousNote;
      const previousFailure = failedSavesRef.current.get(restoredNote.id);
      setSaveState(
        previousFailure
          ? noteSaveFailureState(previousFailure)
          : pendingSavesRef.current.has(restoredNote.id)
            ? "saving"
            : "idle",
      );
      activeNoteIdRef.current = restoredNote.id;
      selectedRef.current = restoredNote;
      setSelectedId(restoredNote.id);
      setSelectedNote(noteMetadataSnapshot(restoredNote));
      setCardEditingNoteId((current) => (current === id ? restoredNote.id : current));
    } else {
      activeNoteIdRef.current = null;
      selectedRef.current = null;
      setSelectedId(null);
      setSelectedNote(null);
    }
    notifyError("无法打开这篇笔记");
  }
}
