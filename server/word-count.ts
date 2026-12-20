import type { WordProgress } from "../shared/overview";
import type { Database } from "bun:sqlite";
import { countMarkdownStats } from "../shared/markdown-stats";

export function countBody(
  body: string,
  tokens?: import("../shared/markdown-lexer").MarkdownTokens,
) {
  return countMarkdownStats(body, tokens).wordCount;
}
export function existingCount(db: Database, id: string) {
  const row = db
    .query<{ words: number | null }, [string]>("SELECT word_count words FROM notes WHERE id=?")
    .get(id)!;
  if (row.words !== null) return row.words;
  const words = countBody(
    db
      .query<{ body: string }, [string]>("SELECT content_markdown body FROM notes WHERE id=?")
      .get(id)!.body,
  );
  db.query("UPDATE notes SET word_count=? WHERE id=?").run(words, id);
  return words;
}
export function recordDelta(db: Database, user: string, delta: number) {
  if (!delta) return;
  const minute = Math.floor(Date.now() / 60000);
  db.query(
    "INSERT INTO word_changes(user_id,minute,delta) VALUES(?,?,?) ON CONFLICT(user_id,minute) DO UPDATE SET delta=delta+excluded.delta",
  ).run(user, minute, delta);
  db.query("DELETE FROM word_changes WHERE user_id=? AND minute=? AND delta=0").run(user, minute);
}

const jobs = new WeakMap<Database, { stopped: boolean; done: Promise<void> }>();

export function wordProgress(db: Database, user: string): WordProgress {
  const totals = db
    .query<{ notes: number; counted: number; words: number }, [string]>(
      "SELECT count(*) notes,count(word_count) counted,coalesce(sum(word_count),0) words FROM notes INDEXED BY idx_notes_user_word_count WHERE user_id=? AND deleted_at IS NULL",
    )
    .get(user)!;
  return { ...totals, failed: totals.counted < totals.notes && !jobs.has(db) };
}

export function fillCounts(db: Database) {
  const current = jobs.get(db);
  if (current) return current.done;

  const job = { stopped: false, done: Promise.resolve() };
  job.done = runBackfill(db, job)
    .catch((error) => {
      console.error("字数补齐失败", error);
    })
    .finally(() => jobs.delete(db));
  jobs.set(db, job);
  return job.done;
}

export async function stopBackfill(db: Database) {
  const job = jobs.get(db);
  if (!job) return;
  job.stopped = true;
  await job.done;
}

async function runBackfill(db: Database, job: { stopped: boolean }) {
  let retries = 0;
  while (!job.stopped) {
    try {
      await fillPending(db, job);
      return;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : null;
      if (typeof code !== "string" || !/^SQLITE_(BUSY|LOCKED)/.test(code) || retries === 3)
        throw error;
      await Bun.sleep(100 * 2 ** retries++);
    }
  }
}

async function fillPending(db: Database, job: { stopped: boolean }) {
  let cursor = "";
  const read = db.query<{ id: string; version: number; body: string }, [string]>(
    "SELECT id,version,content_markdown body FROM notes INDEXED BY idx_pending_words WHERE id>? AND word_count IS NULL ORDER BY id LIMIT 1",
  );
  const write = db.query(
    "UPDATE notes SET word_count=? WHERE id=? AND version=? AND word_count IS NULL",
  );
  for (;;) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (job.stopped) return;
    const start = performance.now();
    do {
      const row = read.get(cursor);
      if (!row) return;
      let words: number;
      try {
        words = countBody(row.body);
      } catch (error) {
        console.error("无法统计笔记字数", row.id, error);
        cursor = row.id;
        continue;
      }
      if (!write.run(words, row.id, row.version).changes) continue;
      cursor = row.id;
    } while (performance.now() - start < 8);
  }
}
