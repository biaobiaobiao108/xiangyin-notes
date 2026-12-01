import type { useWorkspaceCommandActions } from "./use-workspace-command-actions";
import type { useWorkspaceContentActions } from "./use-workspace-content-actions";
import { useWorkspaceRealtimeRefresh } from "./use-workspace-realtime-refresh";
import { useWorkspaceShortcuts } from "./use-workspace-shortcuts";
import { useWorkspaceUiActions } from "./use-workspace-ui-actions";
import { buildShortcutsOptions, buildUiActionsOptions } from "./workspace-action-builders";
import type { UiBindingSources } from "./workspace-action-types";

type ContentActions = ReturnType<typeof useWorkspaceContentActions>;
type CommandActions = ReturnType<typeof useWorkspaceCommandActions>;

/** Connects keyboard, realtime and UI commands to the action groups above. */
export function useWorkspaceUiBindings(
  sources: UiBindingSources,
  content: ContentActions,
  command: CommandActions,
) {
  const toggleSidebar = () =>
    sources.mobile.isMobileViewport
      ? sources.mobile.openMobileHome()
      : sources.preferences.setSidebarCollapsed((value) => !value);

  useWorkspaceShortcuts(buildShortcutsOptions(sources, content, command, toggleSidebar));

  useWorkspaceRealtimeRefresh({
    ready: sources.ready,
    pendingRealtimeRefreshRef: sources.pendingRealtimeRefreshRef,
    realtimeRefreshTimerRef: sources.realtimeRefreshTimerRef,
    deferredQuery: sources.collection.deferredQuery,
    memosOpen: sources.panels.memosOpen,
    setMemoRefreshToken: sources.panels.setMemoRefreshToken,
    setTaskRefreshToken: sources.taskData.setTaskRefreshToken,
    setKanbanRefreshToken: content.kanbanData.setKanbanRefreshToken,
    refreshNotebooks: sources.notebookData.refreshNotebooks,
    reloadNotes: sources.reloadNotes,
    invalidateInactiveNoteLists: sources.invalidateInactiveNoteLists,
    activeNoteIdRef: sources.editorState.activeNoteIdRef,
    splitNoteIdRef: sources.splitState.splitNoteIdRef,
    refreshSelectedNoteFromRemote: sources.noteSync.refreshSelectedNoteFromRemote,
    refreshSplitNoteFromRemote: sources.noteSync.refreshSplitNoteFromRemote,
    patchNoteFromRemote: sources.listChanges.patchNoteFromRemote,
  });

  const uiActions = useWorkspaceUiActions(
    buildUiActionsOptions(sources, content, command, toggleSidebar),
  );

  return { uiActions };
}
