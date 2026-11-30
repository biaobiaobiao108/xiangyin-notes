import { useCallback, useEffect, type Dispatch, type SetStateAction } from "react";
import type { Note, NoteSummary, Notebook } from "../../../shared/types";
import { ApiError, api } from "../../api";
import { noteMetadataSnapshot } from "../helpers";
import { loadNoteSession, needsEditorReloadAfterLoad } from "../notes/note-session";
import type { ConfirmRequest } from "../dialogs";
import {
  noteSaveFailureState,
  type NoteSaveQueuePort,
  type SaveState,
} from "../../services/note-save-engine";
import type { ViewLayout } from "../use-workspace-preferences";

type Ref<T> = { current: T };
type Setter<T> = Dispatch<SetStateAction<T>>;
type Queue = NoteSaveQueuePort;
type SearchResult = { id: string; query: string; token: number } | null;

type Options = {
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
};

export function useWorkspaceSplit({
  userId,
  ready,
  splitNoteId,
  splitNoteIdRef,
  splitSelectedRef,
  splitLoadRequestRef,
  splitNoteOpeningRef,
  splitAbortRef,
  splitMarkdownReaderRef,
  splitMarkdownDirtyNoteRef,
  closeSplitRef,
  pendingSavesRef,
  failedSavesRef,
  markNoteMissing,
  clearPendingForNote,
  persistRef,
  persist,
  trashOperationsRef,
  notesRef,
  notebooks,
  setSplitIsNoteLoading,
  setSplitSaveState,
  setSplitNoteId,
  setSplitSelectedNote,
  setSplitNoteReloadToken,
  setActivePane,
  setResultSearch,
  requestConfirm,
  notifyWarning,
  isMobileViewport,
  viewLayout,
  cardEditingNoteId,
  selectedId,
  setCardEditingNoteId,
  selectNote,
  setSplitPickerOpen,
  setEditorFocusNoteId,
  setSidebarCollapsed,
  replaceList,
}: Options) {
  const flushSecondaryDraft = useCallback(() => {
    const split = splitSelectedRef.current;
    if (split && !trashOperationsRef.current.has(split.id)) {
      const md = splitMarkdownReaderRef.current?.(split.id);
      if (md != null && md !== split.contentMarkdown) {
        const next = { ...split, contentMarkdown: md };
        splitSelectedRef.current = next;
        persistRef.current(next, ["contentMarkdown"]);
      }
    }
  }, [persistRef, splitMarkdownReaderRef, splitSelectedRef, trashOperationsRef]);

  const fetchSplitNote = useCallback(
    async (id: string, discardRecovery = false) => {
      if (!userId || splitNoteIdRef.current !== id) return;
      splitAbortRef.current?.abort();
      const controller = new AbortController();
      splitAbortRef.current = controller;
      splitLoadRequestRef.current += 1;
      const requestId = splitLoadRequestRef.current;
      setSplitIsNoteLoading(true);
      const pendingNote = pendingSavesRef.current.get(id);
      const failedSave = failedSavesRef.current.get(id);
      const displayed = splitSelectedRef.current;
      setSplitSaveState(
        failedSave ? noteSaveFailureState(failedSave) : pendingNote ? "saving" : "idle",
      );
      try {
        const result = await loadNoteSession({
          userId,
          noteId: id,
          getCurrent: () => splitSelectedRef.current,
          pendingAtStart: pendingNote,
          discardRecovery,
          signal: controller.signal,
          fetchServerNote: (signal) =>
            api.getNote(id, { signal }).then((response) => response.note),
          pendingSaves: pendingSavesRef.current,
          failedSaves: failedSavesRef.current,
          trashOperations: trashOperationsRef.current,
          isCurrent: () =>
            requestId === splitLoadRequestRef.current && splitNoteIdRef.current === id,
          clearPending: clearPendingForNote,
        });
        if (result.kind === "stale") return;
        if (result.kind === "missing") {
          if (splitSelectedRef.current?.id !== id) flushSecondaryDraft();
          splitSelectedRef.current = result.note;
          setSplitSelectedNote(noteMetadataSnapshot(result.note));
          markNoteMissing(id, result.reason);
          setSplitIsNoteLoading(false);
          if (
            (discardRecovery || splitMarkdownDirtyNoteRef.current !== id) &&
            needsEditorReloadAfterLoad(result, displayed)
          )
            setSplitNoteReloadToken((value) => value + 1);
          return;
        }
        if (result.recovery) {
          const remainingDrafts = result.recovery.otherDraft
            ? "。重新打开笔记可继续处理其他草稿"
            : "";
          if (result.recovery.conflict) {
            setSplitSaveState("conflict");
            notifyWarning(
              `已保留未保存草稿；服务器版本已变化，请先复制需要的修改再重新载入${remainingDrafts}`,
            );
          } else {
            notifyWarning(`已恢复一份未保存草稿${remainingDrafts}`);
          }
        }
        if (splitSelectedRef.current?.id !== id) flushSecondaryDraft();
        splitSelectedRef.current = result.display;
        setSplitSelectedNote(noteMetadataSnapshot(result.display));
        setSplitIsNoteLoading(false);
        if (discardRecovery) setSplitSaveState("idle");
        if (
          (discardRecovery || splitMarkdownDirtyNoteRef.current !== id) &&
          needsEditorReloadAfterLoad(result, displayed, discardRecovery)
        )
          setSplitNoteReloadToken((value) => value + 1);
        if (result.retryDraft) persistRef.current(result.retryDraft);
      } catch (reason) {
        if (requestId !== splitLoadRequestRef.current) return;
        if (reason instanceof Error && reason.name === "AbortError") return;
        notifyWarning(
          reason instanceof ApiError && reason.status === 401
            ? "登录状态已失效，请重新登录"
            : "打开分屏笔记失败，请重试",
        );
        setSplitIsNoteLoading(false);
        setSplitNoteId(null);
        setSplitSelectedNote(null);
        splitSelectedRef.current = null;
        setActivePane("primary");
      }
    },
    [
      userId,
      clearPendingForNote,
      failedSavesRef,
      flushSecondaryDraft,
      markNoteMissing,
      notifyWarning,
      pendingSavesRef,
      persistRef,
      setActivePane,
      setSplitIsNoteLoading,
      setSplitNoteId,
      setSplitNoteReloadToken,
      setSplitSelectedNote,
      setSplitSaveState,
      splitAbortRef,
      splitLoadRequestRef,
      splitNoteIdRef,
      splitSelectedRef,
      splitMarkdownDirtyNoteRef,
      trashOperationsRef,
    ],
  );
  const loadSplitNote = useCallback(
    async (id: string, discardRecovery = false) => {
      const opening = fetchSplitNote(id, discardRecovery);
      splitNoteOpeningRef.current = opening;
      try {
        await opening;
      } finally {
        if (splitNoteOpeningRef.current === opening) splitNoteOpeningRef.current = null;
      }
    },
    [fetchSplitNote, splitNoteOpeningRef],
  );
  const requestSplitConflictReload = useCallback(
    (noteId: string) => {
      if (splitSelectedRef.current?.id !== noteId) return;
      requestConfirm({
        eyebrow: "版本冲突",
        title: "重新载入最新版本？",
        description: "重新载入会使用服务器上的最新内容替换分栏中的内容，本地尚未保存的修改将丢失。",
        confirmLabel: "重新载入",
        onConfirm: () => void loadSplitNote(noteId, true),
      });
    },
    [loadSplitNote, requestConfirm, splitSelectedRef],
  );

  useEffect(() => {
    if (!ready || !splitNoteId) {
      splitLoadRequestRef.current += 1;
      splitAbortRef.current?.abort();
      setSplitIsNoteLoading(false);
      setSplitSelectedNote(null);
      splitSelectedRef.current = null;
      setSplitSaveState("idle");
      return;
    }
    // 移动端不渲染分屏：暂不请求，切回桌面后 effect 会重新加载。
    if (isMobileViewport) {
      splitAbortRef.current?.abort();
      setSplitIsNoteLoading(false);
      return;
    }
    void loadSplitNote(splitNoteId);
  }, [
    isMobileViewport,
    loadSplitNote,
    ready,
    setSplitIsNoteLoading,
    setSplitSaveState,
    setSplitSelectedNote,
    splitAbortRef,
    splitLoadRequestRef,
    splitNoteId,
    splitSelectedRef,
  ]);

  const closeSplit = useCallback(() => {
    flushSecondaryDraft();
    splitLoadRequestRef.current += 1;
    splitAbortRef.current?.abort();
    setResultSearch((current) => (current?.id === splitNoteIdRef.current ? null : current));
    setSplitNoteId(null);
    setSplitSelectedNote(null);
    splitSelectedRef.current = null;
    setSplitSaveState("idle");
    setActivePane("primary");
  }, [
    flushSecondaryDraft,
    setActivePane,
    setResultSearch,
    setSplitNoteId,
    setSplitSaveState,
    setSplitSelectedNote,
    splitAbortRef,
    splitLoadRequestRef,
    splitNoteIdRef,
    splitSelectedRef,
  ]);
  closeSplitRef.current = closeSplit;

  const openInSplit = useCallback(
    (noteId: string) => {
      if (isMobileViewport || viewLayout !== "cards") return;
      if (cardEditingNoteId === null) {
        if (selectedId && selectedId !== noteId) {
          setCardEditingNoteId(selectedId);
          if (splitNoteId && splitNoteId !== noteId) flushSecondaryDraft();
          setSplitNoteId(noteId);
          setActivePane("secondary");
          return;
        }
        selectNote(noteId);
        setCardEditingNoteId(noteId);
        setSplitPickerOpen(true);
        return;
      }
      if (noteId === selectedId) {
        setActivePane("primary");
        setEditorFocusNoteId(noteId);
        return;
      }
      if (noteId === splitNoteId) {
        setActivePane("secondary");
        return;
      }
      if (window.innerWidth < 1200) {
        setSidebarCollapsed(true);
      }
      if (splitNoteId && splitNoteId !== noteId) flushSecondaryDraft();
      setSplitNoteId(noteId);
      setActivePane("secondary");
    },
    [
      cardEditingNoteId,
      flushSecondaryDraft,
      isMobileViewport,
      selectNote,
      selectedId,
      setActivePane,
      setCardEditingNoteId,
      setEditorFocusNoteId,
      setSidebarCollapsed,
      setSplitNoteId,
      setSplitPickerOpen,
      splitNoteId,
      viewLayout,
    ],
  );

  const handleToggleSplit = useCallback(() => {
    if (splitNoteId) {
      closeSplit();
    } else {
      setSplitPickerOpen(true);
    }
  }, [closeSplit, setSplitPickerOpen, splitNoteId]);

  const handleSelectSplitNote = useCallback(
    (noteId: string) => {
      setSplitPickerOpen(false);
      if (viewLayout !== "cards") return;
      if (cardEditingNoteId === null) {
        const primaryId = selectedId ?? noteId;
        setCardEditingNoteId(primaryId);
        if (primaryId === noteId) return;
      }
      if (noteId === selectedId) {
        setActivePane("primary");
        setEditorFocusNoteId(noteId);
        return;
      }
      if (window.innerWidth < 1200) {
        setSidebarCollapsed(true);
      }
      if (splitNoteId && splitNoteId !== noteId) flushSecondaryDraft();
      setSplitNoteId(noteId);
      setActivePane("secondary");
    },
    [
      cardEditingNoteId,
      flushSecondaryDraft,
      selectedId,
      setActivePane,
      setCardEditingNoteId,
      setEditorFocusNoteId,
      setSidebarCollapsed,
      setSplitNoteId,
      setSplitPickerOpen,
      splitNoteId,
      viewLayout,
    ],
  );

  const onSplitNoteChange = useCallback(
    (noteId: string, patch: { title?: string; contentMarkdown?: string; notebookId?: string }) => {
      const current = splitSelectedRef.current;
      if (!current || current.id !== noteId || trashOperationsRef.current.has(noteId)) return;
      if (
        (patch.title === undefined || patch.title === current.title) &&
        (patch.contentMarkdown === undefined ||
          patch.contentMarkdown === current.contentMarkdown) &&
        (patch.notebookId === undefined || patch.notebookId === current.notebookId)
      )
        return;
      const targetNotebook = patch.notebookId
        ? notebooks.find((nb) => nb.id === patch.notebookId)
        : undefined;
      const next = {
        ...current,
        ...patch,
        ...(targetNotebook ? { notebookName: targetNotebook.name } : {}),
      };
      splitSelectedRef.current = next;
      const contentOnlyChange =
        patch.contentMarkdown !== undefined &&
        patch.title === undefined &&
        patch.notebookId === undefined;
      if (!contentOnlyChange) {
        setSplitSelectedNote(noteMetadataSnapshot(next));
        const summaryPatch: Partial<NoteSummary> = {
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.notebookId !== undefined ? { notebookId: patch.notebookId } : {}),
          ...(targetNotebook ? { notebookName: targetNotebook.name } : {}),
        };
        replaceList(
          notesRef.current.map((note) =>
            note.id === current.id ? { ...note, ...summaryPatch } : note,
          ),
        );
      }
      persist(next, Object.keys(patch) as Array<"title" | "contentMarkdown" | "notebookId">);
    },
    [
      notebooks,
      notesRef,
      persist,
      replaceList,
      setSplitSelectedNote,
      splitSelectedRef,
      trashOperationsRef,
    ],
  );

  return {
    requestSplitConflictReload,
    flushSecondaryDraft,
    closeSplit,
    openInSplit,
    handleToggleSplit,
    handleSelectSplitNote,
    onSplitNoteChange,
  };
}
