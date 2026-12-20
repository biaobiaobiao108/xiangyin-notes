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
export async function fillCounts(db: Database) {
  let cursor = "";
  const read = db.query<{ id: string; version: number; body: string }, [string]>(
    "SELECT id,version,content_markdown body FROM notes INDEXED BY idx_pending_words WHERE id>? AND word_count IS NULL ORDER BY id LIMIT 1",
  );
  const write = db.query(
    "UPDATE notes SET word_count=? WHERE id=? AND version=? AND word_count IS NULL",
  );
  for (;;) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const start = performance.now();
    do {
      const row = read.get(cursor);
      if (!row) return;
      write.run(countBody(row.body), row.id, row.version);
      cursor = row.id;
    } while (performance.now() - start < 8);
  }
}
