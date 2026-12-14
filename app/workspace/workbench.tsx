import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useLayoutEffect, useState, type RefObject } from "react";
import { Plus, Feather, ChevronRight, NotebookTabs } from "lucide-react";
import { api } from "../api";
import { relativeDate } from "../format";
import { FloatingScrollbar } from "../floating-scrollbar";
import { MiniCalendar } from "../memos/memo-calendar";
import { currentMonthKey, monthBounds, browserTimeZone } from "../memos/memo-date";
import { useMemoWorkspace } from "../memos/memo-workspace";
import type { TaskSummary, NoteView } from "../../shared/types";
import "./workbench.css";

type Props = {
  user: string;
  scroll: RefObject<number>;
  mobile: boolean;
  library: () => void;
  create: () => void;
  creating: boolean;
  quick: (button: HTMLButtonElement) => void;
  note: (id: string) => void;
  view: (view: NoteView) => void;
  memos: () => void;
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
  const list = useQuery({
    queryKey: ["desk", p.user, view],
    queryFn: ({ signal }) => api.listNotes({ view, includeTotal: false }, { signal }),
    refetchOnMount: "always",
  });
  return (
    <section>
      <h2>
        <button onClick={() => p.view(view)}>
          {favorites ? "收藏笔记" : "最近更新"}
          <ChevronRight size={16} />
        </button>
      </h2>
      <Status
        query={list}
        empty={list.data?.notes.length ? undefined : favorites ? "还没有收藏笔记" : "还没有笔记"}
      />
      {list.data?.notes.slice(0, favorites ? 4 : 6).map((n) => (
        <button key={n.id} className="desk-note" onClick={() => p.note(n.id)}>
          <span>
            <strong>{n.title || "未命名笔记"}</strong>
            {!favorites && n.preview && <span>{n.preview}</span>}
            <small>
              {n.notebookName} · {relativeDate(n.updatedAt)}
            </small>
          </span>
          {!favorites && n.thumbnail && <img loading="lazy" src={n.thumbnail.url} alt="" />}
        </button>
      ))}
    </section>
  );
}
function Rail({ p }: { p: Props }) {
  const memo = useMemoWorkspace();
  const [month, setMonth] = useState(() => currentMonthKey());
  const zone = browserTimeZone();
  const facets = useQuery({
    queryKey: ["desk", p.user, "dates", month, zone, memo.memos.length],
    queryFn: ({ signal }) => {
      const bounds = monthBounds(month);
      if (!bounds) throw Error("月份无效");
      return api.getMemoFacets({ from: bounds.from, to: bounds.to, timeZone: zone }, { signal });
    },
    refetchOnMount: "always",
  });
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
          <button onClick={p.memos}>
            随记日历
            <ChevronRight size={16} />
          </button>
        </h2>
        <MiniCalendar
          month={month}
          counts={Object.fromEntries((facets.data?.days ?? []).map((d) => [d.date, d.count]))}
          selectedDate={null}
          loading={facets.isPending}
          onMonthChange={setMonth}
          onSelectDate={(date) => {
            memo.setQueryDraft("");
            memo.setTag(null);
            memo.setMiniMonth(month);
            memo.setSelectedDate(date);
            p.memos();
          }}
        />
        {facets.isError && <Status query={facets} />}
      </section>
      <section>
        <h2>
          <button onClick={p.tasks}>
            待办任务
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
    </aside>
  );
}
export function Workbench(p: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = p.scroll.current;
  }, [p.scroll]);
  return (
    <main className="desk">
      <div
        id="desk-scroll"
        className="floating-scrollbar-target"
        ref={ref}
        onScroll={(e) => (p.scroll.current = e.currentTarget.scrollTop)}
      >
        <div className="desk-page">
          {p.mobile && (
            <button onClick={p.library}>
              <NotebookTabs size={18} />
              笔记本
            </button>
          )}
          <header>
            <Landscape />
            <h1>
              {new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric" })}{" "}
              <small>{new Date().toLocaleDateString("zh-CN", { weekday: "long" })}</small>
            </h1>
            <div>
              <button disabled={p.creating} onClick={p.create}>
                <Plus size={18} />
                新建笔记
              </button>
              <button onClick={(e) => p.quick(e.currentTarget)}>
                <Feather size={16} />
                写随记
              </button>
            </div>
          </header>
          <div className="desk-columns">
            <div>
              <Notes p={p} />
              <Notes p={p} favorites />
            </div>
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
function Landscape() {
  return (
    <svg aria-hidden="true" viewBox="0 0 700 190" preserveAspectRatio="xMaxYMax slice">
      <defs>
        <linearGradient id="mist" x2="0" y2="1">
          <stop stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".04" />
        </linearGradient>
        <path
          id="pine"
          fill="currentColor"
          d="M-1 0v-8l-10 2 7-10-5 2 7-11-4 2 6-17 6 17-4-2 7 11-5-2 7 10-10-2v8Z"
        />
      </defs>
      <circle cx="457" cy="61" r="25" fill="var(--danger)" opacity=".68" />
      {[0, 1, 2].map((i) => (
        <path
          key={i}
          transform={"translate(" + -i * 65 + " " + i * 20 + ")"}
          opacity={0.32 + i * 0.18}
          fill="url(#mist)"
          d="M160 125Q222 94 244 98L301 72 318 77 357 55 399 86 425 80Q452 100 473 87L534 45 548 50 578 20 601 37 615 35 661 70 740 42 850 130Z"
        />
      ))}
      <path
        fill="currentColor"
        opacity=".65"
        d="M700 68Q664 104 632 107L580 138 536 148 700 153Z"
      />
      {Array.from({ length: 24 }, (_, i) => (
        <use
          key={i}
          href="#pine"
          transform={
            "translate(" +
            (590 + i * 5) +
            " " +
            (140 - i * 1.94) +
            ") scale(" +
            (0.3 + (Math.sin(i * 13.9) ** 2 * i) / 23) +
            ")"
          }
        />
      ))}
      <g stroke="currentColor" fill="none">
        <path d="M363 47q6-2 10 4 3-7 10-7m9-9q4 0 6 4 2-5 7-5M488 157h53m-214 6h63m23 9h37m-66-25h27" />
        <path strokeWidth="3" d="M420 143q18 6 42-1" />
        <path d="M441 144v-14l-11 13m14-10 7 10" />
      </g>
    </svg>
  );
}
