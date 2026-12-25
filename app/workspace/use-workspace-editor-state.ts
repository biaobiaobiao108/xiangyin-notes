import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Note } from "../../shared/types";
import { noteMetadataSnapshot } from "./helpers";
import { useOutlineState } from "./use-outline-state";
import type { WorkspaceResultSearch } from "./commands/use-workspace-search-state";
import type { WorkspaceTaskNavigation } from "./panels/use-workspace-task-data";

type Ref<T> = { current: T };
type Setter<T> = Dispatch<SetStateAction<T>>;
type Options = {
  focusMode: boolean;
  navigationIntentRef: Ref<number>;
  setMemosOpen: Setter<boolean>;
  setInNoteSearchQuery: Setter<string>;
  setResultSearch: Setter<WorkspaceResultSearch>;
  setTaskNavigation: Setter<WorkspaceTaskNavigation | null>;
  clearNoteSelection: () => void;
  flushEditorDraftRef: Ref<() => void>;
  setCardEditingNoteId: Setter<string | null>;
  splitNoteIdRef?: Ref<string | null>;
  focusSplitPane?: () => void;
};

export function useWorkspaceEditorState({
  focusMode,
  navigationIntentRef,
  setMemosOpen,
  setInNoteSearchQuery,
  setResultSearch,
  setTaskNavigation,
  clearNoteSelection,
  flushEditorDraftRef,
  setCardEditingNoteId,
  splitNoteIdRef,
  focusSplitPane,
}: Options) {
  const [selectedId, setSelectedIdState] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const [selectedNote, setSelectedNote] = useState<Note | null>(null);
  const linkedSnapshotRef = useRef<Note | null>(null);
  const selectedRef = useRef<Note | null>(null);
  const activeNoteIdRef = useRef<string | null>(null);
  const noteLoadRequestRef = useRef(0);
  const noteAbortRef = useRef<AbortController | null>(null);
  const noteOpeningRef = useRef<Promise<void> | null>(null);
  const [isNoteLoading, setIsNoteLoading] = useState(false);
  const [noteReloadToken, setNoteReloadToken] = useState(0);

  const [outlineOpen, setOutlineOpen] = useState(false);
  const {
    items: outlineItems,
    activeId: activeOutlineId,
    navigateRef: outlineNavigateRef,
    onItemsChange: handleOutlineItemsChange,
    onActiveChange: handleOutlineActiveChange,
    onNavigationReady: handleOutlineNavigationReady,
    reset: resetOutline,
  } = useOutlineState();
  const [editorFocusNoteId, setEditorFocusNoteId] = useState<string | null>(null);
  const handleEditorFocus = useCallback(() => setEditorFocusNoteId(null), []);
  const toggleOutline = useCallback(() => {
    if (focusMode) return;
    setOutlineOpen((current) => !current);
  }, [focusMode]);
  const closeOutline = useCallback(() => setOutlineOpen(false), []);
  const closeOutlineAndRestoreFocus = useCallback(() => {
    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-expanded="true"][aria-controls="note-outline"]',
    );
    setOutlineOpen(false);
    if (!trigger) return;
    window.setTimeout(() => {
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }, 0);
  }, []);

  const setSelectedNoteMetadata = useCallback((note: Note | null) => {
    setSelectedNote(note ? noteMetadataSnapshot(note) : null);
  }, []);
  // 所有主栏 ID 写入共用同一守卫：副栏笔记只聚焦，不复制为第二份主栏编辑器。
  const setSelectedId = useCallback(
    (value: string | null | ((prev: string | null) => string | null)) => {
      const next = typeof value === "function" ? value(selectedIdRef.current) : value;
      if (next && splitNoteIdRef?.current === next) {
        focusSplitPane?.();
        return;
      }
      setSelectedIdState(next);
    },
    [focusSplitPane, splitNoteIdRef],
  );
  const selectNote = useCallback(
    (id: string | null) => {
      navigationIntentRef.current += 1;
      if (id) setMemosOpen(false);
      setInNoteSearchQuery("");
      setResultSearch(null);
      setTaskNavigation(null);
      clearNoteSelection();
      // 同一篇笔记只能有一个可编辑实例：目标已在副栏时聚焦副栏，不把主栏切成同一 ID。
      if (id && splitNoteIdRef?.current === id) {
        focusSplitPane?.();
        return;
      }
      if (activeNoteIdRef.current === id) return;
      flushEditorDraftRef.current();
      noteLoadRequestRef.current += 1;

      activeNoteIdRef.current = id;
      setSelectedIdState(id);
      setIsNoteLoading(Boolean(id));
      if (!id) {
        selectedRef.current = null;
        setSelectedNote(null);
        setCardEditingNoteId(null);
      }
    },
    [
      clearNoteSelection,
      focusSplitPane,
      flushEditorDraftRef,
      navigationIntentRef,
      setCardEditingNoteId,
      setInNoteSearchQuery,
      setMemosOpen,
      setResultSearch,
      setTaskNavigation,
      splitNoteIdRef,
    ],
  );

  // selectedNote 只保留元数据；正文从 selectedRef 单独传入，纯正文同步不更新 React state。
  const renderedNote =
    selectedNote && selectedRef.current?.id === selectedNote.id
      ? selectedNote
      : (selectedRef.current ?? selectedNote);
  const renderedNoteContent =
    renderedNote && selectedRef.current?.id === renderedNote.id
      ? selectedRef.current.contentMarkdown
      : (renderedNote?.contentMarkdown ?? "");

  return {
    selectedId,
    setSelectedId,
    selectedIdRef,
    selectedNote,
    setSelectedNote,
    setSelectedNoteMetadata,
    selectedRef,
    linkedSnapshotRef,
    activeNoteIdRef,
    noteLoadRequestRef,
    noteAbortRef,
    noteOpeningRef,
    isNoteLoading,
    setIsNoteLoading,
    noteReloadToken,
    setNoteReloadToken,
    outlineOpen,
    setOutlineOpen,
    outlineItems,
    activeOutlineId,
    outlineNavigateRef,
    handleOutlineItemsChange,
    handleOutlineActiveChange,
    handleOutlineNavigationReady,
    resetOutline,
    toggleOutline,
    closeOutline,
    closeOutlineAndRestoreFocus,
    editorFocusNoteId,
    setEditorFocusNoteId,
    handleEditorFocus,
    selectNote,
    renderedNote,
    renderedNoteContent,
  };
}
