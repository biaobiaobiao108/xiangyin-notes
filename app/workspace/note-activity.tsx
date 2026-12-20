import { queryKeys } from "../core/query-keys";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { browserTimeZone, localDateKey, parseLocalDate } from "../memos/memo-date";
import { FloatingScrollbar } from "../floating-scrollbar";
import { useScrollEdges } from "../ui/use-scroll-edges";

export type Selection = {
  date: string | null;
  year: number | null;
  setDate: (v: string | null) => void;
  setYear: (v: number | null) => void;
};

export function Clock({ sync }: { sync: (day: string, zone: string) => void }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      const next = new Date();
      setNow(next);
      sync(localDateKey(next), browserTimeZone());
      timer = setTimeout(tick, 60000 - (Date.now() % 60000));
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [sync]);
  return (
    <h1>
      <time>
        {now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}
      </time>
      <span>
        {now.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })}
      </span>
    </h1>
  );
}

export function activityRange(today: string, year: number | null) {
  const now = parseLocalDate(today)!;
  const end = year
    ? new Date(year + 1, 0, 1)
    : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const start = year
    ? new Date(year, 0, 1)
    : new Date(end.getFullYear() - 1, end.getMonth(), end.getDate());
  const offset = (start.getDay() + 6) % 7;
  const dates: string[] = [];
  const months: { column: number; label: string }[] = [];
  for (const d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
    if (d.getDate() === 1)
      months.push({
        column: Math.floor((dates.length + offset) / 7) + 1,
        label: d.getMonth() + 1 + "月",
      });
    dates.push(localDateKey(d));
  }
  const columns = Math.ceil((dates.length + offset) / 7);
  return {
    from: start.getTime(),
    to: end.getTime(),
    offset,
    dates,
    columns,
    months: months.filter((m) => m.column < columns),
  };
}
function level(n: number) {
  return n >= 7 ? 4 : n >= 4 ? 3 : n >= 2 ? 2 : n;
}
function dayLabel(day: string, counts: Map<string, number>) {
  return day + " · 新建 " + (counts.get(day) ?? 0) + " 篇";
}
export function Activity({
  user,
  today,
  date,
  year,
  setYear,
  setDate,
}: Selection & { user: string; today: string }) {
  const zone = browserTimeZone();
  const range = useMemo(() => activityRange(today, year), [today, year]);
  const { from, to } = range;
  const [backward, setBackward] = useState(false);
  const latest = Number(today.slice(0, 4));
  const query = useQuery({
    queryKey: [...queryKeys.workbench(user), "activity", from, to, zone],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => ({
      ...(await api.noteActivity(from, to, zone, { signal })),
      year,
      today,
    }),
    refetchOnMount: "always",
  });
  const shownYear = query.data ? query.data.year : year;
  const shownToday = query.data?.today ?? today;
  const { offset, dates, columns, months } = useMemo(
    () =>
      shownYear === year && shownToday === today ? range : activityRange(shownToday, shownYear),
    [shownYear, shownToday, range, year, today],
  );
  const counts = useMemo(
    () => new Map(query.data?.days.map((d) => [d.date, d.count])),
    [query.data?.days],
  );
  const total = Array.from(counts.values()).reduce((a, b) => a + b, 0);
  const [hover, setHover] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const setScrollRef = useCallback((element: HTMLDivElement | null) => {
    scroll.current = element;
    setScrollElement(element);
  }, []);
  const scrollEdges = useScrollEdges(
    scrollElement,
    `${query.data?.year ?? ""}\0${query.data?.today ?? ""}\0${columns}`,
    "horizontal",
  );

  const active = date && dates.includes(date) ? date : dates[dates.length - 1]!;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    function align(target: HTMLDivElement) {
      const cell = target.querySelector<HTMLElement>('[data-heat-cell="true"]');
      target.scrollLeft = cell ? cell.offsetLeft - target.clientWidth / 2 : target.scrollWidth;
    }
    align(el);
    const observer = new ResizeObserver(() => align(el));
    observer.observe(el);
    return () => observer.disconnect();
  }, [query.data?.year, query.data?.today, query.isPending, query.isError]);
  function change(next: number | null) {
    setDate(null);
    setHover(null);
    setBackward((next ?? latest) < (year ?? latest));
    setYear(next);
  }

  const cells = useMemo(
    () =>
      dates.map((day, i) => (
        <button
          key={day}
          data-heat-cell="true"
          style={{
            gridColumn: Math.floor((i + offset) / 7) + 1,
            gridRow: ((i + offset) % 7) + 2,
          }}
          data-level={level(counts.get(day) ?? 0)}
          aria-label={dayLabel(day, counts)}
          aria-pressed={date === day}
          tabIndex={day === active ? 0 : -1}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") setHover(day);
          }}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) setHover(day);
          }}
          onClick={() => {
            setHover(null);
            setDate(day === date ? null : day);
          }}
          onKeyDown={(e) => {
            const delta: Record<string, number> = {
              ArrowLeft: -7,
              ArrowRight: 7,
              ArrowDown: 1,
              ArrowUp: -1,
            };
            const step = delta[e.key];
            if (!step) return;
            e.preventDefault();
            e.currentTarget.parentElement?.querySelectorAll("button")[i + step]?.focus();
          }}
        />
      )),
    [active, counts, date, dates, offset, setDate],
  );
  return (
    <section className="footprint" aria-label="笔记足迹">
      <div className="activity-head">
        <h2>笔记足迹</h2>
        {query.data && (
          <span>
            新建 {total} 篇 · 活跃 {counts.size} 天
          </span>
        )}
        <div>
          {year && <button onClick={() => change(null)}>最近一年</button>}
          <button
            aria-label="上一年"
            disabled={year === 1971}
            onClick={() => change((year ?? latest) - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          {year ? year + " 年" : "最近一年"}
          <button
            aria-label="下一年"
            disabled={!year}
            onClick={() => change(year && year < latest - 1 ? year + 1 : null)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      {query.isError ? (
        <button onClick={() => query.refetch()}>加载失败，点击重试</button>
      ) : query.isPending ? (
        <div className="desk-loading" />
      ) : (
        <>
          <div
            key={query.data?.year ?? "now"}
            className="heat-wrap"
            data-backward={backward}
            inert={query.isPlaceholderData}
          >
            <div className="week-labels">
              {["一", "", "三", "", "五", "", "日"].map((v, i) => (
                <span key={i}>{v}</span>
              ))}
            </div>
            <div
              className={`heat-scroll-shell scroll-edge scroll-edge--horizontal${scrollEdges.before ? " has-scroll-before" : ""}${scrollEdges.after ? " has-scroll-after" : ""}`}
            >
              <div className="heat-scroll" ref={setScrollRef} id="heat-scroll">
                <div
                  className="heat"
                  style={{ gridTemplateColumns: "repeat(" + columns + ",1fr)" }}
                  onPointerLeave={() => setHover(null)}
                  onBlur={() => setHover(null)}
                >
                  {months.map((m) => (
                    <span key={m.column} style={{ gridColumn: m.column, gridRow: 1 }}>
                      {m.label}
                    </span>
                  ))}
                  {cells}
                </div>
              </div>
            </div>
            <FloatingScrollbar
              placement="bottom"
              orientation="horizontal"
              controlsId="heat-scroll"
              ariaLabel="笔记足迹滚动条"
              scrollTargetRef={scroll}
            />
          </div>
          <div className="activity-foot">
            <span>{dayLabel(hover ?? active, counts)}</span>
            <div>
              少
              {[0, 1, 2, 3, 4].map((l) => (
                <i key={l} data-level={l} />
              ))}
              多
            </div>
          </div>
        </>
      )}
    </section>
  );
}
