import { useCallback, useRef, useState } from "react";

export type WorkspaceResultSearch = { id: string; query: string; token: number } | null;

export function useWorkspaceSearchState() {
  const searchRef = useRef<HTMLInputElement>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandInitialQuery, setCommandInitialQuery] = useState("");
  const [inNoteSearchQuery, setInNoteSearchQuery] = useState("");
  const [resultSearch, setResultSearch] = useState<WorkspaceResultSearch>(null);
  const resultSearchTokenRef = useRef(0);
  const [replaceRequest, setReplaceRequest] = useState<{
    noteId: string;
    token: number;
    query: string;
  } | null>(null);
  const handleReplaceRequestHandled = useCallback((token: number) => {
    setReplaceRequest((current) => (current?.token === token ? null : current));
  }, []);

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
