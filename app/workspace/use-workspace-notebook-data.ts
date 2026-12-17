import { useCallback, useMemo, useRef, useState, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Notebook } from "../../shared/types";
import { api } from "../api";
import { queryKeys } from "../core/query-keys";
import { errorMessage } from "./helpers";

type UseWorkspaceNotebookDataOptions = {
  userId: string | null;
  trashOperationsRef: { current: Set<string> };
  emptyingTrashRef: { current: boolean };
  notifyError: (message: string) => void;
};

const EMPTY_NOTEBOOKS: Notebook[] = [];

function resolveSetStateAction<T>(value: SetStateAction<T>, current: T) {
  return typeof value === "function" ? (value as (previous: T) => T)(current) : value;
}

export function useWorkspaceNotebookData({
  userId,
  trashOperationsRef,
  emptyingTrashRef,
  notifyError,
}: UseWorkspaceNotebookDataOptions) {
  const queryClient = useQueryClient();
  const key = useMemo(() => queryKeys.notebooks(userId ?? ""), [userId]);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.listNotebooks({ signal }).then((result) => result.notebooks),
    enabled: Boolean(userId),
  });
  const notebooks = query.data ?? EMPTY_NOTEBOOKS;
  const reorderBusyRef = useRef(false);
  const [reorderingNotebooks, setReorderingNotebooks] = useState(false);

  const setNotebooks = useCallback(
    (value: SetStateAction<Notebook[]>) => {
      if (!userId) return;
      queryClient.setQueryData<Notebook[]>(key, (current = []) =>
        resolveSetStateAction(value, current),
      );
    },
    [key, queryClient, userId],
  );

  const refreshNotebooks = useCallback(async () => {
    if (!userId || trashOperationsRef.current.size || emptyingTrashRef.current) return;
    await queryClient.invalidateQueries({ queryKey: key });
  }, [emptyingTrashRef, key, queryClient, trashOperationsRef, userId]);

  const invalidateNotebookRequests = useCallback(() => {
    if (!userId) return;
    void queryClient.cancelQueries({ queryKey: key });
  }, [key, queryClient, userId]);

  const handleReorderNotebooks = useCallback(
    async (ids: string[], expectedIds: string[]) => {
      if (reorderBusyRef.current || !userId) return;
      reorderBusyRef.current = true;
      setReorderingNotebooks(true);
      try {
        await api.reorderNotebooks(ids, expectedIds);
        setNotebooks((current) => {
          const rank = new Map(ids.map((id, index) => [id, index]));
          return [...current].sort((a, b) =>
            a.isSystem
              ? -1
              : b.isSystem
                ? 1
                : (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length),
          );
        });
      } catch (error) {
        notifyError(errorMessage(error, "保存笔记本顺序失败，请重试"));
      } finally {
        reorderBusyRef.current = false;
        setReorderingNotebooks(false);
        void refreshNotebooks();
      }
    },
    [notifyError, refreshNotebooks, setNotebooks, userId],
  );

  return {
    notebooks,
    setNotebooks,
    reorderingNotebooks,
    refreshNotebooks,
    handleReorderNotebooks,
    invalidateNotebookRequests,
  };
}
