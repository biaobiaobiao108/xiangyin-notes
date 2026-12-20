import { useState } from "react";
import { ChevronRight, Shuffle } from "lucide-react";
import type { Overview } from "../../shared/overview";
import { api } from "../api";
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
  expanded,
  toggle,
  notes,
  tasks,
  memos,
}: {
  data: Overview;
  expanded: boolean;
  toggle: () => void;
  notes: () => void;
  tasks: () => void;
  memos: () => void;
}) {
  const rate = d.tasks ? Math.round((d.done * 100) / d.tasks) : 0;
  const ready = d.counted === d.notes;
  const counts = d.days.map((x) => x.notes);
  return (
    <div className="desk-metrics">
      <button onClick={notes}>
        笔记
        <span>
          <b>{number(d.notes)}</b> 篇
        </span>
        近 30 天 +{number(counts.reduce((a, b) => a + b, 0))}
        <Bars values={counts} />
      </button>
      <button onClick={tasks}>
        任务
        <span>
          <b>{number(d.tasks)}</b> 个
        </span>
        {d.tasks ? "完成 " + rate + "% · 待办 " + number(d.tasks - d.done) : "暂无任务"}
        <span className="desk-rate">
          <i style={{ width: rate + "%" }} />
        </span>
      </button>
      <button onClick={memos}>
        随记
        <span>
          <b>{number(d.memos)}</b> 条
        </span>
        连续 {d.streak} 天 · 最长 {d.longest} 天
        <Bars values={d.days.map((x) => (x.memos ? 1 : 0))} />
      </button>
      <button aria-expanded={expanded} onClick={toggle}>
        字数
        <span>
          <b>{ready ? number(d.words) : "统计中"}</b>
          {ready ? " 字" : ""}
        </span>
        {ready ? "今日 " + signed(d.days.at(-1)?.delta ?? 0) : d.counted + " / " + d.notes + " 篇"}
        {ready ? (
          <Bars values={d.days.map((x) => x.delta)} />
        ) : (
          <span className="desk-rate">
            <i style={{ width: (d.counted / d.notes) * 100 + "%" }} />
          </span>
        )}
      </button>
    </div>
  );
}

export function WordTrend({ data, close }: { data: Overview; close: () => void }) {
  const [index, select] = useState(29);
  const { days, started } = data;
  const selected = days[index]!;
  const first = days.findIndex((d) => d.delta !== null);
  const sum = days.reduce((n, d) => n + (d.delta ?? 0), 0);
  const description = selected.date + " · 净增 " + signed(selected.delta ?? 0) + " 字";
  return (
    <section className="desk-trend">
      <h2>
        {started >= days[0]!.date ? "自启用起" : "近 30 天"}净增 {signed(sum)} 字
        <button onClick={close}>收起</button>
      </h2>
      <div>
        <Bars values={days.map((x) => x.delta)} />
        <input
          type="range"
          min={0}
          max={29}
          value={index}
          aria-label="查看每日净增"
          aria-valuetext={description}
          onChange={(e) => select(Math.max(first, e.target.valueAsNumber))}
          onPointerMove={(e) => {
            if (e.pointerType === "mouse") {
              const r = e.currentTarget.getBoundingClientRect();
              select(
                Math.max(first, Math.min(29, Math.floor(((e.clientX - r.left) * 30) / r.width))),
              );
            }
          }}
        />
        <i style={{ left: (index / 30) * 100 + "%" }} />
      </div>
      {description}
      {selected.date === started ? "（自启用起）" : ""}
    </section>
  );
}

export function Explore({
  count,
  empty,
  filter,
  open,
  last,
}: {
  count: number;
  empty: boolean;
  filter: () => void;
  open: (id: string) => void;
  last: { current: string };
}) {
  const [state, set] = useState<"idle" | "loading" | "failed" | "empty">("idle");
  async function random() {
    set("loading");
    try {
      const { id } = await api.randomNote(last.current);
      if (!id) {
        set("empty");
        return;
      }
      last.current = id;
      set("idle");
      open(id);
    } catch {
      set("failed");
    }
  }
  return (
    <section className="desk-explore">
      <h2>探索</h2>
      <button disabled={!count} onClick={filter}>
        孤岛笔记 <span>{number(count)} 篇</span>
        <ChevronRight size={16} />
      </button>
      <button disabled={empty || state === "loading"} onClick={random}>
        {state === "failed"
          ? "加载失败，点击重试"
          : state === "empty"
            ? "暂无可浏览笔记"
            : "随机浏览"}
        <Shuffle size={15} />
      </button>
    </section>
  );
}
