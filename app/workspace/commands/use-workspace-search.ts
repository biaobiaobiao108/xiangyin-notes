import { useCallback, type Dispatch, type SetStateAction } from "react";
import type { Note, NoteSummary, SemanticNavigation } from "../../../shared/types";
import { parseTagQuery } from "../../../shared/tags";
import type { useMobileNavigation } from "../use-mobile-navigation";
import type { WorkspaceResultSearch } from "./use-workspace-search-state";
type Setter<T> = Dispatch<SetStateAction<T>>;
export function useWorkspaceSearch({
  setCommandOpen,
  setCommandInitialQuery,
  selectedRef,
  notifyWarning,
  setResultSearch,
  setInNoteSearchQuery,
  changeQuery,
  setSidebarCollapsed,
  setCardEditingNoteId,
  openMobileList,
  deferredQuery,
  searchMode,
  resultSearchTokenRef,
  notesRef,
}: {
  setCommandOpen: Setter<boolean>;
  setCommandInitialQuery: Setter<string>;
  selectedRef: { current: Note | null };
  notifyWarning: (message: string) => void;
  setResultSearch: Setter<WorkspaceResultSearch>;
  setInNoteSearchQuery: Setter<string>;
  changeQuery: (query: string) => void;
  setSidebarCollapsed: Setter<boolean>;
  setCardEditingNoteId: Setter<string | null>;
  openMobileList: ReturnType<typeof useMobileNavigation>["openMobileList"];
  deferredQuery: string;
  searchMode: "keyword" | "semantic";
  resultSearchTokenRef: { current: number };
  notesRef: { current: NoteSummary[] };
}) {
  const closeCommandMenu = useCallback(() => {
    setCommandOpen(false);
    setCommandInitialQuery("");
  }, [setCommandInitialQuery, setCommandOpen]);
  const handleSearchInCurrentNote = useCallback(
    (term: string) => {
      const normalized = term.trim();
      if (!normalized) return;
      if (!selectedRef.current) {
        notifyWarning("当前未打开笔记，无法在单篇笔记内查找");
        return;
      }
      setResultSearch(null);
      setInNoteSearchQuery(normalized);
    },
    [notifyWarning, selectedRef, setInNoteSearchQuery, setResultSearch],
  );
  const handleSearchGlobal = useCallback(
    (term: string) => {
      const normalized = term.trim();
      if (!normalized) return;
      setInNoteSearchQuery("");
      setResultSearch(null);
      changeQuery(normalized);
      setSidebarCollapsed(false);
      setCardEditingNoteId(null);
      openMobileList();
      closeCommandMenu();
    },
    [
      changeQuery,
      closeCommandMenu,
      openMobileList,
      setCardEditingNoteId,
      setInNoteSearchQuery,
      setResultSearch,
      setSidebarCollapsed,
    ],
  );
  const handleClearInNoteSearch = useCallback(() => {
    setInNoteSearchQuery("");
    setResultSearch(null);
  }, [setInNoteSearchQuery, setResultSearch]);
  const locateSearchResult = useCallback(
    (id: string) => {
      const term = deferredQuery.trim();
      setInNoteSearchQuery("");
      const note = notesRef.current.find((item) => item.id === id);
      const token = ++resultSearchTokenRef.current;
      let semanticNavigation: SemanticNavigation | undefined;
      if (term && searchMode === "semantic" && note) {
        if (note.semanticEvidence) {
          semanticNavigation = {
            kind: "evidence",
            evidence: note.semanticEvidence,
            token,
            citations:
              note.semanticSnippet && note.semanticRelatedEvidence?.length
                ? [
                    { snippet: note.semanticSnippet, evidence: note.semanticEvidence },
                    ...note.semanticRelatedEvidence,
                  ]
                : undefined,
          };
        } else if (note.semanticSnippet) {
          semanticNavigation = {
            kind: "legacy",
            snippet: note.semanticSnippet,
            position: note.semanticPosition,
            version: note.version,
            token,
          };
        }
      }
      setResultSearch(
        semanticNavigation
          ? { id, query: "", token, semanticNavigation }
          : term && searchMode !== "semantic" && !parseTagQuery(term)
            ? { id, query: term, token }
            : null,
      );
    },
    [
      deferredQuery,
      searchMode,
      notesRef,
      resultSearchTokenRef,
      setInNoteSearchQuery,
      setResultSearch,
    ],
  );
  return {
    closeCommandMenu,
    handleSearchInCurrentNote,
    handleSearchGlobal,
    handleClearInNoteSearch,
    locateSearchResult,
  };
}
