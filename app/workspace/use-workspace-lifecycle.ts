import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { NoteView } from "../../shared/types";
import { subscribePwa, type PwaState } from "../pwa";
import { registerDragOverGuard } from "./note-drag-drop";
import { useMobileViewport } from "./use-mobile-viewport";
import type { MobileListContext, MobilePage } from "./use-mobile-navigation";
import { useWorkspaceOffline } from "./use-workspace-offline";

type WorkspaceLifecycleOptions = {
  ready: boolean;
  focusMode: boolean;
  autoReadingMode: boolean;
  isMobileViewport: boolean;
  mobilePage: MobilePage;
  isNoteLoading: boolean;
  selectedId: string | null;
  deferredQuery: string;
  loadNotes: () => Promise<void>;
  refreshNotebooks: () => Promise<void>;
  reloadNotes: () => void;
  flushDraftRecoveries: () => void;
  hasUnsavedWork: () => boolean;
  notifyWarning: (message: string) => void;
  notifyInfo: (message: string) => void;
  setOutlineOpen: Dispatch<SetStateAction<boolean>>;
  setAutoReadingMode: Dispatch<SetStateAction<boolean>>;
  resetOutline: () => void;
  selectNote: (id: string | null) => void;
  setTasksOpen: Dispatch<SetStateAction<boolean>>;
  setKanbanOpen: Dispatch<SetStateAction<boolean>>;
  setMemosOpen: Dispatch<SetStateAction<boolean>>;
  setView: Dispatch<SetStateAction<NoteView>>;
  setNotebookId: Dispatch<SetStateAction<string | undefined>>;
  setQuery: (query: string) => void;
  navigationIntentRef: MutableRefObject<number>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
  mobileRestoreRef: MutableRefObject<(context: MobileListContext, page: MobilePage) => void>;
  listRequestRef: MutableRefObject<number>;
  listAbortRef: MutableRefObject<AbortController | null>;
  noteLoadRequestRef: MutableRefObject<number>;
  noteAbortRef: MutableRefObject<AbortController | null>;
  realtimeRefreshTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
};

export function useWorkspaceLifecycle({
  ready,
  focusMode,
  autoReadingMode,
  isMobileViewport,
  mobilePage,
  isNoteLoading,
  selectedId,
  deferredQuery,
  loadNotes,
  refreshNotebooks,
  reloadNotes,
  flushDraftRecoveries,
  hasUnsavedWork,
  notifyWarning,
  notifyInfo,
  setOutlineOpen,
  setAutoReadingMode,
  resetOutline,
  selectNote,
  setTasksOpen,
  setKanbanOpen,
  setMemosOpen,
  setView,
  setNotebookId,
  setQuery,
  navigationIntentRef,
  flushEditorDraftRef,
  searchOriginRef,
  mobileRestoreRef,
  listRequestRef,
  listAbortRef,
  noteLoadRequestRef,
  noteAbortRef,
  realtimeRefreshTimerRef,
}: WorkspaceLifecycleOptions) {
  const [pwaState, setPwaState] = useState<PwaState>({
    standalone: false,
    canInstall: false,
    showIosInstallHint: false,
  });

  useEffect(() => registerDragOverGuard(), []);
  useEffect(() => subscribePwa(setPwaState), []);

  useEffect(() => {
    if (!ready) return;
    void refreshNotebooks();
    reloadNotes();
  }, [ready, refreshNotebooks, reloadNotes]);

  const handleOffline = useCallback(() => {
    flushDraftRecoveries();
    notifyWarning("网络已断开，本地草稿会继续保留");
  }, [flushDraftRecoveries, notifyWarning]);
  const handleOnline = useCallback(() => {
    if (!ready) return;
    notifyInfo(hasUnsavedWork() ? "网络已恢复，正在同步未保存草稿" : "网络已恢复");
    void refreshNotebooks();
    reloadNotes();
  }, [hasUnsavedWork, notifyInfo, ready, refreshNotebooks, reloadNotes]);
  const isOffline = useWorkspaceOffline({
    onOffline: handleOffline,
    onOnline: handleOnline,
  });

  mobileRestoreRef.current = (context, page) => {
    navigationIntentRef.current += 1;
    flushEditorDraftRef.current();
    setOutlineOpen(false);
    setTasksOpen(page === "tasks");
    setKanbanOpen(page === "kanban");
    setMemosOpen(page === "memos");
    setView(context.view);
    setNotebookId(context.notebookId);
    setQuery(context.query);
    searchOriginRef.current = context.searchOrigin;
    if (page === "editor" && context.noteId) selectNote(context.noteId);
  };

  useEffect(() => {
    setOutlineOpen(false);
    resetOutline();
    setAutoReadingMode(false);
  }, [resetOutline, selectedId, setAutoReadingMode, setOutlineOpen]);

  useEffect(() => {
    if (focusMode || autoReadingMode) setOutlineOpen(false);
  }, [autoReadingMode, focusMode, setOutlineOpen]);

  const prevDeferredQueryRef = useRef(deferredQuery);
  useEffect(() => {
    if (!ready) return;
    const queryChanged = prevDeferredQueryRef.current !== deferredQuery;
    prevDeferredQueryRef.current = deferredQuery;
    if (queryChanged && deferredQuery !== "") {
      const timer = setTimeout(() => void loadNotes(), 180);
      return () => {
        clearTimeout(timer);
        listRequestRef.current += 1;
      };
    }
    void loadNotes();
    return () => {
      listRequestRef.current += 1;
    };
  }, [deferredQuery, listRequestRef, loadNotes, ready]);

  useEffect(
    () => () => {
      navigationIntentRef.current += 1;
      listAbortRef.current?.abort();
      noteLoadRequestRef.current += 1;
      noteAbortRef.current?.abort();
      if (realtimeRefreshTimerRef.current !== null) clearTimeout(realtimeRefreshTimerRef.current);
    },
    [listAbortRef, navigationIntentRef, noteAbortRef, noteLoadRequestRef, realtimeRefreshTimerRef],
  );

  useEffect(() => {
    if (!ready || !isMobileViewport || isNoteLoading) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement?.closest(".mobile-bottom-search")) return;
      const selector =
        mobilePage === "home"
          ? "#mobile-notebooks-title"
          : mobilePage === "list"
            ? ".mobile-collection-header h2"
            : mobilePage === "tasks"
              ? ".tasks-back"
              : ".mobile-editor-title";
      document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [isMobileViewport, isNoteLoading, mobilePage, ready]);

  useMobileViewport(isMobileViewport && ready);

  return { isOffline, pwaState };
}
