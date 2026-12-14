import type { SetStateAction } from "react";

export type WorkspaceCollectionDestination = "workbench" | "tasks" | "kanban" | "memos";
export type WorkspaceDestination = "none" | WorkspaceCollectionDestination;

export type WorkspaceDestinationState = {
  destination: WorkspaceDestination;
  cardEditingNoteId: string | null;
  memoRefreshToken: number;
};

export const initialWorkspaceDestinationState: WorkspaceDestinationState = {
  destination: "none",
  cardEditingNoteId: null,
  memoRefreshToken: 0,
};

export type WorkspaceDestinationAction =
  | { type: "open"; destination: WorkspaceCollectionDestination }
  | { type: "close"; destination: WorkspaceCollectionDestination }
  | {
      type: "set-panel";
      destination: WorkspaceCollectionDestination;
      value: SetStateAction<boolean>;
    }
  | { type: "close-all" }
  | { type: "set-card-editing"; value: SetStateAction<string | null> }
  | { type: "update-memo-refresh"; value: SetStateAction<number> };

function resolveSetStateAction<T>(value: SetStateAction<T>, current: T): T {
  return typeof value === "function" ? (value as (previous: T) => T)(current) : value;
}

export function workspaceDestinationReducer(
  state: WorkspaceDestinationState,
  action: WorkspaceDestinationAction,
): WorkspaceDestinationState {
  switch (action.type) {
    case "open":
      return {
        ...state,
        destination: action.destination,
        cardEditingNoteId: null,
      };
    case "close":
      return state.destination === action.destination ? { ...state, destination: "none" } : state;
    case "set-panel": {
      const open = resolveSetStateAction(action.value, state.destination === action.destination);
      if (open) {
        return {
          ...state,
          destination: action.destination,
          cardEditingNoteId: null,
        };
      }
      return state.destination === action.destination ? { ...state, destination: "none" } : state;
    }
    case "close-all":
      return state.destination === "none" ? state : { ...state, destination: "none" };
    case "set-card-editing": {
      const cardEditingNoteId = resolveSetStateAction(action.value, state.cardEditingNoteId);
      return {
        ...state,
        cardEditingNoteId,
        destination: cardEditingNoteId === null ? state.destination : "none",
      };
    }
    case "update-memo-refresh":
      return {
        ...state,
        memoRefreshToken: resolveSetStateAction(action.value, state.memoRefreshToken),
      };
  }
}
