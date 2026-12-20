import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { overview } from "../server/overview";
import { recordDelta } from "../server/word-count";
test("overview groups minutes and memo streaks by local calendar day", async () => {
  const db = await openDatabase(":memory:");
  try {
    db.exec(
      "INSERT INTO users(id,username,password_hash,password_salt,created_at) VALUES('u','u','h','s',1)",
    );
    const today = Date.parse(new Date().toISOString().slice(0, 10));
    const day = 86400000;
    db.query("UPDATE app_metadata SET value=? WHERE key='words-start'").run(
      (today - 35 * day) / 1000,
    );
    for (const [i, offset] of [1, 1, 2, 5, 6, 7].entries())
      db.query(
        "INSERT INTO memos(id,user_id,content_markdown,search_text,created_at,updated_at) VALUES(?,'u','','',?,1)",
      ).run(String(i), today - offset * day);
    db.query("INSERT INTO word_changes VALUES('u',?,-42)").run((today - 3 * day) / 60000 - 1);
    const stats = overview(db, "u", "UTC");
    expect(stats).toMatchObject({ memos: 6, streak: 2, longest: 3 });
    expect(stats.days[28]?.memos).toBe(2);
    expect(stats.days[25]?.delta).toBe(-42);
    const shanghai = overview(db, "u", "Asia/Shanghai");
    expect(shanghai.days.find((d) => d.delta === -42)?.date).toBe(
      new Date(today - 3 * day).toISOString().slice(0, 10),
    );
    expect(() =>
      db.transaction(() => {
        recordDelta(db, "u", 5);
        throw new Error("rollback");
      })(),
    ).toThrow("rollback");
    expect(overview(db, "u", "UTC").days[29]?.delta).toBe(0);
  } finally {
    db.close();
  }
});
