import type { MutableRefObject } from "react";
import type { NavigateFunction } from "react-router";
import type { Note, NoteView } from "../../shared/types";
import type { useContextMenu } from "../context-menu";
import type { NoteSaveQueuePort } from "../services/note-save-engine";
import type { ThemePreference } from "../theme";
import type { RealtimeRefreshPlan } from "./realtime-refresh";
import type { useMobileNavigation } from "./use-mobile-navigation";
import type { useNotices } from "./use-notices";
import type { useWorkspaceCollectionState } from "./use-workspace-collection-state";
import type { useWorkspaceDialogs } from "./use-workspace-dialogs";
import type { useWorkspaceEditorDrafts } from "./use-workspace-editor-drafts";
import type { useWorkspaceEditorState } from "./use-workspace-editor-state";
import type { useWorkspaceExport } from "./use-workspace-export";
import type { useWorkspaceLifecycle } from "./use-workspace-lifecycle";
import type { useWorkspaceListChanges } from "./use-workspace-list-changes";
import type { useWorkspaceNoteCreation } from "./use-workspace-note-creation";
import type { useWorkspaceNoteSync } from "./use-workspace-note-sync";
import type { useWorkspaceNotebookData } from "./use-workspace-notebook-data";
import type { useWorkspaceNotebookEditor } from "./use-workspace-notebook-editor";
import type { useWorkspacePanels } from "./use-workspace-panels";
import type { useWorkspacePreferences } from "./use-workspace-preferences";
import type { useWorkspaceSearchState } from "./use-workspace-search-state";
import type { useWorkspaceSplitState } from "./use-workspace-split-state";
import type { useWorkspaceTaskData } from "./use-workspace-task-data";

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

export type ContentActionSources = Pick<
  UseWorkspaceActionsOptions,
  | "userId"
  | "ready"
  | "dialogs"
  | "panels"
  | "preferences"
  | "searchState"
  | "collection"
  | "taskData"
  | "editorState"
  | "editorDrafts"
  | "splitState"
  | "notebookData"
  | "notices"
  | "saveQueue"
  | "noteCreation"
  | "noteSync"
  | "listChanges"
  | "mobile"
  | "persistRef"
  | "reloadNotes"
  | "invalidateCollections"
  | "flushEditorDraftRef"
  | "searchOriginRef"
>;

export type CommandActionSources = Pick<
  UseWorkspaceActionsOptions,
  | "ready"
  | "navigate"
  | "setThemePreference"
  | "panels"
  | "preferences"
  | "searchState"
  | "collection"
  | "editorState"
  | "editorDrafts"
  | "splitState"
  | "notebookData"
  | "notices"
  | "lifecycle"
  | "saveQueue"
  | "exportState"
  | "noteCreation"
  | "toggleViewLayout"
  | "flushEditorDraftRef"
  | "navigationIntentRef"
  | "searchOriginRef"
  | "kanbanReturnRef"
  | "mobile"
>;

export type UiBindingSources = Pick<
  UseWorkspaceActionsOptions,
  | "ready"
  | "currentUserKey"
  | "openWorkspaceMenu"
  | "dialogs"
  | "panels"
  | "preferences"
  | "searchState"
  | "collection"
  | "taskData"
  | "editorState"
  | "splitState"
  | "notebookData"
  | "notices"
  | "exportState"
  | "noteCreation"
  | "notebookEditor"
  | "noteSync"
  | "listChanges"
  | "toggleViewLayout"
  | "reloadNotes"
  | "invalidateInactiveNoteLists"
  | "navigationIntentRef"
  | "kanbanReturnRef"
  | "cardGridScrollPositionRef"
  | "flushEditorDraftRef"
  | "realtimeRefreshTimerRef"
  | "pendingRealtimeRefreshRef"
  | "mobile"
>;
