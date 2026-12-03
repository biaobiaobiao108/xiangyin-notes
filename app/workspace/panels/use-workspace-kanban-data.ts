import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type {
  KanbanCard,
  KanbanPlacement,
  KanbanStatus,
  NoteSummary,
  Notebook,
} from "../../../shared/types";
import { api, ApiError } from "../../api";
import { queryKeys } from "../../core/query-keys";
import type { KanbanColumnData } from "./kanban-column";
import { removeCardFromKanbanPages, type KanbanPages } from "./kanban-cache";

const KANBAN_PAGE_SIZE = 30;

function compareKanbanCards(left: KanbanCard, right: KanbanCard) {
  return (
    left.sortOrder - right.sortOrder ||
    right.updatedAt - left.updatedAt ||
    Number(left.noteId > right.noteId) - Number(left.noteId < right.noteId)
  );
}

function resolveSetStateAction<T>(value: SetStateAction<T>, current: T) {
  return typeof value === "function" ? (value as (previous: T) => T)(current) : value;
}

function useKanbanColumnQuery(status: KanbanStatus, kanbanOpen: boolean, userId: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.kanban(userId ?? "", status),
    queryFn: async ({ pageParam, signal }) => {
      const result = await api.listKanbanCards(
        { status, limit: KANBAN_PAGE_SIZE, cursor: pageParam },
        { signal },
      );
      return { ...result, status };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: kanbanOpen && Boolean(userId),
  });
}

type UseWorkspaceKanbanDataOptions = {
  userId: string | null;
  kanbanOpen: boolean;
  notebooks: Notebook[];
  notifyError: (message: string) => void;
  notifyInfo: (message: string) => void;
  refreshNotebooks: () => Promise<unknown>;
  onTrashCard: (note: NoteSummary) => Promise<boolean>;
  onToggleFavoriteNote: (note: NoteSummary) => Promise<void>;
};

export function useWorkspaceKanbanData({
  userId,
  kanbanOpen,
  notebooks,
  notifyError,
  notifyInfo,
  refreshNotebooks,
  onTrashCard,
  onToggleFavoriteNote,
}: UseWorkspaceKanbanDataOptions) {
  const queryClient = useQueryClient();
  const inboxQuery = useKanbanColumnQuery("inbox", kanbanOpen, userId);
  const doingQuery = useKanbanColumnQuery("doing", kanbanOpen, userId);
  const doneQuery = useKanbanColumnQuery("done", kanbanOpen, userId);
  const [kanbanRefreshToken, setKanbanRefreshTokenState] = useState(0);
  const setKanbanRefreshToken = useCallback<Dispatch<SetStateAction<number>>>(
    (value) => {
      setKanbanRefreshTokenState((current) => resolveSetStateAction(value, current));
      if (userId) void queryClient.invalidateQueries({ queryKey: queryKeys.kanbanPrefix(userId) });
    },
    [queryClient, userId],
  );

  const inboxCards = inboxQuery.data
    ? [...inboxQuery.data.pages.flatMap((page) => page.cards)].sort(compareKanbanCards)
    : [];
  const doingCards = doingQuery.data
    ? [...doingQuery.data.pages.flatMap((page) => page.cards)].sort(compareKanbanCards)
    : [];
  const doneCards = doneQuery.data
    ? [...doneQuery.data.pages.flatMap((page) => page.cards)].sort(compareKanbanCards)
    : [];

  const toColumn = (query: typeof inboxQuery, cards: KanbanCard[]): KanbanColumnData => ({
    cards,
    total: query.data?.pages[0]?.total ?? cards.length,
    hasMore: Boolean(query.hasNextPage),
    nextCursor: query.data?.pages.at(-1)?.nextCursor ?? null,
    isLoadingMore: query.isFetchingNextPage,
    loadMoreError: query.isFetchNextPageError ? "加载失败" : null,
  });

  const kanbanColumns = {
    inbox: toColumn(inboxQuery, inboxCards),
    doing: toColumn(doingQuery, doingCards),
    done: toColumn(doneQuery, doneCards),
  } satisfies Record<KanbanStatus, KanbanColumnData>;
  const kanbanColumnsRef = useRef(kanbanColumns);
  kanbanColumnsRef.current = kanbanColumns;
  const kanbanLoading =
    kanbanOpen && (inboxQuery.isLoading || doingQuery.isLoading || doneQuery.isLoading);

  const loadMoreKanbanColumn = useCallback(
    (status: KanbanStatus) => {
      const query = status === "inbox" ? inboxQuery : status === "doing" ? doingQuery : doneQuery;
      if (!query.hasNextPage || query.isFetchingNextPage) return;
      void query.fetchNextPage().catch(() => {
        notifyError(
          `加载更多${status === "inbox" ? "收集箱" : status === "doing" ? "进行中" : "已完成"}卡片失败`,
        );
      });
    },
    [doneQuery, doingQuery, inboxQuery, notifyError],
  );

  const handleMoveCard = useCallback(
    async (noteId: string, targetStatus: KanbanStatus, placement: KanbanPlacement) => {
      const card = Object.values(kanbanColumnsRef.current)
        .flatMap((column) => column.cards)
        .find((candidate) => candidate.noteId === noteId);
      if (!card) {
        notifyError("卡片状态已变化，请刷新后重试");
        setKanbanRefreshToken((value) => value + 1);
        return;
      }
      try {
        await api.updateKanbanCard(noteId, {
          status: targetStatus,
          expectedUpdatedAt: card.updatedAt,
          ...placement,
        });
        setKanbanRefreshToken((value) => value + 1);
      } catch (error) {
        const conflict = error instanceof ApiError && error.status === 409;
        notifyError(conflict ? "卡片或排序位置已变化，正在刷新看板" : "更新卡片状态失败");
        setKanbanRefreshToken((value) => value + 1);
      }
    },
    [notifyError, setKanbanRefreshToken],
  );

  const handleRemoveCard = useCallback(
    async (noteId: string) => {
      const card = Object.values(kanbanColumnsRef.current)
        .flatMap((column) => column.cards)
        .find((candidate) => candidate.noteId === noteId);
      if (!card) return;
      queryClient.setQueriesData<KanbanPages>(
        { queryKey: queryKeys.kanbanPrefix(userId ?? "") },
        (current) => (current ? removeCardFromKanbanPages(current, noteId) : current),
      );
      try {
        await api.deleteKanbanCard(noteId, card.updatedAt);
        notifyInfo("已从看板移出");
      } catch {
        notifyError("移出卡片失败");
        setKanbanRefreshToken((value) => value + 1);
      }
    },
    [notifyError, notifyInfo, queryClient, setKanbanRefreshToken, userId],
  );

  const handleTrashCard = useCallback(
    async (noteId: string) => {
      const card = Object.values(kanbanColumnsRef.current)
        .flatMap((column) => column.cards)
        .find((candidate) => candidate.noteId === noteId);
      if (!card) return;
      queryClient.setQueriesData<KanbanPages>(
        { queryKey: queryKeys.kanbanPrefix(userId ?? "") },
        (current) => (current ? removeCardFromKanbanPages(current, noteId) : current),
      );
      try {
        if (await onTrashCard(card.note)) notifyInfo("已移入回收站");
        else setKanbanRefreshToken((value) => value + 1);
      } catch {
        notifyError("移入回收站失败，请重试");
        setKanbanRefreshToken((value) => value + 1);
      }
    },
    [notifyError, notifyInfo, onTrashCard, queryClient, setKanbanRefreshToken, userId],
  );

  const handleCreateNoteInColumn = useCallback(
    async (status: KanbanStatus) => {
      const targetNotebookId = (notebooks.find((notebook) => notebook.isSystem) ?? notebooks[0])
        ?.id;
      if (!targetNotebookId) {
        notifyError("未找到可用笔记本");
        return;
      }
      try {
        await api.createNote({
          notebookId: targetNotebookId,
          title: "未命名笔记",
          contentMarkdown: "",
          kanbanStatus: status,
        });
        setKanbanRefreshToken((value) => value + 1);
        void refreshNotebooks();
        notifyInfo("已新建笔记并加入看板");
      } catch {
        notifyError("新建卡片失败");
      }
    },
    [notebooks, notifyError, notifyInfo, refreshNotebooks, setKanbanRefreshToken],
  );

  const handleAddExistingNote = useCallback(
    async (noteId: string, status: KanbanStatus) => {
      try {
        await api.addKanbanCard({ noteId, status });
        setKanbanRefreshToken((value) => value + 1);
        notifyInfo("已添加到看板");
      } catch {
        notifyError("添加到看板失败");
      }
    },
    [notifyError, notifyInfo, setKanbanRefreshToken],
  );

  const handleToggleFavoriteCard = useCallback(
    async (target: NoteSummary) => {
      await onToggleFavoriteNote(target);
      setKanbanRefreshToken((value) => value + 1);
    },
    [onToggleFavoriteNote, setKanbanRefreshToken],
  );

  return {
    kanbanColumns,
    kanbanColumnsRef,
    kanbanLoading,
    kanbanRefreshToken,
    setKanbanRefreshToken,
    loadMoreKanbanColumn,
    handleMoveCard,
    handleRemoveCard,
    handleTrashCard,
    handleCreateNoteInColumn,
    handleAddExistingNote,
    handleToggleFavoriteCard,
  };
}
