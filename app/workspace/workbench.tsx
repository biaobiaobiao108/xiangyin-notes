import { Metrics, WordTrend } from "./desk-stats";
import { queryKeys } from "../core/query-keys";
import { DeskTransition } from "./desk-transition";
import { useVisits } from "./reading-history";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useLayoutEffect, useState, type RefObject } from "react";
import { Plus, RefreshCw, Star, ChevronRight, NotebookTabs } from "lucide-react";
import { api } from "../api";
import { relativeDate } from "../format";
import { FloatingScrollbar } from "../floating-scrollbar";
import { browserTimeZone, dayBounds, localDateKey } from "../memos/memo-date";
import { Activity, Clock, type Selection } from "./note-activity";
import type { TaskSummary, NoteView } from "../../shared/types";
import "./workbench.css";

type Props = Selection & {
  memos: () => void;
  recent: boolean;
  setRecent: (v: boolean) => void;
  user: string;
  scroll: RefObject<number>;
  mobile: boolean;
  library: () => void;
  create: () => void;
  creating: boolean;
  quick: (button: HTMLButtonElement) => void;
  note: (id: string) => void;
  view: (view: NoteView) => void;

  tasks: () => void;
  select: (task: TaskSummary) => void;
  toggle: (task: TaskSummary) => Promise<void>;
};

function Status({
  query,
  empty,
}: {
  query: { isPending: boolean; isError: boolean; refetch: () => unknown };
  empty?: string;
}) {
  if (query.isError) return <button onClick={() => query.refetch()}>加载失败，点击重试</button>;
  if (query.isPending) return <div className="desk-loading" aria-label="正在加载" />;
  return empty ? <p>{empty}</p> : null;
}
function Notes({ p, favorites = false }: { p: Props; favorites?: boolean }) {
  const view = favorites ? "favorites" : "all";
  const date = favorites ? null : p.date;
  const recent = !favorites && !date && p.recent;
  const visits = useVisits(p.user, recent);
  const ids = recent ? visits.map((v) => v.id) : [];
  const created = date ? dayBounds(date) : null;
  const list = useInfiniteQuery({
    queryKey: [...queryKeys.workbench(p.user), view, date, created, recent, ids],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      recent
        ? api.recentNotes(ids, { signal }).then((result) => ({ ...result, nextCursor: undefined }))
        : api.listNotes(
            {
              view,
              created,
              limit: favorites ? 5 : 8,
              cursor: pageParam,
              includeTotal: false,
            },
            { signal },
          ),
    getNextPageParam: (last) => last.nextCursor,
    refetchOnMount: "always",
  });
  const notes = list.data?.pages.flatMap((page) => page.notes);
  return (
    <section className="desk-list">
      <h2>
        {date ? (
          <>
            {date} 新建
            <button onClick={() => p.setDate(null)}>清除筛选</button>
          </>
        ) : favorites ? (
          <button onClick={() => p.view(view)}>
            收藏笔记
            <ChevronRight size={16} />
          </button>
        ) : (
          <>
            <button className="desk-tab" aria-pressed={!recent} onClick={() => p.setRecent(false)}>
              最近更新
            </button>
            <button className="desk-tab" aria-pressed={recent} onClick={() => p.setRecent(true)}>
              最近打开
            </button>
            <button className="desk-all" onClick={() => p.view("all")}>
              全部笔记
              <ChevronRight size={16} />
            </button>
          </>
        )}
      </h2>
      <DeskTransition identity={date ?? (recent ? "recent" : view)} pending={list.isPending}>
        <Status
          query={list}
          empty={
            notes?.length
              ? undefined
              : date
                ? "当天没有新建笔记"
                : favorites
                  ? "还没有收藏笔记"
                  : recent
                    ? "还没有打开过笔记"
                    : "还没有笔记"
          }
        />
        {notes?.map((n) => (
          <button
            key={n.id}
            className={favorites ? "desk-star" : "desk-note"}
            onClick={() => p.note(n.id)}
          >
            {favorites ? (
              <>
                <Star size={16} />
                <span>{n.title || "未命名笔记"}</span>
              </>
            ) : (
              <>
                <span>
                  <strong>{n.title || "未命名笔记"}</strong>
                  {n.preview && <span>{n.preview}</span>}
                  <small>
                    {n.notebookName} ·{" "}
                    {relativeDate(
                      date
                        ? n.createdAt
                        : recent
                          ? (visits.find((v) => v.id === n.id)?.at ?? n.updatedAt)
                          : n.updatedAt,
                    )}
                  </small>
                </span>
                {n.thumbnail && <img loading="lazy" src={n.thumbnail.url} alt="" />}
              </>
            )}
          </button>
        ))}
        {date && list.hasNextPage && (
          <button disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
            加载更多
          </button>
        )}
      </DeskTransition>
    </section>
  );
}
function Review({ p, today }: { p: Props; today: string }) {
  const [offset, setOffset] = useState(0);
  const zone = browserTimeZone();
  const review = useQuery({
    queryKey: [...queryKeys.workbench(p.user), "review", today, zone, offset],
    queryFn: ({ signal }) => api.reviewNote(zone, offset, { signal }),
    refetchOnMount: "always",
  });
  const n = review.data?.note;
  if (review.data && !n) return null;
  const created = n ? localDateKey(n.createdAt * 1000) : today;
  return (
    <section className="desk-review">
      <h2>
        往日回顾
        {(review.isPending || (review.data?.total ?? 0) > 1) && (
          <button
            disabled={review.isPending}
            aria-label="换一篇"
            onClick={() => setOffset((v) => v + 1)}
          >
            <RefreshCw size={16} />
          </button>
        )}
      </h2>
      <DeskTransition identity={n?.id ?? "empty"} pending={review.isPending}>
        <Status query={review} />
        {n && (
          <button className="review-note" onClick={() => p.note(n.id)}>
            {n.thumbnail && <img alt="" src={n.thumbnail.url} />}
            <strong>{n.title || "未命名笔记"}</strong>
            {n.preview && <span>{n.preview}</span>}
            <small>
              <em>{n.notebookName}</em> · {created} ·{" "}
              {(Date.parse(today) - Date.parse(created)) / 86400000} 天前
            </small>
          </button>
        )}
      </DeskTransition>
    </section>
  );
}
function Rail({ p, today }: { p: Props; today: string }) {
  const tasks = useQuery({
    queryKey: [...queryKeys.workbench(p.user), "tasks"],
    queryFn: ({ signal }) => api.listTasks({ status: "open", limit: 5 }, { signal }),
    refetchOnMount: "always",
  });
  const [busy, setBusy] = useState<TaskSummary | null>(null);
  const client = useQueryClient();
  return (
    <aside>
      <Review key={today} today={today} p={p} />
      <section>
        <h2>
          <button onClick={p.tasks}>
            待办任务 {tasks.data?.total}
            <ChevronRight size={16} />
          </button>
        </h2>
        <Status query={tasks} empty={tasks.data?.tasks.length ? undefined : "没有待办任务"} />
        {tasks.data?.tasks.map((t) => (
          <div className="desk-task" key={t.noteId + ":" + t.ordinal}>
            <input
              type="checkbox"
              checked={busy === t}
              disabled={!!busy}
              aria-label={"完成 " + t.text}
              onChange={async () => {
                setBusy(t);
                try {
                  await p.toggle(t);
                  await client.invalidateQueries({ queryKey: queryKeys.workbench(p.user) });
                } finally {
                  setBusy(null);
                }
              }}
            />
            <button onClick={() => p.select(t)}>
              {t.text}
              <small>{t.noteTitle}</small>
            </button>
          </div>
        ))}
      </section>
      <Notes p={p} favorites />
    </aside>
  );
}
function CreateMenu({ p }: { p: Props }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event.target instanceof Node && !trigger.current?.parentElement?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [open]);
  return (
    <div
      className="desk-create"
      onKeyDown={(e) => {
        if (open && e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button aria-label="新增" aria-expanded={open} ref={trigger} onClick={() => setOpen(!open)}>
        <Plus size={18} />
      </button>
      {open && (
        <div>
          <button
            disabled={p.creating}
            onClick={() => {
              setOpen(false);
              p.create();
            }}
          >
            新建笔记
          </button>
          <button
            onClick={() => {
              setOpen(false);
              if (trigger.current) p.quick(trigger.current);
            }}
          >
            新建随记
          </button>
        </div>
      )}
    </div>
  );
}
export function Workbench(p: Props) {
  const [today, setToday] = useState(() => localDateKey(Date.now()));
  const [wordPeriod, setWordPeriod] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [zone, setZone] = useState(browserTimeZone);
  const sync = useCallback((day: string, timeZone: string) => {
    setToday(day);
    setZone(timeZone);
  }, []);
  const stats = useQuery({
    queryKey: [...queryKeys.workbench(p.user), "overview", today, zone],
    queryFn: ({ signal }) => api.overview(zone, { signal }),
    refetchOnMount: "always",
  });
  const client = useQueryClient();
  const pending = stats.data && stats.data.counted < stats.data.notes;
  const progressKey = [...queryKeys.workbench(p.user), "word-progress", stats.dataUpdatedAt];
  const progress = useQuery({
    queryKey: progressKey,
    queryFn: ({ signal }) => api.wordProgress({ signal }),
    enabled: !!pending,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data && !state.data.failed && state.data.counted < state.data.notes && !state.error
        ? 2000
        : false,
  });
  const retry = useMutation({
    mutationFn: api.retryWordCount,
    onSuccess: (value) => client.setQueryData(progressKey, value),
  });
  const data =
    stats.data && pending && progress.data ? { ...stats.data, ...progress.data } : stats.data;
  const ref = useRef<HTMLDivElement>(null);
  function closeTrend() {
    setExpanded(false);
    ref.current?.querySelector<HTMLButtonElement>(".desk-metrics [aria-expanded]")?.focus();
  }
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = p.scroll.current;
  }, [p.scroll]);
  return (
    <main
      className="desk"
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.nativeEvent.isComposing &&
          e.keyCode !== 229 &&
          (p.date || expanded)
        ) {
          e.stopPropagation();
          if (expanded) closeTrend();
          else p.setDate(null);
        }
      }}
    >
      <div
        id="desk-scroll"
        className="floating-scrollbar-target"
        ref={ref}
        onScroll={(e) => (p.scroll.current = e.currentTarget.scrollTop)}
      >
        <div className="desk-page">
          <header>
            <Clock sync={sync} />
            {p.mobile && (
              <>
                <button onClick={p.library}>
                  <NotebookTabs size={18} />
                  笔记本
                </button>
                <CreateMenu p={p} />
              </>
            )}
          </header>
          <Activity {...p} today={today} />
          <div className="desk-summary">
            {data ? (
              <Metrics
                period={wordPeriod}
                data={data}
                failed={!!pending && (data.failed || progress.isError)}
                retrying={retry.isPending}
                retry={() => retry.mutate()}
                expanded={expanded}
                toggle={() => setExpanded(!expanded)}
                notes={() => p.view("all")}
                tasks={p.tasks}
                memos={p.memos}
              />
            ) : (
              <Status query={stats} />
            )}
            {data && (
              <WordTrend
                period={wordPeriod}
                setPeriod={setWordPeriod}
                expanded={expanded}
                key={today}
                data={data}
                close={closeTrend}
              />
            )}
          </div>
          <div className="desk-columns">
            <Notes p={p} />
            <Rail key={zone} p={p} today={today} />
          </div>
        </div>
      </div>
      <FloatingScrollbar
        scrollTargetRef={ref}
        controlsId="desk-scroll"
        ariaLabel="工作台滚动条"
        placement="right"
      />
    </main>
  );
}
