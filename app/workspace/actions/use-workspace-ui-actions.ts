import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import {
  NOTE_BATCH_LIMIT,
  type Note,
  type NoteSummary,
  type NoteView,
  type Notebook,
} from "../../../shared/types";
import { createWorkspaceContextMenuHandler } from "../panels/workspace-context-menu";
import type { ConfirmRequest } from "../dialogs";
import { toNoteSummary } from "../helpers";
import type { NoteSwipeAction } from "../../ui/swipe-actions";
import { useDeferredImages } from "../use-deferred-images";
import type { ViewLayout } from "../use-workspace-preferences";
import { useWorkspaceNoteInteractions } from "../notes/use-workspace-note-interactions";

type NoteInteractionOptions = Parameters<typeof useWorkspaceNoteInteractions>[0];
type ContextMenuOptions = Parameters<typeof createWorkspaceContextMenuHandler>[0];
type ContextMenuInput = Omit<
  ContextMenuOptions,
  | "handleOpenCardNote"
  | "selectNote"
  | "handleToggleCardSelection"
  | "handleEditNotebook"
  | "handleDeleteNotebook"
  | "handleNewInboxNote"
  | "handleCreateNotebook"
  | "handleNewNote"
  | "handleClearQuery"
>;

type WorkspaceUiActionsOptions = {
  currentUserKey: string;
  isMobileViewport: boolean;
  viewLayout: ViewLayout;
  selectedId: string | null;
  splitNoteId: string | null;
  selectedRef: MutableRefObject<Note | null>;
  splitSelectedRef: MutableRefObject<Note | null>;
  outlineNavigateRef: MutableRefObject<((id: string) => void) | null>;
  splitOutlineNavigateRef: MutableRefObject<((id: string) => void) | null>;
  navigationIntentRef: MutableRefObject<number>;
  kanbanReturnRef: MutableRefObject<boolean>;
  cardGridScrollPositionRef: MutableRefObject<Map<string, number>>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  createNoteHere: () => Promise<Note | null | void>;
  createNoteInInbox: () => Promise<Note | null | void>;
  createNotebook: () => void;
  setEditingNotebook: Dispatch<SetStateAction<Notebook | null | undefined>>;
  requestConfirm: (request: Omit<ConfirmRequest, "id">) => void;
  deleteNotebook: (id: string) => Promise<void>;
  setConfirmRequest: Dispatch<SetStateAction<ConfirmRequest | null>>;
  setSplitPickerOpen: Dispatch<SetStateAction<boolean>>;
  setEditorFocusNoteId: Dispatch<SetStateAction<string | null>>;
  setCardEditingNoteId: Dispatch<SetStateAction<string | null>>;
  setKanbanOpen: Dispatch<SetStateAction<boolean>>;
  setTaskRefreshToken: Dispatch<SetStateAction<number>>;
  openMobileHome: () => void;
  backMobilePage: () => void;
  closeOutline: () => void;
  closeSplit: () => void;
  handleMoveNotesToNotebook: (
    ids: string[],
    targetNotebookId: string,
    followNote?: boolean,
  ) => Promise<void>;
  handleNoteSwipeAction: (note: NoteSummary, action: NoteSwipeAction) => void;
  changeQuery: (query: string) => void;
  revealCreatedNote: (note: Note, target: { view: NoteView; notebookId?: string }) => void;
  refreshNotebooks: () => Promise<void>;
  notifyInfo: (message: string) => void;
  notifyWarning: (message: string) => void;
  notifyError: (message: string) => void;
  noteInteractions: NoteInteractionOptions;
  contextMenu: ContextMenuInput;
};

/** Wires interaction-only callbacks without owning collection or editor data. */
export function useWorkspaceUiActions({
  currentUserKey,
  isMobileViewport,
  viewLayout,
  selectedId,
  splitNoteId,
  selectedRef,
  splitSelectedRef,
  outlineNavigateRef,
  splitOutlineNavigateRef,
  navigationIntentRef,
  kanbanReturnRef,
  cardGridScrollPositionRef,
  flushEditorDraftRef,
  createNoteHere,
  createNoteInInbox,
  createNotebook,
  setEditingNotebook,
  requestConfirm,
  deleteNotebook,
  setConfirmRequest,
  setSplitPickerOpen,
  setEditorFocusNoteId,
  setCardEditingNoteId,
  setKanbanOpen,
  setTaskRefreshToken,
  openMobileHome,
  backMobilePage,
  closeOutline,
  closeSplit,
  handleMoveNotesToNotebook,
  handleNoteSwipeAction,
  changeQuery,
  revealCreatedNote,
  refreshNotebooks,
  notifyInfo,
  notifyWarning,
  notifyError,
  noteInteractions,
  contextMenu,
}: WorkspaceUiActionsOptions) {
  const handleNewNote = useCallback(() => {
    void createNoteHere();
  }, [createNoteHere]);
  const handleNewInboxNote = useCallback(() => {
    void createNoteInInbox();
  }, [createNoteInInbox]);
  const handleCreateNotebook = useCallback(() => createNotebook(), [createNotebook]);
  const handleEditNotebook = useCallback(
    (target: Notebook) => setEditingNotebook(target),
    [setEditingNotebook],
  );
  const handleDeleteNotebook = useCallback(
    (target: Notebook) =>
      requestConfirm({
        eyebrow: "删除笔记本",
        title: `删除笔记本“${target.name}”？`,
        description: "笔记本中的笔记会自动移入收件箱，笔记内容不会被删除。",
        confirmLabel: "删除笔记本",
        danger: true,
        onConfirm: () => deleteNotebook(target.id),
      }),
    [deleteNotebook, requestConfirm],
  );
  const { toggleNoteSelection } = noteInteractions;
  const handleToggleNoteSelection = useCallback<NoteInteractionOptions["toggleNoteSelection"]>(
    (...args) => {
      if (toggleNoteSelection(...args)) return true;
      notifyError(`一次最多选择 ${NOTE_BATCH_LIMIT} 篇笔记`);
      return false;
    },
    [toggleNoteSelection, notifyError],
  );
  const { handleSelectListNote, handleOpenCardNote, handleToggleCardSelection } =
    useWorkspaceNoteInteractions({
      ...noteInteractions,
      toggleNoteSelection: handleToggleNoteSelection,
    });
  const handleCardGridScrollPositionChange = useCallback(
    (scope: string, top: number) => {
      const cache = cardGridScrollPositionRef.current;
      cache.delete(scope);
      cache.set(scope, top);
      if (cache.size <= 20) return;
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    },
    [cardGridScrollPositionRef],
  );
  const handleOpenSidebar = useCallback(() => {
    navigationIntentRef.current += 1;
    openMobileHome();
  }, [navigationIntentRef, openMobileHome]);
  const handleOpenList = useCallback(() => {
    navigationIntentRef.current += 1;
    if (kanbanReturnRef.current) {
      flushEditorDraftRef.current();
      closeOutline();
      setKanbanOpen(true);
      kanbanReturnRef.current = false;
      if (isMobileViewport) backMobilePage();
      else setCardEditingNoteId(null);
      return;
    }
    if (isMobileViewport) {
      flushEditorDraftRef.current();
      closeOutline();
      backMobilePage();
      return;
    }
    if (viewLayout === "cards") setCardEditingNoteId(null);
  }, [
    backMobilePage,
    closeOutline,
    flushEditorDraftRef,
    isMobileViewport,
    kanbanReturnRef,
    navigationIntentRef,
    setCardEditingNoteId,
    setKanbanOpen,
    viewLayout,
  ]);
  const {
    deferredImages,
    onDeferImage,
    insertDeferredImages,
    onBackgroundImageError,
    handleUploadImage,
  } = useDeferredImages({ currentUserKey, notifyInfo, notifyWarning });
  const handleScrollToOutlineItem = useCallback(
    (id: string) => outlineNavigateRef.current?.(id),
    [outlineNavigateRef],
  );
  const handleClearQuery = useCallback(() => changeQuery(""), [changeQuery]);
  const handleWorkspaceContextMenu = createWorkspaceContextMenuHandler({
    ...contextMenu,
    selectNote: noteInteractions.selectNote,
    handleOpenCardNote,
    handleToggleCardSelection,
    handleEditNotebook,
    handleDeleteNotebook,
    handleNewInboxNote,
    handleCreateNotebook,
    handleNewNote,
    handleClearQuery,
  });
  const handleSplitMoveToTrash = useCallback(() => {
    if (splitSelectedRef.current) {
      handleNoteSwipeAction(toNoteSummary(splitSelectedRef.current), "trash");
      closeSplit();
    }
  }, [closeSplit, handleNoteSwipeAction, splitSelectedRef]);
  const handleSplitRestore = useCallback(() => {
    if (splitSelectedRef.current) {
      handleNoteSwipeAction(toNoteSummary(splitSelectedRef.current), "restore");
    }
  }, [handleNoteSwipeAction, splitSelectedRef]);
  const handleSplitPermanentDelete = useCallback(() => {
    if (splitSelectedRef.current) {
      handleNoteSwipeAction(toNoteSummary(splitSelectedRef.current), "permanent-delete");
      closeSplit();
    }
  }, [closeSplit, handleNoteSwipeAction, splitSelectedRef]);
  const handleMemoConverted = useCallback(
    (note: Note) => {
      revealCreatedNote(note, { view: "inbox", notebookId: note.notebookId });
      void refreshNotebooks();
      notifyInfo("随记已转为笔记，原随记已移除");
    },
    [notifyInfo, refreshNotebooks, revealCreatedNote],
  );
  const handleRetryTasks = useCallback(
    () => setTaskRefreshToken((value) => value + 1),
    [setTaskRefreshToken],
  );
  const handleScrollToSplitOutlineItem = useCallback(
    (id: string) => splitOutlineNavigateRef.current?.(id),
    [splitOutlineNavigateRef],
  );
  const handleFocusSelectedEditor = useCallback(() => {
    if (selectedId) setEditorFocusNoteId(selectedId);
  }, [selectedId, setEditorFocusNoteId]);
  const handleBackToKanban = useCallback(() => {
    closeSplit();
    setCardEditingNoteId(null);
    setKanbanOpen(true);
    kanbanReturnRef.current = false;
  }, [closeSplit, kanbanReturnRef, setCardEditingNoteId, setKanbanOpen]);
  const isSplitEditor = Boolean(splitNoteId && !isMobileViewport);
  const handleBackToCards = useCallback(() => {
    if (isSplitEditor) closeSplit();
    setCardEditingNoteId(null);
  }, [closeSplit, isSplitEditor, setCardEditingNoteId]);
  const handleMoveCurrentNoteToNotebook = useCallback(
    (targetNotebookId: string) => {
      const id = selectedRef.current?.id;
      if (id) void handleMoveNotesToNotebook([id], targetNotebookId, true);
    },
    [handleMoveNotesToNotebook, selectedRef],
  );
  const handleCloseNotebookDialog = useCallback(
    () => setEditingNotebook(undefined),
    [setEditingNotebook],
  );
  const handleCloseConfirm = useCallback(() => setConfirmRequest(null), [setConfirmRequest]);
  const handleCloseSplitPicker = useCallback(() => setSplitPickerOpen(false), [setSplitPickerOpen]);

  return {
    deferredImages,
    onDeferImage,
    insertDeferredImages,
    onBackgroundImageError,
    handleUploadImage,
    handleWorkspaceContextMenu,
    handleNewNote,
    handleNewInboxNote,
    handleCreateNotebook,
    handleEditNotebook,
    handleDeleteNotebook,
    handleSelectListNote,
    handleOpenCardNote,
    handleToggleCardSelection,
    handleCardGridScrollPositionChange,
    handleOpenSidebar,
    handleOpenList,
    handleScrollToOutlineItem,
    handleClearQuery,
    handleSplitMoveToTrash,
    handleSplitRestore,
    handleSplitPermanentDelete,
    handleMemoConverted,
    handleRetryTasks,
    handleScrollToSplitOutlineItem,
    handleFocusSelectedEditor,
    handleBackToKanban,
    handleBackToCards,
    handleMoveCurrentNoteToNotebook,
    handleCloseNotebookDialog,
    handleRequestDeleteNotebook: handleDeleteNotebook,
    handleCloseConfirm,
    handleCloseSplitPicker,
  };
}
