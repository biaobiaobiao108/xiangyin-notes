import type { MutableRefObject } from "react";
import type { NavigateFunction } from "react-router";
import type { Note, NoteView } from "../../../shared/types";
import type { useContextMenu } from "../../context-menu";
import type { NoteSaveQueuePort } from "../../services/note-save-engine";
import type { ThemePreference } from "../../theme";
import type { useWorkspaceCollectionState } from "../notes/use-workspace-collection-state";
import type { useWorkspaceListChanges } from "../notes/use-workspace-list-changes";
import type { useWorkspaceNoteCreation } from "../notes/use-workspace-note-creation";
import type { useWorkspaceNoteSync } from "../notes/use-workspace-note-sync";
import type { useWorkspacePanels } from "../panels/use-workspace-panels";
import type { useWorkspaceTaskData } from "../panels/use-workspace-task-data";
import type { RealtimeRefreshPlan } from "../realtime-refresh";
import type { useWorkspaceSearchState } from "../commands/use-workspace-search-state";
import type { useWorkspaceSplitState } from "../split/use-workspace-split-state";
import type { useMobileNavigation } from "../use-mobile-navigation";
import type { useNotices } from "../use-notices";
import type { useWorkspaceDialogs } from "../use-workspace-dialogs";
import type { useWorkspaceEditorDrafts } from "../drafts/use-workspace-editor-drafts";
import type { useWorkspaceEditorState } from "../use-workspace-editor-state";
import type { useWorkspaceLifecycle } from "../use-workspace-lifecycle";
import type { useWorkspaceNotebookData } from "../use-workspace-notebook-data";
import type { useWorkspaceNotebookEditor } from "../use-workspace-notebook-editor";
import type { useWorkspacePreferences } from "../use-workspace-preferences";
import type { useWorkspaceExport } from "./use-workspace-export";

export type UseWorkspaceActionsOptions = {
  userId: string | null;
  ready: boolean;
  currentUserKey: string;
  navigate: NavigateFunction;
  setThemePreference: (preference: ThemePreference) => void;
  openWorkspaceMenu: ReturnType<typeof useContextMenu>["openMenu"];
  dialogs: ReturnType<typeof useWorkspaceDialogs>;
  panels: ReturnType<typeof useWorkspacePanels>;
  preferences: ReturnType<typeof useWorkspacePreferences>;
  searchState: ReturnType<typeof useWorkspaceSearchState>;
  collection: ReturnType<typeof useWorkspaceCollectionState>;
  taskData: ReturnType<typeof useWorkspaceTaskData>;
  editorState: ReturnType<typeof useWorkspaceEditorState>;
  editorDrafts: ReturnType<typeof useWorkspaceEditorDrafts>;
  splitState: ReturnType<typeof useWorkspaceSplitState>;
  notebookData: ReturnType<typeof useWorkspaceNotebookData>;
  notices: ReturnType<typeof useNotices>;
  lifecycle: ReturnType<typeof useWorkspaceLifecycle>;
  saveQueue: NoteSaveQueuePort;
  exportState: ReturnType<typeof useWorkspaceExport>;
  noteCreation: ReturnType<typeof useWorkspaceNoteCreation> & {
    revealCreatedNote: (note: Note, target: { view: NoteView; notebookId?: string }) => void;
  };
  notebookEditor: ReturnType<typeof useWorkspaceNotebookEditor>;
  noteSync: ReturnType<typeof useWorkspaceNoteSync>;
  listChanges: ReturnType<typeof useWorkspaceListChanges>;
  toggleViewLayout: () => void;
  invalidateCollections: () => void;
  reloadNotes: () => void;
  clearTrashNoteListCaches: () => void;
  invalidateInactiveNoteLists: () => void;
  navigationIntentRef: MutableRefObject<number>;
  searchOriginRef: MutableRefObject<{ view: NoteView; notebookId?: string } | null>;
  flushEditorDraftRef: MutableRefObject<() => void>;
  cardGridScrollPositionRef: MutableRefObject<Map<string, number>>;
  kanbanReturnRef: MutableRefObject<boolean>;
  realtimeRefreshTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  pendingRealtimeRefreshRef: MutableRefObject<RealtimeRefreshPlan>;
  persistRef: MutableRefObject<NoteSaveQueuePort["persist"]>;
  mobile: ReturnType<typeof useMobileNavigation>;
};

export const contentActionKeys = [
  "userId",
  "ready",
  "dialogs",
  "panels",
  "preferences",
  "searchState",
  "collection",
  "taskData",
  "editorState",
  "editorDrafts",
  "splitState",
  "notebookData",
  "notices",
  "saveQueue",
  "noteCreation",
  "noteSync",
  "listChanges",
  "mobile",
  "persistRef",
  "reloadNotes",
  "clearTrashNoteListCaches",
  "invalidateCollections",
  "flushEditorDraftRef",
  "searchOriginRef",
] as const satisfies readonly (keyof UseWorkspaceActionsOptions)[];

export const commandActionKeys = [
  "ready",
  "navigate",
  "setThemePreference",
  "panels",
  "preferences",
  "searchState",
  "collection",
  "editorState",
  "editorDrafts",
  "splitState",
  "notebookData",
  "notices",
  "lifecycle",
  "saveQueue",
  "exportState",
  "noteCreation",
  "toggleViewLayout",
  "flushEditorDraftRef",
  "navigationIntentRef",
  "searchOriginRef",
  "kanbanReturnRef",
  "reloadNotes",
  "mobile",
] as const satisfies readonly (keyof UseWorkspaceActionsOptions)[];

export const uiBindingActionKeys = [
  "ready",
  "currentUserKey",
  "openWorkspaceMenu",
  "dialogs",
  "panels",
  "preferences",
  "searchState",
  "collection",
  "taskData",
  "editorState",
  "splitState",
  "notebookData",
  "notices",
  "exportState",
  "noteCreation",
  "notebookEditor",
  "noteSync",
  "listChanges",
  "toggleViewLayout",
  "reloadNotes",
  "invalidateInactiveNoteLists",
  "navigationIntentRef",
  "kanbanReturnRef",
  "cardGridScrollPositionRef",
  "flushEditorDraftRef",
  "realtimeRefreshTimerRef",
  "pendingRealtimeRefreshRef",
  "mobile",
] as const satisfies readonly (keyof UseWorkspaceActionsOptions)[];

export type ContentActionSources = Pick<
  UseWorkspaceActionsOptions,
  (typeof contentActionKeys)[number]
>;

export type CommandActionSources = Pick<
  UseWorkspaceActionsOptions,
  (typeof commandActionKeys)[number]
>;

export type UiBindingSources = Pick<
  UseWorkspaceActionsOptions,
  (typeof uiBindingActionKeys)[number]
>;
