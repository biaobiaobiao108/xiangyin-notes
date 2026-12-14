import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useLayoutEffect, useState, type RefObject } from "react";
import { Plus, Star, ChevronRight, NotebookTabs } from "lucide-react";
import { api } from "../api";
import { relativeDate } from "../format";
import { FloatingScrollbar } from "../floating-scrollbar";
import { dayBounds, localDateKey } from "../memos/memo-date";
import { Activity, Clock, type Selection } from "./note-activity";
import type { TaskSummary, NoteView } from "../../shared/types";
import "./workbench.css";

type Props = Selection & {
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
  const list = useInfiniteQuery({
    queryKey: ["desk", p.user, view, date],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      api.listNotes(
        {
          view,
          created: date ? dayBounds(date) : null,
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
    <section className="desk-list" key={date ?? view}>
      <h2>
        {date ? (
          <>
            {date} 新建<button onClick={() => p.setDate(null)}>清除筛选</button>
          </>
        ) : (
          <button onClick={() => p.view(view)}>
            {favorites ? "收藏笔记" : "最近更新"}
            <ChevronRight size={16} />
          </button>
        )}
      </h2>
      <Status
        query={list}
        empty={
          notes?.length
            ? undefined
            : date
              ? "当天没有新建笔记"
              : favorites
                ? "还没有收藏笔记"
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
                  {n.notebookName} · {relativeDate(date ? n.createdAt : n.updatedAt)}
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
    </section>
  );
}
function Rail({ p }: { p: Props }) {
  const tasks = useQuery({
    queryKey: ["desk", p.user, "tasks"],
    queryFn: ({ signal }) => api.listTasks({ status: "open", limit: 5 }, { signal }),
    refetchOnMount: "always",
  });
  const [busy, setBusy] = useState<TaskSummary | null>(null);
  const client = useQueryClient();
  return (
    <aside>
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
                  await client.invalidateQueries({ queryKey: ["desk", p.user] });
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
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = p.scroll.current;
  }, [p.scroll]);
  return (
    <main
      className="desk"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && p.date) {
          e.stopPropagation();
          p.setDate(null);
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
            <Clock sync={setToday} />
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
          <div className="desk-columns">
            <Notes p={p} />
            <Rail p={p} />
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
