import type { Overview } from "../../shared/overview";

export function weeklyMemos(days: Overview["days"]) {
  const today = days.at(-1);
  if (!today) return 0;
  // 日期已经按设备时区分组，按日历日期取星期，避免再做一次时区转换。
  const weekday = new Date(today.date).getUTCDay() || 7;
  return days.slice(-weekday).reduce((total, day) => total + day.memos, 0);
}
