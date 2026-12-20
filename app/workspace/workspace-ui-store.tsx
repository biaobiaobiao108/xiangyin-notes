import { createContext, useContext, useState, type ReactNode, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  workspaceDestinationReducer,
  type WorkspaceCollectionDestination,
  type WorkspaceDestination,
  type WorkspaceDestinationAction,
} from "./commands/workspace-destinations";
import type { ViewLayout } from "./use-workspace-preferences";
import type { WorkspaceResultSearch } from "./commands/use-workspace-search-state";

type ReplaceRequest = { noteId: string; token: number; query: string };

export type WorkspaceUIState = {
  sidebarCollapsed: boolean;
  focusMode: boolean;
  typewriterMode: boolean;
  viewLayout: ViewLayout;
  destination: WorkspaceDestination;
  cardEditingNoteId: string | null;
  memoRefreshToken: number;
  commandOpen: boolean;
  commandInitialQuery: string;
  inNoteSearchQuery: string;
  resultSearch: WorkspaceResultSearch;
  replaceRequest: ReplaceRequest | null;
  setSidebarCollapsed: (value: SetStateAction<boolean>) => void;
  toggleSidebar: () => void;
  toggleFocusMode: () => void;
  exitFocusMode: () => void;
  toggleTypewriterMode: () => void;
  setViewLayout: (value: SetStateAction<ViewLayout>) => void;
  dispatchDestination: (action: WorkspaceDestinationAction) => void;
  setTasksOpen: (value: SetStateAction<boolean>) => void;
  setKanbanOpen: (value: SetStateAction<boolean>) => void;
  setWorkbenchOpen: (value: boolean) => void;
  setMemosOpen: (value: SetStateAction<boolean>) => void;
  setCardEditingNoteId: (value: SetStateAction<string | null>) => void;
  setMemoRefreshToken: (value: SetStateAction<number>) => void;
  setCommandOpen: (value: SetStateAction<boolean>) => void;
  setCommandInitialQuery: (value: SetStateAction<string>) => void;
  setInNoteSearchQuery: (value: SetStateAction<string>) => void;
  setResultSearch: (value: SetStateAction<WorkspaceResultSearch>) => void;
  setReplaceRequest: (value: SetStateAction<ReplaceRequest | null>) => void;
  handleReplaceRequestHandled: (token: number) => void;
};

function resolveSetStateAction<T>(value: SetStateAction<T>, current: T): T {
  return typeof value === "function" ? (value as (previous: T) => T)(current) : value;
}

function readStoredFlag(key: string) {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function writeStoredFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // 偏好写失败不影响当前会话，刷新后回退到已保存的值。
  }
}

function readStoredViewLayout(): ViewLayout {
  try {
    const value = localStorage.getItem("xiangying_view_layout");
    return value === "cards" || value === "three-column" ? value : "three-column";
  } catch {
    return "three-column";
  }
}

export function createWorkspaceUIStore() {
  return createStore<WorkspaceUIState>()((set) => {
    const setDestination = (
      destination: WorkspaceCollectionDestination,
      value: SetStateAction<boolean>,
    ) =>
      set((state) => {
        const next = workspaceDestinationReducer(
          {
            destination: state.destination,
            cardEditingNoteId: state.cardEditingNoteId,
            memoRefreshToken: state.memoRefreshToken,
          },
          { type: "set-panel", destination, value },
        );
        return next;
      });

    return {
      sidebarCollapsed: false,
      focusMode: readStoredFlag("xiangying_focus_mode"),
      typewriterMode: readStoredFlag("xiangying_typewriter_mode"),
      viewLayout: readStoredViewLayout(),
      destination: "none",
      cardEditingNoteId: null,
      memoRefreshToken: 0,
      commandOpen: false,
      commandInitialQuery: "",
      inNoteSearchQuery: "",
      resultSearch: null,
      replaceRequest: null,
      setSidebarCollapsed: (value) =>
        set((state) => ({
          sidebarCollapsed: resolveSetStateAction(value, state.sidebarCollapsed),
        })),
      toggleSidebar: () => {
        const toggle = () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
        if (typeof window === "undefined" || typeof document === "undefined") {
          toggle();
          return;
        }
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (reducedMotion || typeof document.startViewTransition !== "function") {
          toggle();
          return;
        }
        document.startViewTransition(() => flushSync(toggle));
      },
      toggleFocusMode: () =>
        set((state) => {
          const next = !state.focusMode;
          writeStoredFlag("xiangying_focus_mode", next);
          return { focusMode: next };
        }),
      exitFocusMode: () => {
        writeStoredFlag("xiangying_focus_mode", false);
        set({ focusMode: false });
      },
      toggleTypewriterMode: () =>
        set((state) => {
          const next = !state.typewriterMode;
          writeStoredFlag("xiangying_typewriter_mode", next);
          return { typewriterMode: next };
        }),
      setViewLayout: (value) =>
        set((state) => ({ viewLayout: resolveSetStateAction(value, state.viewLayout) })),
      dispatchDestination: (action) =>
        set((state) =>
          workspaceDestinationReducer(
            {
              destination: state.destination,
              cardEditingNoteId: state.cardEditingNoteId,
              memoRefreshToken: state.memoRefreshToken,
            },
            action,
          ),
        ),
      setTasksOpen: (value) => setDestination("tasks", value),
      setKanbanOpen: (value) => setDestination("kanban", value),
      setWorkbenchOpen: (value) => setDestination("workbench", value),
      setMemosOpen: (value) => setDestination("memos", value),
      setCardEditingNoteId: (value) =>
        set((state) => {
          const next = workspaceDestinationReducer(
            {
              destination: state.destination,
              cardEditingNoteId: state.cardEditingNoteId,
              memoRefreshToken: state.memoRefreshToken,
            },
            { type: "set-card-editing", value },
          );
          return next;
        }),
      setMemoRefreshToken: (value) =>
        set((state) => ({
          memoRefreshToken: resolveSetStateAction(value, state.memoRefreshToken),
        })),
      setCommandOpen: (value) =>
        set((state) => ({ commandOpen: resolveSetStateAction(value, state.commandOpen) })),
      setCommandInitialQuery: (value) =>
        set((state) => ({
          commandInitialQuery: resolveSetStateAction(value, state.commandInitialQuery),
        })),
      setInNoteSearchQuery: (value) =>
        set((state) => ({
          inNoteSearchQuery: resolveSetStateAction(value, state.inNoteSearchQuery),
        })),
      setResultSearch: (value) =>
        set((state) => ({ resultSearch: resolveSetStateAction(value, state.resultSearch) })),
      setReplaceRequest: (value) =>
        set((state) => ({ replaceRequest: resolveSetStateAction(value, state.replaceRequest) })),
      handleReplaceRequestHandled: (token) =>
        set((state) => ({
          replaceRequest: state.replaceRequest?.token === token ? null : state.replaceRequest,
        })),
    };
  });
}

const WorkspaceUIStoreContext = createContext<StoreApi<WorkspaceUIState> | null>(null);

export function WorkspaceUIStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => {
    const store = createWorkspaceUIStore();
    if (!new URLSearchParams(window.location.search).get("note"))
      store.getState().setWorkbenchOpen(true);
    return store;
  });
  return (
    <WorkspaceUIStoreContext.Provider value={store}>{children}</WorkspaceUIStoreContext.Provider>
  );
}

export function useWorkspaceUIStoreApi() {
  const store = useContext(WorkspaceUIStoreContext);
  if (!store) throw new Error("WorkspaceUIStoreProvider is missing");
  return store;
}

export function useWorkspaceUI<T>(selector: (state: WorkspaceUIState) => T): T {
  return useStore(useWorkspaceUIStoreApi(), selector);
}

export function useWorkspaceUISlice<T>(selector: (state: WorkspaceUIState) => T): T {
  return useStore(useWorkspaceUIStoreApi(), useShallow(selector));
}
