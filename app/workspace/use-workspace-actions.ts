import { useWorkspaceCommandActions } from "./use-workspace-command-actions";
import { useWorkspaceContentActions } from "./use-workspace-content-actions";
import { useWorkspaceUiBindings } from "./use-workspace-ui-bindings";
import type { UseWorkspaceActionsOptions } from "./workspace-action-types";

export type { UseWorkspaceActionsOptions } from "./workspace-action-types";

/** Composes workspace action groups while keeping read, write and UI wiring separate. */
export function useWorkspaceActions(options: UseWorkspaceActionsOptions) {
  const content = useWorkspaceContentActions(options);
  const command = useWorkspaceCommandActions(options, content);
  const { uiActions } = useWorkspaceUiBindings(options, content, command);

  return {
    trashActions: content.trashActions,
    kanbanData: content.kanbanData,
    collectionActions: content.collectionActions,
    splitActions: content.splitActions,
    navigation: command.navigation,
    commands: command.commands,
    searchActions: command.searchActions,
    wikiActions: content.wikiActions,
    taskActions: content.taskActions,
    uiActions,
  };
}
