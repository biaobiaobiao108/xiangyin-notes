import type { Database } from "bun:sqlite";
import type { Overview } from "../shared/overview";
import { calendarDayFormatter } from "./routes/memo-list";

// Force link lookup first. SQLite otherwise joins every pair of active notes.
export const isolatedCondition = ["source", "target"]
  .map(
    (side) =>
      `NOT EXISTS(SELECT 1 FROM note_links l CROSS JOIN notes other ON other.id=l.${side === "source" ? "target" : "source"}_note_id AND other.user_id=n.user_id AND other.deleted_at IS NULL WHERE l.user_id=n.user_id AND l.${side}_note_id=n.id AND other.id!=n.id)`,
  )
  .join(" AND ");
export function overview(db: Database, user: string, zone: string): Overview {
  const format = calendarDayFormatter(zone);
  const today = format(Date.now());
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
  const totals = db
    .query<{ notes: number; counted: number; words: number }, [string]>(
      "SELECT count(*) notes,count(word_count) counted,coalesce(sum(word_count),0) words FROM notes INDEXED BY idx_notes_user_word_count WHERE user_id=? AND deleted_at IS NULL",
    )
    .get(user)!;
  const isolated = db
    .query<{ n: number }, [string]>(
      `SELECT count(*) n FROM notes n WHERE user_id=? AND deleted_at IS NULL AND ${isolatedCondition}`,
    )
    .get(user)!.n;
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
    const d = byDate.get(date);
    if (d) d.memos++;
    const time = Date.parse(date);
    if (time === last || time > midnight) continue;
    run = time - last === 86400000 ? run + 1 : 1;
    longest = Math.max(longest, run);
    last = time;
  }
  return {
    ...totals,
    ...tasks,
    isolated,
    memos,
    longest,
    streak: midnight - last <= 86400000 ? run : 0,
    days,
    started,
  };
}
