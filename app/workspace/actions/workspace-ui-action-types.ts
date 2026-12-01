import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { Note, NoteSummary, NoteView, Notebook } from "../../../shared/types";
import type { createWorkspaceContextMenuHandler } from "../panels/workspace-context-menu";
import type { ConfirmRequest } from "../dialogs";
import type { NoteSwipeAction } from "../../ui/swipe-actions";
import type { ViewLayout } from "../use-workspace-preferences";
import type { useWorkspaceNoteInteractions } from "../notes/use-workspace-note-interactions";

export type NoteInteractionOptions = Parameters<typeof useWorkspaceNoteInteractions>[0];
export type ContextMenuOptions = Parameters<typeof createWorkspaceContextMenuHandler>[0];
export type ContextMenuInput = Omit<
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

export type WorkspaceUiActionsOptions = {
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

export function cacheCardGridScrollPosition(
  cache: Map<string, number>,
  scope: string,
  top: number,
) {
  cache.delete(scope);
  cache.set(scope, top);
  if (cache.size <= 20) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}
