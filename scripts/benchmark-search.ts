import assert from "node:assert/strict";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { patchNote } from "../server/note-write";
import { listNotes } from "../server/note-query";

const db = await openDatabase(":memory:");
function measureNextPage(query: string) {
  const first = listNotes(db, "bench", { query });
  assert.ok("notes" in first && first.nextCursor);
  const cursor = first.nextCursor;
  const expected = listNotes(db, "bench", { query, cursor });
  assert.ok("notes" in expected);
  const times: number[] = [];
  for (let i = 0; i < 22; i++) {
    const start = performance.now();
    const page = listNotes(db, "bench", { query, cursor, includeTotal: false });
    if (i >= 2) times.push(performance.now() - start);
    assert.ok("notes" in page);
    assert.equal(page.total, undefined);
    assert.deepEqual(page.notes, expected.notes);
    assert.equal(page.nextCursor, expected.nextCursor);
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ query, page: 2, p95Ms: +times[18]!.toFixed(2) }));
}

function measure(
  size: number,
  query: string,
  expected: number,
  view = "all",
  tags?: string[],
  tagMode?: "all" | "any",
) {
  const samples: number[] = [];
  for (let run = 0; run < 22; run++) {
    const start = performance.now();
    const page = listNotes(db, "bench", {
      query,
      view,
      tags,
      tagMode,
      includeMatch: true,
      includeTotal: true,
    });
    if (run >= 2) samples.push(performance.now() - start);
    assert.ok("notes" in page, query);
    assert.equal(page.total, expected, query);
    assert.equal(page.notes.length > 0, expected > 0, query);
  }
  samples.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      size,
      view,
      query,
      tags,
      tagMode,
      p50Ms: +samples[9].toFixed(2),
      p95Ms: +samples[Math.ceil(samples.length * 0.95) - 1].toFixed(2),
    }),
  );
}
try {
  db.exec(
    "INSERT INTO users (id,username,password_hash,password_salt,created_at) VALUES ('bench','bench','unused','unused',1); INSERT INTO notebooks (id,user_id,name,created_at,updated_at) VALUES ('bench','bench','评测',1,1)",
  );
  const seed = db.transaction((from: number, to: number) => {
    for (let i = from; i < to; i++)
      createNote(
        db,
        "bench",
        "bench",
        "记录 " + i + (i % 101 === 0 ? " 青松档案" : ""),
        "第 " +
          i +
          " 次会议讨论项目进展" +
          (i % 97 === 0 ? " 李明负责分布式存储 SQLite FTS5 版本 C++" : ""),
      );
  });
  let count = 0;
  for (const size of [1000, 10000, 50000]) {
    seed(count, size);
    count = size;
    const titleHits = Math.ceil(size / 101);
    const contentHits = Math.ceil(size / 97);
    for (const [query, expected] of Object.entries({
      青松档案: titleHits,
      分布式存储: contentHits,
      李明: contentHits,
      松: titleHits,
      "SQLite FTS5": contentHits,
      "版本 C++": contentHits,
      项目: size,
      零命中测试: 0,
      钴钼: 0,
    })) {
      measure(size, query, expected);
    }
  }
  measure(count, "", count);
  measure(count, "", 0, "favorites");
  for (const query of ["", "项目", "李明"]) measureNextPage(query);
  db.exec(`
    INSERT INTO note_tags SELECT id,user_id,'every','every',0 FROM notes;
    INSERT INTO note_tags SELECT id,user_id,'rare','rare',1 FROM notes WHERE rowid % 1000 = 0;
    INSERT INTO note_tags SELECT id,user_id,'even','even',2 FROM notes WHERE rowid % 2 = 0;
    INSERT INTO note_tags SELECT id,user_id,'most','most',3 FROM notes WHERE rowid % 10 != 0;
  `);
  measure(count, "", 50, "all", ["every", "rare"]);
  measure(count, "", 20000, "all", ["most", "even"]);
  measure(count, "", 50000, "all", ["most", "even"], "any");
  const target = createNote(db, "bench", "bench", "旧题", "");
  db.transaction(() => {
    for (let i = 0; i < 1000; i++)
      createNote(db, "bench", "bench", "参考 " + i, "[[" + target + "|旧题]]");
  })();
  measure(count + 1001, "旧题", 1001);
  const result = patchNote(db, "bench", target, { version: 1, title: "新题" });
  assert.ok("kind" in result && result.kind === "updated");
  measure(count + 1001, "新题", 1001);
} finally {
  db.close();
}
