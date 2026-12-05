import { useRef } from "react";
import type { SemanticNavigation } from "../../../shared/types";
import { useWorkspaceUISlice } from "../workspace-ui-store";

export type WorkspaceResultSearch = {
  id: string;
  query: string;
  token: number;
  semanticNavigation?: SemanticNavigation;
} | null;

export function useWorkspaceSearchState() {
  const searchRef = useRef<HTMLInputElement>(null);
  const resultSearchTokenRef = useRef(0);
  const {
    commandOpen,
    commandInitialQuery,
    inNoteSearchQuery,
    resultSearch,
    replaceRequest,
    setCommandOpen,
    setCommandInitialQuery,
    setInNoteSearchQuery,
    setResultSearch,
    setReplaceRequest,
    handleReplaceRequestHandled,
  } = useWorkspaceUISlice((state) => ({
    commandOpen: state.commandOpen,
    commandInitialQuery: state.commandInitialQuery,
    inNoteSearchQuery: state.inNoteSearchQuery,
    resultSearch: state.resultSearch,
    replaceRequest: state.replaceRequest,
    setCommandOpen: state.setCommandOpen,
    setCommandInitialQuery: state.setCommandInitialQuery,
    setInNoteSearchQuery: state.setInNoteSearchQuery,
    setResultSearch: state.setResultSearch,
    setReplaceRequest: state.setReplaceRequest,
    handleReplaceRequestHandled: state.handleReplaceRequestHandled,
  }));

  return {
    searchRef,
    commandOpen,
    setCommandOpen,
    commandInitialQuery,
    setCommandInitialQuery,
    inNoteSearchQuery,
    setInNoteSearchQuery,
    resultSearch,
    setResultSearch,
    resultSearchTokenRef,
    replaceRequest,
    setReplaceRequest,
    handleReplaceRequestHandled,
  };
}
