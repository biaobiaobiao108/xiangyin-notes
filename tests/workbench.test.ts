import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, spyOn, test } from "bun:test";
import { openDatabase, applyMigrations, createExpectedSchemaDatabase } from "../server/db";
import { patchNote } from "../server/note-write";
import { overview } from "../server/overview";
import { fillCounts, stopBackfill, wordProgress } from "../server/word-count";
import { workbenchRevision } from "../server/workbench-cache";
import { REVIEW_QUERY } from "../server/routes/workbench";

async function legacyDb() {
  const db = await createExpectedSchemaDatabase(26);
  db.exec(`INSERT INTO users(id,username,password_hash,password_salt,created_at) VALUES('u','u','h','s',1);
 INSERT INTO notebooks(id,user_id,name,created_at,updated_at) VALUES('b','u','B',1,1),('c','u','C',1,1);`);
  return db;
}

test("backfill resumes after a partial write failure, shutdown and concurrent edits", async () => {
  const db = await legacyDb();
  try {
    db.exec(`INSERT INTO notes(id,user_id,notebook_id,content_markdown,created_at,updated_at)
 VALUES ('a','u','b','甲',1,1),('b','u','b','乙乙',1,1),('c','u','b','丙',1,1),('d','u','b','丁',1,1)`);
    applyMigrations(db);
    db.exec(
      `CREATE TEMP TRIGGER interrupt_count BEFORE UPDATE OF word_count ON notes WHEN new.id='b' BEGIN SELECT RAISE(ABORT,'test interruption'); END`,
    );
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      await fillCounts(db);
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
    expect(wordProgress(db, "u")).toEqual({ notes: 4, counted: 1, words: 1, failed: true });
    db.exec("DROP TRIGGER interrupt_count");
    const first = fillCounts(db);
    expect(fillCounts(db)).toBe(first);
    await stopBackfill(db);
    expect(wordProgress(db, "u").counted).toBe(1);
    const resumed = fillCounts(db);
    expect(wordProgress(db, "u").failed).toBe(false);
    patchNote(db, "u", "b", { version: 1, contentMarkdown: "乙乙乙" });
    patchNote(db, "u", "c", { version: 1, deleted: true });
    patchNote(db, "u", "c", { version: 2, deleted: false });
    await resumed;
    expect(wordProgress(db, "u")).toEqual({ notes: 4, counted: 4, words: 6, failed: false });
    expect(db.query("SELECT version,word_count FROM notes ORDER BY id").values()).toEqual([
      [1, 1],
      [2, 3],
      [3, 1],
      [1, 1],
    ]);
    expect(db.query("SELECT sum(delta) delta FROM word_changes").get()).toEqual({ delta: 1 });
  } finally {
    db.close();
  }
});

test("temporary SQLite contention retries and persistent contention stops", async () => {
  const db = await legacyDb();
  try {
    applyMigrations(db);
    const query = spyOn(db, "query");
    const busy = () => {
      throw Object.assign(new Error("busy"), { code: "SQLITE_BUSY" });
    };
    query.mockImplementationOnce(busy);
    await fillCounts(db);
    expect(query.mock.calls.length).toBe(3);
    query.mockClear();
    query.mockImplementation(busy);
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      await fillCounts(db);
      expect(query.mock.calls.length).toBe(4);
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
      query.mockRestore();
    }
  } finally {
    db.close();
  }
});

test("review uses only index columns for long untitled notes and ignores moves and favorites", async () => {
  const db = await legacyDb();
  try {
    const add = db.query(
      "INSERT INTO notes(id,user_id,notebook_id,title,content_markdown,created_at,updated_at) VALUES(?,'u','b','未命名笔记',?,1,1)",
    );
    const body = "x".repeat(20000);
    db.transaction(() => {
      for (let i = 0; i < 1000; i++) add.run(String(i), body);
      add.run("blank", " \t\n");
    })();
    applyMigrations(db);
    const scan = () => db.query(REVIEW_QUERY).all("u", 2);
    expect(scan()).toHaveLength(1000);
    // Guard the execution plan, independent of CI machine speed.
    const ops = db
      .query<{ opcode: string; p1: number; p2: number }, [string, number]>(
        "EXPLAIN " + REVIEW_QUERY,
      )
      .all("u", 2);
    const index = db
      .query<{ rootpage: number }, []>(
        "SELECT rootpage FROM sqlite_master WHERE name='idx_review_candidates'",
      )
      .get()!;
    const cursor = ops.find((op) => op.opcode === "OpenRead" && op.p2 === index.rootpage)?.p1;
    expect(cursor).toBeDefined();
    expect(ops.filter((op) => op.opcode === "Column").every((op) => op.p1 === cursor)).toBe(true);
    const revision = workbenchRevision(db, "review");
    db.exec("UPDATE notes SET is_favorite=1,notebook_id='c',deleted_at=NULL WHERE id='0'");
    expect(workbenchRevision(db, "review")).toBe(revision);
    db.exec("UPDATE notes SET content_markdown='![](a)' WHERE id='blank'");
    expect(workbenchRevision(db, "review")).not.toBe(revision);
    expect(scan()).toHaveLength(1001);
    const populated = workbenchRevision(db, "review");
    db.exec("UPDATE notes SET content_markdown='updated' WHERE id='blank'");
    expect(workbenchRevision(db, "review")).toBe(populated);
    db.exec("UPDATE notes SET deleted_at=2 WHERE id='blank'");
    expect(scan()).toHaveLength(1000);
  } finally {
    db.close();
  }
});

test("100k memo history is scanned once per calendar, invalidated on insert, date change and delete", async () => {
  const db = await legacyDb();
  try {
    db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<100000)
 INSERT INTO memos(id,user_id,content_markdown,search_text,created_at,updated_at) SELECT n,'u','','',n,1 FROM seq`);
    applyMigrations(db);
    const query = spyOn(db, "query");
    const scans = () => query.mock.calls.filter(([sql]) => sql.includes("FROM memos")).length;
    const get = () => overview(db, "u", "UTC");
    expect(get().memos).toBe(100000);
    expect(get().longest).toBe(1);
    expect(scans()).toBe(1);
    db.exec("UPDATE memos SET content_markdown='new' WHERE id='1'");
    get();
    expect(scans()).toBe(1);
    db.exec(
      "INSERT INTO memos(id,user_id,content_markdown,search_text,created_at,updated_at) VALUES('other','u','','',86400000,1)",
    );
    expect(get().longest).toBe(2);
    db.exec("UPDATE memos SET created_at=1 WHERE id='other'");
    expect(get().longest).toBe(1);
    db.exec("DELETE FROM memos WHERE id='other'");
    expect(get().memos).toBe(100000);
    expect(scans()).toBe(4);
    query.mockRestore();
  } finally {
    db.close();
  }
});

test("midnight and zone switches regroup memos through 23 and 25 hour days", async () => {
  const db = await legacyDb();
  try {
    applyMigrations(db);
    const add = db.query(
      "INSERT INTO memos(id,user_id,content_markdown,search_text,created_at,updated_at) VALUES(?,'u','','',?,1)",
    );
    for (const [first, next] of [
      ["2026-03-08T08:00Z", "2026-03-09T07:00Z"],
      ["2026-11-01T07:00Z", "2026-11-02T08:00Z"],
    ] as const) {
      const start = Date.parse(first),
        end = Date.parse(next);
      for (const at of [start - 1, start, end - 1, end]) add.run(String(at), at);
      const local = (now: number) => overview(db, "u", "America/Los_Angeles", now);
      expect(local(end - 1).days.at(-1)?.memos).toBe(2);
      expect(
        local(end)
          .days.slice(-3)
          .map((d) => d.memos),
      ).toEqual([1, 2, 1]);
      expect(local(end).streak).toBe(3);
      expect(
        overview(db, "u", "UTC", end)
          .days.slice(-2)
          .map((d) => d.memos),
      ).toEqual([2, 2]);
      expect(local(end).days.at(-1)?.memos).toBe(1);
    }
  } finally {
    db.close();
  }
});

test("reopening a partially counted database resumes only missing rows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "workbench-"));
  try {
    const path = join(dir, "notes.db");
    const db = await openDatabase(path);
    try {
      db.exec(`INSERT INTO users(id,username,password_hash,password_salt,created_at) VALUES('u','u','h','s',1);
 INSERT INTO notebooks(id,user_id,name,created_at,updated_at) VALUES('b','u','B',1,1);
 INSERT INTO notes(id,user_id,notebook_id,content_markdown,word_count,created_at,updated_at)
 VALUES ('a','u','b','甲',1,1,1),('b','u','b','乙乙',NULL,1,1)`);
    } finally {
      db.close();
    }
    const reopened = await openDatabase(path);
    try {
      reopened.exec(
        "CREATE TEMP TRIGGER guard BEFORE UPDATE OF word_count ON notes WHEN old.word_count IS NOT NULL BEGIN SELECT RAISE(ABORT,'already counted'); END",
      );
      await fillCounts(reopened);
      expect(wordProgress(reopened, "u")).toEqual({
        notes: 2,
        words: 3,
        counted: 2,
        failed: false,
      });
      expect(reopened.query("SELECT * FROM word_changes").all()).toEqual([]);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
