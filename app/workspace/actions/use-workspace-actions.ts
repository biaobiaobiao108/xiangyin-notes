import { useWorkspaceCommandActions } from "./use-workspace-command-actions";
import { useWorkspaceContentActions } from "./use-workspace-content-actions";
import { useWorkspaceUiBindings } from "./use-workspace-ui-bindings";
import {
  commandActionKeys,
  contentActionKeys,
  uiBindingActionKeys,
  type UseWorkspaceActionsOptions,
} from "./workspace-action-types";

export type { UseWorkspaceActionsOptions } from "./workspace-action-types";

function pickSources<K extends keyof UseWorkspaceActionsOptions>(
  options: UseWorkspaceActionsOptions,
  keys: readonly K[],
): Pick<UseWorkspaceActionsOptions, K> {
  const sources = {} as Pick<UseWorkspaceActionsOptions, K>;
  for (const key of keys) sources[key] = options[key];
  return sources;
}

/** Composes workspace action groups while keeping read, write and UI wiring separate. */
export function useWorkspaceActions(options: UseWorkspaceActionsOptions) {
  const content = useWorkspaceContentActions(pickSources(options, contentActionKeys));
  const command = useWorkspaceCommandActions(pickSources(options, commandActionKeys), content);
  const { uiActions } = useWorkspaceUiBindings(
    pickSources(options, uiBindingActionKeys),
    content,
    command,
  );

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
