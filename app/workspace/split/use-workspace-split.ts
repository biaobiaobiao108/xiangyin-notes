import { useCallback, useEffect, useRef } from "react";
import {
  applySplitNoteChange,
  fetchSplitNoteSession,
  flushSecondaryNoteDraft,
  type UseWorkspaceSplitOptions,
} from "./split-session";

export function useWorkspaceSplit(options: UseWorkspaceSplitOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const {
    ready,
    splitNoteId,
    selectedId,
    isMobileViewport,
    splitLoadRequestRef,
    splitAbortRef,
    setSplitIsNoteLoading,
    setSplitSelectedNote,
    splitSelectedRef,
    setSplitSaveState,
  } = options;

  const flushSecondaryDraft = useCallback(() => {
    flushSecondaryNoteDraft(optionsRef.current);
  }, []);

  const loadSplitNote = useCallback(async (id: string, discardRecovery = false) => {
    const current = optionsRef.current;
    const opening = fetchSplitNoteSession(current, id, discardRecovery);
    current.splitNoteOpeningRef.current = opening;
    try {
      await opening;
    } finally {
      if (current.splitNoteOpeningRef.current === opening) {
        current.splitNoteOpeningRef.current = null;
      }
    }
  }, []);

  const requestSplitConflictReload = useCallback(
    (noteId: string) => {
      const current = optionsRef.current;
      if (current.splitSelectedRef.current?.id !== noteId) return;
      current.requestConfirm({
        title: "重新载入最新版本？",
        description: "重新载入会使用服务器上的最新内容替换分栏中的内容，本地尚未保存的修改将丢失。",
        confirmLabel: "重新载入",
        onConfirm: () => void loadSplitNote(noteId, true),
      });
    },
    [loadSplitNote],
  );

  useEffect(() => {
    // 主副栏同 ID 不加载第二个编辑器；状态转换拦截后这里只作防线。
    if (!ready || !splitNoteId || splitNoteId === selectedId) {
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
    selectedId,
    setSplitIsNoteLoading,
    setSplitSaveState,
    setSplitSelectedNote,
    splitAbortRef,
    splitLoadRequestRef,
    splitNoteId,
    splitSelectedRef,
  ]);

  const closeSplit = useCallback(() => {
    const current = optionsRef.current;
    flushSecondaryNoteDraft(current);
    current.splitLoadRequestRef.current += 1;
    current.splitAbortRef.current?.abort();
    current.setResultSearch((prev) => (prev?.id === current.splitNoteIdRef.current ? null : prev));
    current.setSplitNoteId(null);
    current.setSplitSelectedNote(null);
    current.splitSelectedRef.current = null;
    current.setSplitSaveState("idle");
    current.setActivePane("primary");
  }, []);
  const closeSplitAndRestoreFocus = useCallback(() => {
    closeSplit();
    window.setTimeout(() => {
      const trigger = document.querySelector<HTMLButtonElement>(".editor-region .split-toggle");
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    }, 0);
  }, [closeSplit]);
  options.closeSplitRef.current = closeSplit;

  const openInSplit = useCallback((noteId: string) => {
    const current = optionsRef.current;
    if (current.isMobileViewport || current.viewLayout !== "cards") return;
    if (current.cardEditingNoteId === null) {
      if (current.selectedId && current.selectedId !== noteId) {
        current.setCardEditingNoteId(current.selectedId);
        if (current.splitNoteId && current.splitNoteId !== noteId) {
          flushSecondaryNoteDraft(current);
        }
        current.setSplitNoteId(noteId);
        current.setActivePane("secondary");
        return;
      }
      current.selectNote(noteId);
      current.setCardEditingNoteId(noteId);
      current.setSplitPickerOpen(true);
      return;
    }
    if (noteId === current.selectedId) {
      current.setActivePane("primary");
      current.setEditorFocusNoteId(noteId);
      return;
    }
    if (noteId === current.splitNoteId) {
      current.setActivePane("secondary");
      return;
    }
    if (window.innerWidth < 1200) current.setSidebarCollapsed(true);
    if (current.splitNoteId && current.splitNoteId !== noteId) {
      flushSecondaryNoteDraft(current);
    }
    current.setSplitNoteId(noteId);
    current.setActivePane("secondary");
  }, []);

  const handleToggleSplit = useCallback(() => {
    const current = optionsRef.current;
    if (current.splitNoteId) closeSplitAndRestoreFocus();
    else current.setSplitPickerOpen(true);
  }, [closeSplitAndRestoreFocus]);

  const handleSelectSplitNote = useCallback((noteId: string) => {
    const current = optionsRef.current;
    current.setSplitPickerOpen(false);
    if (current.viewLayout !== "cards") return;
    if (noteId === current.selectedId) {
      current.focusSplitPane?.();
      current.setEditorFocusNoteId(noteId);
      return;
    }
    if (current.cardEditingNoteId === null) {
      const primaryId = current.selectedId ?? noteId;
      current.setCardEditingNoteId(primaryId);
      if (primaryId === noteId) return;
    }
    if (noteId === current.selectedId) {
      current.setActivePane("primary");
      current.setEditorFocusNoteId(noteId);
      return;
    }
    if (window.innerWidth < 1200) current.setSidebarCollapsed(true);
    if (current.splitNoteId && current.splitNoteId !== noteId) {
      flushSecondaryNoteDraft(current);
    }
    current.setSplitNoteId(noteId);
    current.setActivePane("secondary");
  }, []);

  const onSplitNoteChange = useCallback(
    (noteId: string, patch: { title?: string; contentMarkdown?: string; notebookId?: string }) => {
      applySplitNoteChange(optionsRef.current, noteId, patch);
    },
    [],
  );

  return {
    requestSplitConflictReload,
    flushSecondaryDraft,
    closeSplit,
    closeSplitAndRestoreFocus,
    openInSplit,
    handleToggleSplit,
    handleSelectSplitNote,
    onSplitNoteChange,
  };
}
