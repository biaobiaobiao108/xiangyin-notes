import type { Overview } from "../../shared/overview";

export function trendModel(history: Overview["days"]) {
  const days = history.flatMap(({ date, delta }) => (delta === null ? [] : [{ date, delta }]));
  const values = days.map((d) => d.delta);
  const sum = values.reduce((a, b) => a + b, 0);
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const raw = Math.max(1, (high - low) / 3);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((n) => n * magnitude).find((n) => n >= raw) ?? 10 * magnitude;
  const bottom = Math.floor(low / step);
  const top = Math.max(bottom + 2, Math.ceil(high / step));
  const y = (value: number) => (100 * (top - value / step)) / (top - bottom);
  const ticks = Array.from({ length: top - bottom + 1 }, (_, i) => (top - i) * step);
  const period = days.length === 1 ? "今日" : "近 " + days.length + " 天";
  const summary =
    period + (sum < 0 ? "净减 " : "净增 ") + Math.abs(sum).toLocaleString("zh-CN") + " 字";
  return { days, ticks, y, summary };
}
