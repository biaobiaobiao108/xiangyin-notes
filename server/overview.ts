import { workbenchRevision } from "./workbench-cache";
import { wordProgress } from "./word-count";
import type { Database } from "bun:sqlite";
import type { Overview } from "../shared/overview";
import { calendarDayFormatter } from "./routes/memo-list";

export function overview(db: Database, user: string, zone: string, now = Date.now()): Overview {
  const format = calendarDayFormatter(zone);
  const today = format(now);
  const midnight = Date.parse(today);
  const start = midnight - 30 * 86400000;
  const started = format(
    Number(
      db
        .query<{ value: string }, []>("SELECT value FROM app_metadata WHERE key='words-start'")
        .get()!.value,
    ) * 1000,
  );
  const days: Overview["days"] = Array.from({ length: 30 }, (_, i) => {
    const date = new Date(start + (i + 1) * 86400000).toISOString().slice(0, 10);
    return { date, notes: 0, memos: 0, delta: date < started ? null : 0 };
  });
  const byDate = new Map(days.map((d) => [d.date, d]));
  const totals = wordProgress(db, user);
  const tasks = db
    .query<{ tasks: number; done: number }, [string]>(
      "SELECT coalesce(sum(task_count),0) tasks,coalesce(sum(done*task_count),0) done FROM note_task_counts WHERE user_id=?",
    )
    .get(user)!;
  for (const row of db
    .query<{ created_at: number }, [string, number]>(
      "SELECT created_at FROM notes WHERE user_id=? AND deleted_at IS NULL AND created_at>=?",
    )
    .iterate(user, start / 1000)) {
    const d = byDate.get(format(row.created_at * 1000));
    if (d) d.notes++;
  }
  for (const row of db
    .query<{ minute: number; delta: number }, [string, number]>(
      "SELECT minute,delta FROM word_changes WHERE user_id=? AND minute>=?",
    )
    .iterate(user, start / 60000)) {
    const d = byDate.get(format(row.minute * 60000));
    if (d) d.delta = (d.delta ?? 0) + row.delta;
  }
  const { counts, memos, longest, streak } = memoDays(db, user, zone, today, format);
  for (const day of days) day.memos = counts.get(day.date) ?? 0;
  return {
    ...totals,
    ...tasks,
    memos,
    longest,
    streak,
    days,
    started,
  };
}

type MemoDays = Pick<Overview, "memos" | "longest" | "streak"> & { counts: Map<string, number> };
const memoCache = new WeakMap<
  Database,
  { user: string; zone: string; today: string; revision: string; result: MemoDays }
>();

function memoDays(
  db: Database,
  user: string,
  zone: string,
  today: string,
  format: (time: number) => string,
): MemoDays {
  const revision = workbenchRevision(db, "memo-days");
  const cached = memoCache.get(db);
  if (
    cached &&
    cached.user === user &&
    cached.zone === zone &&
    cached.today === today &&
    cached.revision === revision
  )
    return cached.result;
  const midnight = Date.parse(today);
  const cutoff = new Date(midnight - 30 * 86400000).toISOString().slice(0, 10);
  const counts = new Map<string, number>();
  let memos = 0,
    longest = 0,
    run = 0,
    last = -Infinity;
  for (const row of db
    .query<{ created_at: number }, [string]>(
      "SELECT created_at FROM memos WHERE user_id=? ORDER BY created_at",
    )
    .iterate(user)) {
    memos++;
    const date = format(row.created_at);
    if (date > cutoff && date <= today) counts.set(date, (counts.get(date) ?? 0) + 1);
    const time = Date.parse(date);
    if (time === last || time > midnight) continue;
    run = time - last === 86400000 ? run + 1 : 1;
    longest = Math.max(longest, run);
    last = time;
  }

  const result = { counts, memos, longest, streak: midnight - last <= 86400000 ? run : 0 };
  memoCache.set(db, { user, zone, today, revision, result });
  return result;
}
