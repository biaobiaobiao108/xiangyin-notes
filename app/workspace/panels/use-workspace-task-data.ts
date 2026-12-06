import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { TaskSummary } from "../../../shared/types";
import { api } from "../../api";
import { queryKeys } from "../../core/query-keys";
import { errorMessage } from "../helpers";
import { applyTaskToggleToPages, type TaskPages } from "./task-cache";

export type WorkspaceTaskNavigation = {
  noteId: string;
  ordinal: number;
  text: string;
  token: number;
};

type TaskStatus = "open" | "done" | "all";

function resolveSetStateAction<T>(value: SetStateAction<T>, current: T) {
  return typeof value === "function" ? (value as (previous: T) => T)(current) : value;
}

export function useWorkspaceTaskData(tasksOpen: boolean, userId: string | null) {
  const [taskStatus, setTaskStatus] = useState<TaskStatus>("open");
  const [taskNotebookId, setTaskNotebookId] = useState("");
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: queryKeys.tasks(userId ?? "", { status: taskStatus, notebookId: taskNotebookId }),
    queryFn: async ({ pageParam, signal }) => {
      const result = await api.listTasks(
        {
          status: taskStatus,
          notebookId: taskNotebookId || undefined,
          cursor: pageParam,
          limit: 100,
        },
        { signal },
      );
      return { ...result, status: taskStatus };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: tasksOpen && Boolean(userId),
  });

  const pages = query.data?.pages;
  const tasks = useMemo(() => pages?.flatMap((page) => page.tasks) ?? [], [pages]);
  const currentTaskSnapshot = query.data
    ? {
        queryKey: JSON.stringify([taskStatus, taskNotebookId]),
        status: taskStatus,
        tasks,
        total: query.data.pages[0]?.total ?? tasks.length,
        nextCursor: query.data.pages.at(-1)?.nextCursor ?? null,
      }
    : null;
  const tasksLoading = tasksOpen && query.isLoading;
  const tasksError = query.isError ? errorMessage(query.error, "加载任务失败，请重试") : null;
  const tasksMoreLoading = query.isFetchingNextPage;
  const { fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage } = query;
  const [tasksMoreErrorState, setTasksMoreErrorState] = useState<string | null>(null);
  const tasksMoreError = isFetchNextPageError ? "加载更多任务失败，请重试" : tasksMoreErrorState;
  const [taskRefreshToken, setTaskRefreshTokenState] = useState(0);
  const [taskNavigation, setTaskNavigation] = useState<WorkspaceTaskNavigation | null>(null);
  const taskNavigationTokenRef = useRef(0);
  const [busyTasks, setBusyTasks] = useState<ReadonlyMap<string, TaskSummary>>(() => new Map());
  const taskMutationsInFlightRef = useRef(new Map<string, TaskSummary>());

  useEffect(() => {
    setTasksMoreErrorState(null);
  }, [taskNotebookId, taskRefreshToken, taskStatus]);

  const setTaskRefreshToken = useCallback<Dispatch<SetStateAction<number>>>(
    (value) => {
      setTaskRefreshTokenState((current) => resolveSetStateAction(value, current));
      if (userId) void queryClient.invalidateQueries({ queryKey: queryKeys.tasksPrefix(userId) });
    },
    [queryClient, userId],
  );

  const setTaskBusy = useCallback((noteId: string, task: TaskSummary | null) => {
    const pending = taskMutationsInFlightRef.current;
    if (task === null) pending.delete(noteId);
    else pending.set(noteId, task);
    setBusyTasks(new Map(pending));
  }, []);

  const applyTaskToggle = useCallback(
    (task: TaskSummary, version: number) => {
      queryClient.setQueriesData<TaskPages>(
        { queryKey: queryKeys.tasksPrefix(userId ?? "") },
        (current) => (current ? applyTaskToggleToPages(current, task, version) : current),
      );
      setTaskRefreshToken((value) => value + 1);
    },
    [queryClient, setTaskRefreshToken, userId],
  );

  const loadMoreTasks = useCallback(() => {
    if (!tasksOpen || !hasNextPage || isFetchingNextPage) return;
    setTasksMoreErrorState(null);
    void fetchNextPage().catch(() => {
      setTasksMoreErrorState("加载更多任务失败，请重试");
    });
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, tasksOpen]);

  return {
    taskStatus,
    setTaskStatus,
    taskNotebookId,
    setTaskNotebookId,
    currentTaskSnapshot,
    tasks,
    tasksLoading,
    tasksError,
    tasksMoreLoading,
    tasksMoreError,
    loadMoreTasks,
    taskRefreshToken,
    setTaskRefreshToken,
    taskNavigation,
    setTaskNavigation,
    taskNavigationTokenRef,
    busyTasks,
    setTaskBusy,
    applyTaskToggle,
    taskMutationsInFlightRef,
  };
}
