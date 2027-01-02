import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { handleRequest } from "../server/index";
import { waitForOrphanAssetCleanup } from "../server/routes/assets";
import { ensureEnvironmentUser } from "../server/routes/auth";
import { createNote } from "../server/routes/notes";

async function fixture() {
  const database = await openDatabase(":memory:");
  const environment = {
    XIANGYING_USERNAME: "search-owner",
    XIANGYING_PASSWORD: "search-test-password",
  };
  const user = await ensureEnvironmentUser(database, {
    username: environment.XIANGYING_USERNAME,
    password: environment.XIANGYING_PASSWORD,
  });
  const inbox = database
    .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
    .get(user.id) as { id: string };
  database.query("DELETE FROM notes WHERE user_id = ?").run(user.id);
  const login = await handleRequest(
    new Request("http://search.test/api/auth/login", {
      method: "POST",
      headers: { Origin: "http://search.test" },
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    }),
    { database, environment },
  );
  const cookie = login.headers.get("Set-Cookie")!.split(";", 1)[0]!;
  return {
    database,
    create: (title: string, content: string) =>
      createNote(database, user.id, inbox.id, title, content),
    list: (params: string) =>
      handleRequest(
        new Request(`http://search.test/api/notes?${params}`, {
          headers: { Cookie: cookie, Origin: "http://search.test" },
        }),
        { database, environment },
      ),
    update: (noteId: string, payload: unknown) =>
      handleRequest(
        new Request(`http://search.test/api/notes/${noteId}`, {
          method: "PATCH",
          headers: { Cookie: cookie, Origin: "http://search.test" },
          body: JSON.stringify(payload),
        }),
        { database, environment },
      ),
  };
}

test("favorite totals follow notebook ownership across pages and sorts", async () => {
  const f = await fixture();
  try {
    f.create("first", "#alpha");
    f.create("second", "#alpha");
    const hidden = f.create("wrong owner", "#alpha");
    f.database.exec(`
      INSERT INTO users (id,username,password_hash,password_salt,created_at) VALUES ('other','other','unused','unused',1);
      INSERT INTO notebooks (id,user_id,name,created_at,updated_at) VALUES ('other','other','other',1,1);
      UPDATE notes SET is_favorite=1;
    `);
    f.database.query("UPDATE notes SET notebook_id='other' WHERE id=?").run(hidden);
    for (const sort of ["created", "updated"]) {
      const params = `view=favorites&sort=${sort}&tag=alpha&limit=1`;
      const first = await (await f.list(params)).json();
      expect(first.total).toBe(2);
      const second = await (await f.list(params + "&cursor=" + first.nextCursor)).json();
      expect(second.total).toBe(2);
      expect(second.notes).toHaveLength(1);
      expect(second.notes[0].id).not.toBe(first.notes[0].id);
    }
    const invisible = await (await f.list("view=favorites&notebookId=other")).json();
    expect(invisible).toEqual({ notes: [], total: 0 });
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("full coverage preserves snippets, paging, filters and gaps in the posting list", async () => {
  const f = await fixture();
  try {
    f.create("first", "项目进度 #one");
    const gap = f.create("missing", "other");
    const last = f.create("last", "项目进度 #two");
    const search = async (query: string, extra = "") =>
      (await f.list(`query=${query}&includeMatch=1&limit=1${extra}`)).json();
    for (const query of ["项目", "项目进度"]) expect((await search(query)).total).toBe(2);
    expect((await f.update(gap, { version: 1, deleted: true })).status).toBe(200);
    for (const query of ["项目", "项目进度"]) {
      const first = await search(query);
      expect(first.total).toBe(2);
      expect(first.notes[0].match.snippet).toContain("项目进度");
      const next = await search(query, "&includeTotal=0&cursor=" + first.nextCursor);
      expect(next.total).toBeUndefined();
      expect(next.notes).toHaveLength(1);
      expect(next.notes[0].id).not.toBe(first.notes[0].id);
      const tagged = await search(query, "&tag=two");
      expect(tagged.total).toBe(1);
      expect(tagged.notes[0].id).toBe(last);
      expect((await search(query, "&view=trash")).total).toBe(0);
    }
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("tag counts and page contents agree for both sparse and dense intersections", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 24; i++)
      f.create(
        String(i),
        [
          "#every",
          i % 2 === 0 ? "#even" : "",
          i % 3 === 0 ? "#third" : "",
          i === 0 ? "#rare" : "",
        ].join(" "),
      );
    for (const [filter, count] of [
      ["tags=every&tags=rare", 1],
      ["tags=rare&tags=even", 1],
      ["tags=even&tags=third", 4],
      ["tags=even&tags=third&tagMode=any", 16],
      ["tags=missing&tags=rare&tagMode=any", 1],
      ["tags=missing&tags=every&tagMode=any", 24],
      ["tags=missing&tags=every", 0],
    ] as const) {
      const page = await (await f.list(filter + "&includeMatch=1")).json();
      expect(page.total).toBe(count);
      expect(page.notes).toHaveLength(count);
      if (count) expect(page.notes[0].match.field).toBe("tag");
      const uncounted = await (await f.list(filter + "&includeMatch=1&includeTotal=0")).json();
      expect(page.notes).toEqual(uncounted.notes);
    }
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("search totals stay accurate for empty results and exhausted cursors", async () => {
  const f = await fixture();
  try {
    f.create("needle one", "first");
    f.create("needle two", "second");
    const empty = await (await f.list("query=missing&includeTotal=1")).json();
    expect(empty.notes).toEqual([]);
    expect(empty.total).toBe(0);
    const first = await (await f.list("query=needle&limit=1&includeTotal=1")).json();
    expect(first.total).toBe(2);
    const second = await (
      await f.list(
        `query=needle&limit=1&includeTotal=1&cursor=${encodeURIComponent(first.nextCursor)}`,
      )
    ).json();
    expect(second.total).toBe(2);
    expect(second.notes).toHaveLength(1);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("multiple tag filters run before pagination, support any/all, and validate every tag", async () => {
  const f = await fixture();
  try {
    const both = f.create("both", "#alpha #beta");
    const alpha = f.create("alpha", "#alpha");
    f.create("other", "#other");
    const all = await (await f.list("tags=alpha&tags=beta&limit=1&includeMatch=1")).json();
    expect(all.notes.map((note: { id: string }) => note.id)).toEqual([both]);
    expect(all.total).toBe(1);
    expect(all.notes[0].match).toEqual({ field: "tag" });
    const any = await (await f.list("tags=alpha&tags=beta&tagMode=any&limit=1")).json();
    expect(any.total).toBe(2);
    expect(any.hasMore).toBe(true);
    expect(any.notes[0]).not.toHaveProperty("match");
    const next = await (
      await f.list(`tags=alpha&tags=beta&tagMode=any&limit=1&cursor=${any.nextCursor}`)
    ).json();
    expect(new Set([...any.notes, ...next.notes].map((note: { id: string }) => note.id))).toEqual(
      new Set([both, alpha]),
    );
    expect((await f.list("tags=alpha&tags=bad%20tag")).status).toBe(400);
    expect((await f.list("tagMode=invalid")).status).toBe(400);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("tag-only relevance falls back to updated order and keeps paginating in that order", async () => {
  const f = await fixture();
  try {
    const older = f.create("older tag note", "#alpha");
    const newer = f.create("newer tag note", "#alpha");
    const middle = f.create("middle tag note", "#alpha");
    f.database.query("UPDATE notes SET updated_at = 100 WHERE id = ?").run(older);
    f.database.query("UPDATE notes SET updated_at = 300 WHERE id = ?").run(newer);
    f.database.query("UPDATE notes SET updated_at = 200 WHERE id = ?").run(middle);

    const first = await (await f.list("query=%23alpha&sort=relevance&limit=2")).json();
    expect(first.notes.map((note: { id: string }) => note.id)).toEqual([newer, middle]);
    const second = await (
      await f.list(
        `query=%23alpha&sort=relevance&limit=2&cursor=${encodeURIComponent(first.nextCursor)}`,
      )
    ).json();
    expect(second.notes.map((note: { id: string }) => note.id)).toEqual([older]);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("relevance prioritizes title matches, cursors retain scores and reject changed searches", async () => {
  const f = await fixture();
  try {
    const title = f.create("needle", "a short note #alpha");
    const body = f.create("body", `${"padding ".repeat(1500)}needle useful context #alpha`);
    const another = f.create("another", "needle secondary context #alpha");
    const first = await (await f.list("query=needle&sort=relevance&includeMatch=1&limit=1")).json();
    expect(first.notes[0].id).toBe(title);
    expect(first.notes[0].match).toEqual({ field: "title" });
    const second = await (
      await f.list(`query=needle&sort=relevance&includeMatch=1&limit=1&cursor=${first.nextCursor}`)
    ).json();
    const third = await (
      await f.list(`query=needle&sort=relevance&includeMatch=1&limit=1&cursor=${second.nextCursor}`)
    ).json();
    expect(new Set([first.notes[0].id, second.notes[0].id, third.notes[0].id])).toEqual(
      new Set([title, body, another]),
    );
    const bodyNote = [...second.notes, ...third.notes].find(
      (note: { id: string }) => note.id === body,
    );
    expect(bodyNote.match.field).toBe("content");
    expect(bodyNote.match.snippet).toContain("needle");
    expect(bodyNote.match.snippet.length).toBeLessThanOrEqual(200);
    expect((await f.list(`query=secondary&sort=relevance&cursor=${first.nextCursor}`)).status).toBe(
      400,
    );
    expect(
      (await f.list(`query=needle&sort=relevance&tags=alpha&cursor=${first.nextCursor}`)).status,
    ).toBe(400);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("rejects a relevance cursor when unrelated notes change the FTS corpus", async () => {
  const f = await fixture();
  try {
    const firstId = f.create("first", "quartz");
    const secondId = f.create("second", "quartz quartz quartz extra words");
    const query = "query=quartz&sort=relevance";
    const first = await (await f.list(`${query}&limit=1`)).json();
    expect(first.nextCursor).toBeString();
    f.create("unrelated", "separate unrelated text");
    const stale = await f.list(`${query}&limit=1&cursor=${first.nextCursor}`);
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe("SEARCH_CURSOR_STALE");
    const fresh = await (await f.list(`${query}&limit=2`)).json();
    expect(new Set(fresh.notes.map((note: { id: string }) => note.id))).toEqual(
      new Set([firstId, secondId]),
    );
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short-term relevance paginates ties and relevance without a query falls back to updated", async () => {
  const f = await fixture();
  try {
    const title = f.create("猫", "title result");
    const a = f.create("a", "猫");
    const b = f.create("b", "猫");
    f.database.query("UPDATE notes SET updated_at = 100 WHERE id = ?").run(title);
    f.database.query("UPDATE notes SET updated_at = 200 WHERE id = ?").run(a);
    f.database.query("UPDATE notes SET updated_at = 300 WHERE id = ?").run(b);
    let cursor = "";
    const ids: string[] = [];
    for (let page = 0; page < 3; page++) {
      const result = await (
        await f.list(`query=猫&sort=relevance&limit=1${cursor ? `&cursor=${cursor}` : ""}`)
      ).json();
      ids.push(result.notes[0].id);
      cursor = result.nextCursor ?? "";
    }
    expect(ids[0]).toBe(title);
    expect(new Set(ids)).toEqual(new Set([title, a, b]));
    const plain = await (await f.list("sort=relevance")).json();
    expect(plain.notes.map((note: { id: string }) => note.id)).toEqual([b, a, title]);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short-term relevance applies tag filters inside its ranked candidate set", async () => {
  const f = await fixture();
  try {
    f.create("猫标题", "title result #alpha");
    const matchingBody = f.create("正文命中", "猫 body result #beta");
    f.create("其他正文", "猫 body result #alpha");

    const result = await (await f.list("query=猫&sort=relevance&tags=beta&includeTotal=1")).json();

    expect(result.notes.map((note: { id: string }) => note.id)).toEqual([matchingBody]);
    expect(result.total).toBe(1);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("title-only edits update title matches without losing body short terms", async () => {
  const f = await fixture();
  try {
    const note = f.create("旧标题", "正文包含猫");
    const stored = f.database.query("SELECT version FROM notes WHERE id = ?").get(note) as {
      version: number;
    };
    const saved = await f.update(note, { version: stored.version, title: "新标题" });
    expect(saved.status).toBe(200);

    const search = async (query: string) =>
      (await f.list(`query=${encodeURIComponent(query)}`)).json();
    expect((await search("旧")).notes).toEqual([]);
    expect((await search("新")).notes.map((item: { id: string }) => item.id)).toEqual([note]);
    expect((await search("猫")).notes.map((item: { id: string }) => item.id)).toEqual([note]);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short ASCII searches match mixed-case title terms", async () => {
  const f = await fixture();
  try {
    const docker = f.create("Docker", "container notes");
    for (const query of ["d", "D", "do", "Do"]) {
      const result = await (await f.list(`query=${query}`)).json();
      expect(result.notes.map((note: { id: string }) => note.id)).toContain(docker);
    }
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short searches preserve mixed ASCII and CJK substring matching", async () => {
  const f = await fixture();
  try {
    const note = f.create("Docker 笔记", "项目记录和猫狗日常");
    const cases = [
      ["d", note],
      ["DO", note],
      ["猫", note],
      ["猫狗", note],
      ["Docker 猫", note],
    ] as const;

    for (const [query, expected] of cases) {
      const result = await (await f.list(`query=${encodeURIComponent(query)}`)).json();
      expect(result.notes.map((item: { id: string }) => item.id)).toContain(expected);
    }

    const partial = await (await f.list("query=%E7%8C%AB%E9%B8%A1")).json();
    expect(partial.notes.map((item: { id: string }) => item.id)).not.toContain(note);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short search covers content beyond the derived index bounds", async () => {
  const f = await fixture();
  try {
    const afterContentLimit = f.create("边界笔记", `${"甲".repeat(40_100)}后缀词`);
    const afterTermLimit = f.create(
      "另一篇边界笔记",
      `${Array.from({ length: 6001 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join(" ")}尾部词`,
    );

    expect(
      f.database
        .query("SELECT 1 FROM notes_short_overflow WHERE note_id IN (?, ?)")
        .all(afterContentLimit, afterTermLimit),
    ).toHaveLength(2);

    for (const [query, expected] of [
      ["后缀", afterContentLimit],
      ["尾部", afterTermLimit],
    ] as const) {
      const result = await (
        await f.list(`query=${encodeURIComponent(query)}&sort=relevance`)
      ).json();
      expect(result.notes.map((item: { id: string }) => item.id)).toContain(expected);
    }
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short search results stay inside the signed-in user's notes", async () => {
  const f = await fixture();
  try {
    const otherUser = await ensureEnvironmentUser(f.database, {
      username: "other-search-owner",
      password: "another-search-test-password",
    });
    const otherInbox = f.database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(otherUser.id) as { id: string };
    const privateMatch = createNote(f.database, otherUser.id, otherInbox.id, "私人笔记", "星云");
    const ownMatch = f.create("自己的笔记", "星云");

    const result = await (await f.list("query=%E6%98%9F%E4%BA%91&sort=relevance")).json();
    const ids = result.notes.map((item: { id: string }) => item.id);
    expect(ids).toContain(ownMatch);
    expect(ids).not.toContain(privateMatch);
    expect(result.total).toBe(1);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short-query cursors return every matching note once", async () => {
  const f = await fixture();
  try {
    const expected = new Set([
      f.create("猫一", "共同内容"),
      f.create("猫二", "共同内容"),
      f.create("猫三", "共同内容"),
    ]);
    f.create("狗", "无关内容");
    let cursor = "";
    const ids: string[] = [];
    while (true) {
      const result = await (
        await f.list(
          `query=%E7%8C%AB&sort=relevance&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        )
      ).json();
      ids.push(...result.notes.map((item: { id: string }) => item.id));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }

    expect(ids).toHaveLength(expected.size);
    expect(new Set(ids)).toEqual(expected);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short search handles content beyond the former code-point boundary", async () => {
  const f = await fixture();
  try {
    const note = f.create("表情笔记", `${"😀".repeat(40_001)}末尾`);
    const result = await (await f.list("query=末尾")).json();
    expect(result.notes.map((item: { id: string }) => item.id)).toContain(note);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short-search updates remove old content matches and retain shared and unrelated notes", async () => {
  const f = await fixture();
  try {
    const changed = f.create("Docker 手册", "旧词和共同词");
    const untouched = f.create("另一篇笔记", "独立内容和共同词");
    const noteResponse = (await f.database
      .query("SELECT version FROM notes WHERE id = ?")
      .get(changed)) as { version: number };
    const saved = await f.update(changed, {
      version: noteResponse.version,
      title: "SQLite 手册",
      contentMarkdown: "新词和共同词",
    });
    expect(saved.status).toBe(200);

    const search = async (query: string) =>
      (await f.list(`query=${encodeURIComponent(query)}`)).json();
    expect((await search("旧词")).notes.map((note: { id: string }) => note.id)).not.toContain(
      changed,
    );
    expect((await search("新词")).notes.map((note: { id: string }) => note.id)).toContain(changed);
    const common = await search("共同词");
    expect(new Set(common.notes.map((note: { id: string }) => note.id))).toEqual(
      new Set([changed, untouched]),
    );
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("optimized search applies view and notebook filters before counting and paging", async () => {
  const f = await fixture();
  try {
    const favorite = f.create("needle favorite", "needle in inbox");
    const plain = f.create("needle plain", "needle in inbox");
    const otherNotebookId = crypto.randomUUID();
    f.database
      .query(
        "INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES (?, (SELECT user_id FROM notes WHERE id = ?), ?, 1, 1)",
      )
      .run(otherNotebookId, favorite, "另一本");
    const other = f.create("needle other", "needle in another notebook");
    f.database.query("UPDATE notes SET notebook_id = ? WHERE id = ?").run(otherNotebookId, other);
    f.database.query("UPDATE notes SET is_favorite = 1 WHERE id = ?").run(favorite);
    const trashed = f.create("needle trashed", "needle in trash");
    f.database.query("UPDATE notes SET deleted_at = 1, is_favorite = 1 WHERE id = ?").run(trashed);

    const idsFor = async (params: string) => {
      const body = await (await f.list(`query=needle&${params}`)).json();
      return body.notes.map((note: { id: string }) => note.id);
    };
    expect(new Set(await idsFor("view=favorites"))).toEqual(new Set([favorite]));
    expect(new Set(await idsFor("view=inbox"))).toEqual(new Set([favorite, plain]));
    expect(new Set(await idsFor("view=trash"))).toEqual(new Set([trashed]));
    expect(new Set(await idsFor(`view=all&notebookId=${otherNotebookId}`))).toEqual(
      new Set([other]),
    );

    const withoutTotal = await (await f.list("query=needle&view=all&includeTotal=0")).json();
    expect(withoutTotal).not.toHaveProperty("total");
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("mixed FTS and short terms paginate updated search without repeating rows", async () => {
  const f = await fixture();
  try {
    const first = f.create("first", "needle 猫 one");
    const second = f.create("second", "needle 猫 two");
    const third = f.create("third", "needle 猫 three");
    f.create("unrelated", "needle only");
    f.database.query("UPDATE notes SET updated_at = 100 WHERE id = ?").run(first);
    f.database.query("UPDATE notes SET updated_at = 200 WHERE id = ?").run(second);
    f.database.query("UPDATE notes SET updated_at = 300 WHERE id = ?").run(third);

    const seen: string[] = [];
    let cursor = "";
    for (let page = 0; page < 3; page += 1) {
      const result = await (
        await f.list(
          `query=${encodeURIComponent("needle 猫")}&sort=updated&limit=1&includeTotal=0${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        )
      ).json();
      expect(result).not.toHaveProperty("total");
      seen.push(...result.notes.map((note: { id: string }) => note.id));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    expect(seen).toEqual([third, second, first]);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("search pagination preserves created order", async () => {
  const f = await fixture();
  try {
    const alpha = f.create("alpha needle", "needle");
    const beta = f.create("Beta needle", "needle");
    const gamma = f.create("gamma needle", "needle");
    f.database.query("UPDATE notes SET created_at = 100 WHERE id = ?").run(alpha);
    f.database.query("UPDATE notes SET created_at = 200 WHERE id = ?").run(beta);
    f.database.query("UPDATE notes SET created_at = 300 WHERE id = ?").run(gamma);

    const collect = async (sort: string) => {
      const ids: string[] = [];
      let cursor = "";
      for (let page = 0; page < 3; page += 1) {
        const result = await (
          await f.list(
            `query=needle&sort=${sort}&limit=1&includeTotal=0${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          )
        ).json();
        ids.push(...result.notes.map((note: { id: string }) => note.id));
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      return ids;
    };

    expect(await collect("created")).toEqual([gamma, beta, alpha]);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short-term created sorting paginates without repeating rows", async () => {
  const f = await fixture();
  try {
    const second = f.create("猫 B", "猫");
    const first = f.create("猫 A", "猫");
    const third = f.create("猫 C", "猫");
    f.database.query("UPDATE notes SET created_at = 100 WHERE id = ?").run(first);
    f.database.query("UPDATE notes SET created_at = 200 WHERE id = ?").run(second);
    f.database.query("UPDATE notes SET created_at = 300 WHERE id = ?").run(third);
    const result = await (
      await f.list(`query=${encodeURIComponent("猫")}&sort=created&limit=1&includeTotal=0`)
    ).json();
    expect(result.notes.map((note: { id: string }) => note.id)).toEqual([third]);
    const next = await (
      await f.list(
        `query=${encodeURIComponent("猫")}&sort=created&limit=2&includeTotal=0&cursor=${encodeURIComponent(result.nextCursor)}`,
      )
    ).json();
    expect(next.notes.map((note: { id: string }) => note.id)).toEqual([second, first]);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("rejects search cursors with invalid numeric values", async () => {
  const f = await fixture();
  try {
    f.create("猫", "猫");
    const encodeCursor = (payload: Record<string, unknown>) =>
      encodeURIComponent(Buffer.from(JSON.stringify(payload)).toString("base64url"));

    const stringValueResponse = await f.list(
      `query=${encodeURIComponent("猫")}&sort=updated&cursor=${encodeCursor({ sort: "updated", value: "100 OR 1=1", id: "n1" })}`,
    );
    expect(stringValueResponse.status).toBe(400);
    expect((await stringValueResponse.json()).error.code).toBe("INVALID_CURSOR");

    const floatTimestampResponse = await f.list(
      `query=${encodeURIComponent("猫")}&sort=created&cursor=${encodeCursor({ sort: "created", value: 1.5, id: "n1" })}`,
    );
    expect(floatTimestampResponse.status).toBe(400);
    expect((await floatTimestampResponse.json()).error.code).toBe("INVALID_CURSOR");

    const nullRelevanceResponse = await f.list(
      `query=${encodeURIComponent("猫")}&sort=relevance&cursor=${encodeCursor({ sort: "relevance", value: null, id: "n1", scope: "any" })}`,
    );
    expect(nullRelevanceResponse.status).toBe(400);
    expect((await nullRelevanceResponse.json()).error.code).toBe("INVALID_CURSOR");
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("creation bounds constrain search totals, pages and relevance cursor scope", async () => {
  const f = await fixture();
  try {
    for (const title of ["needle one", "needle two", "needle three"]) f.create(title, "");
    f.database.exec(
      "UPDATE notes SET created_at=CASE title WHEN 'needle one' THEN 100 WHEN 'needle two' THEN 101 ELSE 102 END",
    );
    for (const query of ["needle", "ne"]) {
      const base =
        "query=" + query + "&sort=relevance&limit=1&includeTotal=1&createdFrom=100000&createdTo=";
      const first = await (await f.list(base + "102000")).json();
      expect(first.total).toBe(2);
      expect(first.nextCursor).toBeTruthy();
      const cursor = "&cursor=" + encodeURIComponent(first.nextCursor);
      const second = await (await f.list(base + "102000" + cursor)).json();
      expect([first.notes[0].createdAt, second.notes[0].createdAt].sort()).toEqual([100, 101]);
      expect(second.total).toBe(2);
      expect((await (await f.list(base + "103000" + cursor)).json()).error.code).toBe(
        "INVALID_CURSOR",
      );
    }
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});

test("short queries skip the overflow scan for indexed matches", async () => {
  const f = await fixture();
  try {
    const id = f.create("长笔记", "已知" + "正".repeat(41000) + "末尾");
    let scans = 0;
    f.database.function("search_contains", (text: string, term: string) => {
      if (text.length > 40000) scans++;
      return text.includes(term) ? 1 : 0;
    });
    const search = async (term: string) =>
      (await (await f.list("query=" + encodeURIComponent(term))).json()).notes.map(
        (note: { id: string }) => note.id,
      );
    expect(await search("已知")).toEqual([id]);
    expect(scans).toBe(0);
    expect(await search("末尾")).toEqual([id]);
    expect(scans).toBeGreaterThan(0);
  } finally {
    await waitForOrphanAssetCleanup(f.database);
    f.database.close();
  }
});
