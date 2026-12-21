import { weeklyMemos } from "./weekly-memos";
import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { trendModel } from "./word-trend";
import type { Overview } from "../../shared/overview";
import "./desk-stats.css";

const number = (value: number) => value.toLocaleString("zh-CN");
const signed = (value: number) => (value > 0 ? "+" : "") + number(value);
function Bars({ values }: { values: (number | null)[] }) {
  const high = Math.max(0, ...values.map((x) => x ?? 0)),
    low = Math.min(0, ...values.map((x) => x ?? 0));
  const scale = 100 / (high - low || 1);
  return (
    <span className="desk-bars" aria-hidden="true">
      {values.map((v, i) => (
        <i
          key={i}
          style={{
            visibility: v === null ? "hidden" : undefined,
            height: v ? Math.abs(v) * scale + "%" : 1,
            bottom: (Math.min(v ?? 0, 0) - low) * scale + "%",
            background: v && v < 0 ? "var(--muted)" : undefined,
            opacity: v ? 1 : 0.24,
          }}
        />
      ))}
    </span>
  );
}

export function Metrics({
  data: d,
  period,
  failed,
  retrying,
  retry,
  expanded,
  toggle,
  notes,
  tasks,
  memos,
}: {
  data: Overview;
  period: number;
  failed: boolean;
  retrying: boolean;
  retry: () => void;
  expanded: boolean;
  toggle: () => void;
  notes: () => void;
  tasks: () => void;
  memos: () => void;
}) {
  const rate = d.tasks ? Math.round((d.done * 100) / d.tasks) : 0;
  const ready = d.counted === d.notes;
  const changes = d.days.slice(-period).map((day) => day.delta);
  const counts = d.days.map((x) => x.notes);
  return (
    <div className="desk-metrics">
      <button onClick={notes}>
        笔记 · 近 30 天
        <span>
          <b>{number(counts.reduce((a, b) => a + b, 0))}</b> 篇
        </span>
        共 {number(d.notes)} 篇
        <Bars values={counts} />
      </button>
      <button onClick={tasks}>
        任务 · 待办
        <span>
          <b>{number(d.tasks - d.done)}</b> 个
        </span>
        共 {number(d.tasks)} 个{d.tasks ? " · 完成 " + rate + "%" : ""}
        <span className="desk-rate">
          <i style={{ width: rate + "%" }} />
        </span>
      </button>
      <button onClick={memos}>
        随记 · 本周
        <span>
          <b>{number(weeklyMemos(d.days))}</b> 条
        </span>
        共 {number(d.memos)} 条 · 连续 {d.streak} 天
        <Bars values={d.days.map((x) => (x.memos ? 1 : 0))} />
      </button>
      {failed ? (
        <button disabled={retrying} onClick={retry}>
          字数<span>统计失败</span>
          {retrying ? "正在重试" : "点击重试"}
        </button>
      ) : (
        <button aria-expanded={expanded} onClick={toggle}>
          <span className="desk-word-label">
            字数 · {period === 1 ? "今日" : "近 " + period + " 天"}
            <ChevronDown size={14} />
          </span>
          <span>
            <b>
              {ready ? signed(changes.reduce<number>((sum, n) => sum + (n ?? 0), 0)) : "统计中"}
            </b>
            {ready ? " 字" : ""}
          </span>
          {ready ? "共 " + number(d.words) + " 字" : d.counted + " / " + d.notes + " 篇"}
          {ready ? (
            <Bars values={d.days.map((x) => x.delta)} />
          ) : (
            <span className="desk-rate">
              <i style={{ width: (d.counted / d.notes) * 100 + "%" }} />
            </span>
          )}
        </button>
      )}
    </div>
  );
}

export function WordTrend({
  data,
  period,
  setPeriod,
  close,
  expanded,
}: {
  data: Overview;
  period: number;
  setPeriod: (period: number) => void;
  close: () => void;
  expanded: boolean;
}) {
  const { days, ticks, y, summary } = trendModel(data.days);
  const [index, setIndex] = useState<number | null>(null);
  const count = days.length;
  const active = expanded && index !== null ? Math.min(index, count - 1) : count - 1;
  const current = days[active];
  if (!current) return null;
  const date = new Date(current.date + "T00:00:00").toLocaleDateString("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  });
  const x = (i: number) => ((i + 0.5) / count) * 100 + "%";
  const axis = y(0);
  const labels = (slots: number) =>
    Array.from({ length: Math.min(count, slots) }, (_, i) =>
      Math.round((i * (count - 1)) / Math.max(1, Math.min(count, slots) - 1)),
    );
  function select(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    setIndex(
      Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - rect.left) * count) / rect.width))),
    );
  }
  return (
    <div className="trend-fold" data-open={expanded} inert={!expanded} aria-hidden={!expanded}>
      <div>
        <section className="desk-trend" aria-label="字数变化">
          <h2>
            字数变化 <span>{summary}</span>
            <button onClick={close} aria-label="收起字数变化">
              <ChevronUp size={16} />
            </button>
          </h2>
          <div
            className="trend-plot"
            role="slider"
            tabIndex={0}
            aria-label="查看每日净增"
            aria-valuemin={1}
            aria-valuemax={count}
            aria-valuenow={active + 1}
            aria-valuetext={date + " " + signed(current.delta) + " 字"}
            onPointerDown={select}
            onPointerMove={(e) => {
              if (e.pointerType === "mouse" || e.buttons) select(e);
            }}
            onKeyDown={(e) => {
              const next: Record<string, number> = {
                ArrowLeft: active - 1,
                ArrowDown: active - 1,
                ArrowRight: active + 1,
                ArrowUp: active + 1,
                Home: 0,
                End: count - 1,
              };
              if (Object.hasOwn(next, e.key)) {
                e.preventDefault();
                setIndex(Math.min(count - 1, Math.max(0, next[e.key]!)));
              }
            }}
          >
            {ticks.map((t) => (
              <span className="trend-tick" key={t} style={{ top: y(t) + "%" }}>
                {t.toLocaleString("zh-CN", { notation: "compact" })}
              </span>
            ))}
            <svg width="100%" height="100%" aria-hidden="true">
              {ticks.map((t) => (
                <line
                  key={t}
                  x2="100%"
                  y1={y(t) + "%"}
                  y2={y(t) + "%"}
                  stroke={t ? "var(--border)" : "var(--muted)"}
                  strokeDasharray={t ? "3 5" : undefined}
                />
              ))}
              <line
                x1={x(active)}
                x2={x(active)}
                y2="100%"
                stroke="var(--accent-ink)"
                opacity=".45"
              />
              {days.map(
                ({ date, delta }, i) =>
                  delta !== 0 && (
                    <rect
                      key={date}
                      x={x(i)}
                      rx="2"
                      y={Math.min(axis, y(delta)) + "%"}
                      height={Math.abs(y(delta) - axis) + "%"}
                      style={{
                        width: "min(24px, " + 62 / count + "%)",
                        transformOrigin: "center " + (delta < 0 ? "top" : "bottom"),
                      }}
                      fill={delta < 0 ? "var(--muted)" : "var(--accent)"}
                      opacity={active === i ? 1 : 0.55}
                    />
                  ),
              )}
            </svg>
            {[3, 6].map((slots) => (
              <div key={slots} className={"trend-labels labels-" + slots}>
                {labels(slots).map((i) => (
                  <span key={i} style={{ left: x(i) }}>
                    {days[i]!.date.slice(5).replace("-", "/")}
                  </span>
                ))}
              </div>
            ))}
          </div>
          <footer>
            {date}
            <strong>{signed(current.delta)} 字</strong>
          </footer>
          <label>
            上方字数显示{" "}
            <select value={period} onChange={(event) => setPeriod(Number(event.target.value))}>
              <option value={1}>今日净增</option>
              {[7, 30].map((n) => (
                <option key={n} value={n} disabled={data.days.at(-n)?.delta == null}>
                  近 {n} 天净增
                </option>
              ))}
            </select>
          </label>
        </section>
      </div>
    </div>
  );
}
