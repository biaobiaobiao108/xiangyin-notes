import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEARCH_INDEX_REBUILD_KEY, openDatabase } from "../server/db";
import { listNotes } from "../server/note-query";
import { buildShortSearchTokens, shortSearchToken } from "../server/note-search";

test("stores each distinct short term once per note", () => {
  const { tokens, truncated } = buildShortSearchTokens("猫猫", "猫");
  expect(truncated).toBe(false);
  expect(tokens.split(" ")).toHaveLength(2);
  expect(new Set(tokens.split(" "))).toEqual(
    new Set([shortSearchToken("猫"), shortSearchToken("猫猫")]),
  );
});

test("short index preserves Unicode pairs, order and field boundaries", () => {
  const { tokens } = buildShortSearchTokens("Kſ", "Ks𠮷😀𠮷");
  expect(tokens.split(" ")).toEqual(
    ["k", "s", "ks", "𠮷", "s𠮷", "😀", "𠮷😀", "😀𠮷"].map(shortSearchToken),
  );
  expect(buildShortSearchTokens("", "😀".repeat(40000)).truncated).toBe(false);
  expect(buildShortSearchTokens("", "😀".repeat(40000) + "a").truncated).toBe(true);
});

test("reopening resumes an interrupted full-text rebuild", async () => {
  const directory = await mkdtemp(join(tmpdir(), "xiangying-search-recovery-"));
  const path = join(directory, "notes.sqlite");
  try {
    const first = await openDatabase(path);
    first
      .query(
        "INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("user", "owner", "hash", "salt", 1);
    first
      .query(
        "INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("notebook", "user", "Notes", 1, 1);
    first
      .query(
        "INSERT INTO notes (id, user_id, notebook_id, title, content_markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run("note", "user", "notebook", "标题", "正文包含猫", 1, 1);

    // Simulate a process dying after VACUUM changed rowids but before the
    // derived full-text index was rebuilt.
    first.query("UPDATE notes SET rowid = 100 WHERE id = 'note'").run();
    first
      .query("INSERT INTO app_metadata (key, value) VALUES (?, '1')")
      .run(SEARCH_INDEX_REBUILD_KEY);
    first.close();

    const reopened = await openDatabase(path);
    try {
      expect(
        reopened
          .query(
            "SELECT n.id FROM notes_fts JOIN notes n ON n.rowid = notes_fts.rowid WHERE notes_fts MATCH ?",
          )
          .all("正文包含猫"),
      ).toEqual([{ id: "note" }]);
      expect(
        reopened.query("SELECT 1 FROM app_metadata WHERE key = ?").get(SEARCH_INDEX_REBUILD_KEY),
      ).toBeNull();
    } finally {
      reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const mode of ["upgrade", "recovery"]) {
  test(`${mode} excludes trash from FTS even after rowid reuse`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "xiangying-fts-"));
    const path = join(directory, "notes.sqlite");
    try {
      const db = await openDatabase(path, mode === "upgrade" ? { currentSchemaVersion: 27 } : {});
      try {
        db.exec(`
        INSERT INTO users(id, username, password_hash, password_salt, created_at) VALUES('u','owner','hash','salt',1);
        INSERT INTO notebooks(id,user_id,name,created_at,updated_at) VALUES('b','u','book',1,1);
        INSERT INTO notes(id,user_id,notebook_id,title,content_markdown,search_text,created_at,updated_at)
          VALUES('keep','u','b','active','keepme','keepme',1,1),('trash','u','b','old','needle','needle',1,1);
        UPDATE notes SET deleted_at=2 WHERE id='trash';
        INSERT INTO notes_fts(notes_fts) VALUES('rebuild');
      `);
        if (mode === "recovery")
          db.query("INSERT INTO app_metadata(key,value) VALUES(?,'1')").run(
            SEARCH_INDEX_REBUILD_KEY,
          );
        else db.exec("INSERT INTO import_requests VALUES('u','note','gone','hash')");
      } finally {
        db.close();
      }
      const reopened = await openDatabase(path);
      try {
        if (mode === "upgrade")
          expect(reopened.query("SELECT id FROM retired_note_ids WHERE id='gone'").get()).toEqual({
            id: "gone",
          });
        expect(listNotes(reopened, "u", { query: "keepme" })).toMatchObject({ total: 1 });
        expect(listNotes(reopened, "u", { query: "needle", view: "trash" })).toMatchObject({
          total: 1,
        });
        expect(
          reopened.query("SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'needle'").all(),
        ).toEqual([]);
        reopened.exec(`
          DELETE FROM notes WHERE id='trash';
          INSERT INTO notes(rowid,id,user_id,notebook_id,title,content_markdown,search_text,created_at,updated_at)
            VALUES(2,'next','u','b','new','banana','banana',1,1);
        `);
        expect(listNotes(reopened, "u", { query: "needle" })).toMatchObject({ total: 0 });
        expect(listNotes(reopened, "u", { query: "banana" })).toMatchObject({ total: 1 });
      } finally {
        reopened.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
