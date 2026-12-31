import { afterEach, beforeEach, expect, test } from "bun:test";
import { openDatabase, type SqliteDatabase } from "../server/db";
import { handleRequest } from "../server/index";
import { waitForOrphanAssetCleanup } from "../server/routes/assets";
import { BACKLINK_MENTION_LIMIT, BACKLINK_REFERENCE_LIMIT } from "../server/core";

let database: SqliteDatabase;
let cookie: string;
let notebookId: string;
const environment = {
  XIANGYING_USERNAME: "owner",
  XIANGYING_PASSWORD: "backlinks test passphrase 1234",
};

async function request(path: string, method = "GET", payload?: unknown) {
  const response = await handleRequest(
    new Request(`http://xiangying.test${path}`, {
      method,
      headers: cookie
        ? { Cookie: cookie, Origin: "http://xiangying.test" }
        : { Origin: "http://xiangying.test" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }),
    { database, environment, clientRoot: "dist/client", clientAddress: "backlinks-regression" },
  );
  const body = (await response.json()) as any;
  return { response, body };
}

beforeEach(async () => {
  database = await openDatabase(":memory:");
  cookie = "";
  const response = await handleRequest(
    new Request("http://xiangying.test/api/auth/login", {
      method: "POST",
      headers: { Origin: "http://xiangying.test" },
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    }),
    { database, environment, clientRoot: "dist/client", clientAddress: crypto.randomUUID() },
  );
  cookie = response.headers.get("Set-Cookie")!.split(";", 1)[0]!;
  notebookId = (await request("/api/notebooks")).body.notebooks[0].id;
});

afterEach(async () => {
  await waitForOrphanAssetCleanup(database);
  database.close();
});

async function createNote(title: string, contentMarkdown = "") {
  const result = await request("/api/notes", "POST", { notebookId, title, contentMarkdown });
  expect(result.response.status).toBe(201);
  return result.body.note;
}

test("backlinks find short titles containing spaces and punctuation", async () => {
  const target = await createNote("a b");
  const source = await createNote("来源", "mention a b and A.B here");
  const result = await request(`/api/notes/${target.id}/backlinks`);
  expect(result.response.status).toBe(200);
  expect(result.body.unlinkedMentions).toContainEqual(
    expect.objectContaining({ sourceNoteId: source.id, matchText: "a b" }),
  );
  expect(result.body.counts).toEqual({
    linkedReferences: 0,
    unlinkedMentions: 1,
    unlinkedMentionsComplete: true,
  });
});

test("backlink count endpoint omits result arrays and preserves truncation", async () => {
  const target = await createNote("计数目标");
  for (let index = 0; index < 3; index += 1)
    await createNote(`引用 ${index}`, `[[${target.id}|计数目标]]`);
  await createNote(
    "大量提及",
    Array.from({ length: BACKLINK_MENTION_LIMIT + 1 }, () => "计数目标").join("\n\n"),
  );

  const result = await request(`/api/notes/${target.id}/backlink-counts`);
  expect(result.response.status).toBe(200);
  expect(result.body).toEqual({
    counts: {
      linkedReferences: 3,
      unlinkedMentions: BACKLINK_MENTION_LIMIT,
      unlinkedMentionsComplete: false,
    },
  });
});

test.each([
  ["foo-", "foo-bar"],
  ["-foo", "bar-foo"],
])("backlinks match %s as an identifier outside a longer name", async (title, longerName) => {
  const target = await createNote(title);
  const source = await createNote("独立提及", `请查看 ${title}`);
  await createNote("较长名称", `请查看 ${longerName}`);

  const { body } = await request(`/api/notes/${target.id}/backlinks`);
  expect(body.unlinkedMentions).toEqual([
    expect.objectContaining({ sourceNoteId: source.id, matchText: title }),
  ]);
  const { body: counts } = await request(`/api/notes/${target.id}/backlink-counts`);
  expect(counts.counts.unlinkedMentions).toBe(1);
});

test("backlink count endpoint marks an exact mention boundary complete", async () => {
  const target = await createNote("边界计数目标");
  await createNote(
    "边界提及",
    Array.from({ length: BACKLINK_MENTION_LIMIT }, () => "边界计数目标").join("\n\n"),
  );

  const result = await request(`/api/notes/${target.id}/backlink-counts`);
  expect(result.response.status).toBe(200);
  expect(result.body.counts).toEqual({
    linkedReferences: 0,
    unlinkedMentions: BACKLINK_MENTION_LIMIT,
    unlinkedMentionsComplete: true,
  });
});

test.each(["版本  计划", "a\tb", "release  schedule"])(
  "finds a literal unlinked mention when the title contains unusual whitespace: %s",
  async (title) => {
    const target = await createNote(title);
    const source = await createNote("来源", `请跟进 ${title} 的进展`);
    const result = await request(`/api/notes/${target.id}/backlinks`);
    expect(result.response.status).toBe(200);
    expect(result.body.unlinkedMentions).toContainEqual(
      expect.objectContaining({ sourceNoteId: source.id, matchText: title }),
    );
  },
);

for (const title of ["苹果", "反链测试"]) {
  test(`repeated backlinks requests work after truncating mentions of ${title}`, async () => {
    const target = await createNote(title);
    const source = await createNote(
      "来源",
      Array.from({ length: BACKLINK_MENTION_LIMIT + 1 }, () => title).join("\n\n"),
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await request(`/api/notes/${target.id}/backlinks`);
      expect(result.response.status).toBe(200);
      expect(result.body.truncated).toBe(true);
      expect(result.body.unlinkedMentions).toHaveLength(BACKLINK_MENTION_LIMIT);
      expect(result.body.counts).toEqual({
        linkedReferences: 0,
        unlinkedMentions: BACKLINK_MENTION_LIMIT,
        unlinkedMentionsComplete: false,
      });
      expect(result.body.unlinkedMentions[0].sourceNoteId).toBe(source.id);
    }
  });
}

test("repeated backlinks requests work after truncating linked references", async () => {
  const target = await createNote("目标笔记");
  for (let index = 0; index <= BACKLINK_REFERENCE_LIMIT; index += 1) {
    await createNote(`来源 ${index}`, `[[${target.id}|目标笔记]]`);
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await request(`/api/notes/${target.id}/backlinks`);
    expect(result.response.status).toBe(200);
    expect(result.body.truncated).toBe(true);
    expect(result.body.linkedReferences).toHaveLength(BACKLINK_REFERENCE_LIMIT);
    expect(result.body.counts).toEqual({
      linkedReferences: BACKLINK_REFERENCE_LIMIT + 1,
      unlinkedMentions: 0,
      unlinkedMentionsComplete: true,
    });
  }
});

test("paginates all linked references and repeated mentions without gaps", async () => {
  const target = await createNote("分页目标");
  const source = await createNote(
    "重复提及",
    Array.from({ length: BACKLINK_MENTION_LIMIT + 17 }, () => "分页目标").join("\n\n"),
  );
  for (let index = 0; index < BACKLINK_REFERENCE_LIMIT + 5; index++)
    await createNote(`引用 ${index}`, `[[${target.id}|分页目标]]`);
  const links = new Set<string>();
  const positions = new Set<number>();
  let cursor: string | null = null;
  let pages = 0;
  do {
    const result = await request(
      `/api/notes/${target.id}/backlinks${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    expect(result.response.status).toBe(200);
    for (const link of result.body.linkedReferences) {
      expect(links.has(link.id)).toBe(false);
      links.add(link.id);
    }
    for (const mention of result.body.unlinkedMentions)
      if (mention.sourceNoteId === source.id) {
        expect(positions.has(mention.matchIndex)).toBe(false);
        positions.add(mention.matchIndex);
      }
    cursor = result.body.nextCursor;
    expect(++pages).toBeLessThan(10);
  } while (cursor);
  expect(links.size).toBe(BACKLINK_REFERENCE_LIMIT + 5);
  expect(positions.size).toBe(BACKLINK_MENTION_LIMIT + 17);
});

test("continues at the next note when the mention page ends exactly at a note boundary", async () => {
  const target = await createNote("边界目标");
  for (let index = 0; index < BACKLINK_MENTION_LIMIT + 1; index++)
    await createNote(`来源 ${index}`, "边界目标");
  const first = await request(`/api/notes/${target.id}/backlinks`);
  expect(first.body.unlinkedMentions).toHaveLength(BACKLINK_MENTION_LIMIT);
  expect(first.body.counts).toEqual({
    linkedReferences: 0,
    unlinkedMentions: BACKLINK_MENTION_LIMIT,
    unlinkedMentionsComplete: false,
  });
  const second = await request(
    `/api/notes/${target.id}/backlinks?cursor=${encodeURIComponent(first.body.nextCursor)}`,
  );
  expect(second.body.unlinkedMentions).toHaveLength(1);
  expect(second.body.nextCursor).toBeNull();
  expect(second.body.counts).toEqual({
    linkedReferences: 0,
    unlinkedMentions: 1,
    unlinkedMentionsComplete: true,
  });
  expect(
    new Set(
      [...first.body.unlinkedMentions, ...second.body.unlinkedMentions].map(
        (item: { sourceNoteId: string }) => item.sourceNoteId,
      ),
    ).size,
  ).toBe(BACKLINK_MENTION_LIMIT + 1);
});

test("paginates mentions on one long line and keeps their context snippets", async () => {
  const title = "专题";
  const target = await createNote(title);
  const word = `${title} `;
  const count = BACKLINK_MENTION_LIMIT + 7;
  await createNote("同一行的提及", word.repeat(count));
  const path = `/api/notes/${target.id}/backlinks`;

  const { body: first } = await request(path);
  expect(first.unlinkedMentions).toHaveLength(BACKLINK_MENTION_LIMIT);
  expect(first.unlinkedMentions[0].snippet).toBe(`${word.repeat(40).trimEnd()}…`);
  const { body: next } = await request(`${path}?cursor=${encodeURIComponent(first.nextCursor)}`);
  expect(
    next.unlinkedMentions.map((mention: { matchIndex: number }) => mention.matchIndex),
  ).toEqual(
    Array.from({ length: 7 }, (_, index) => (BACKLINK_MENTION_LIMIT + index) * word.length),
  );
  expect(next.unlinkedMentions.at(-1).snippet).toBe(`…${word.repeat(21).slice(1).trim()}`);
  expect(next.nextCursor).toBeNull();
});

test("does not repeat linked references when unlinked mentions span pages", async () => {
  const target = await createNote("混合分页目标");
  for (let index = 0; index < 3; index += 1)
    await createNote(`混合引用 ${index}`, `[[${target.id}|混合分页目标]]`);
  await createNote(
    "混合来源",
    Array.from({ length: BACKLINK_MENTION_LIMIT + 1 }, () => "混合分页目标").join("\n\n"),
  );

  const first = await request(`/api/notes/${target.id}/backlinks`);
  expect(first.body.linkedReferences).toHaveLength(3);
  expect(first.body.unlinkedMentions).toHaveLength(BACKLINK_MENTION_LIMIT);
  expect(first.body.counts).toEqual({
    linkedReferences: 3,
    unlinkedMentions: BACKLINK_MENTION_LIMIT,
    unlinkedMentionsComplete: false,
  });
  expect(first.body.nextCursor).not.toBeNull();

  const second = await request(
    `/api/notes/${target.id}/backlinks?cursor=${encodeURIComponent(first.body.nextCursor)}`,
  );
  expect(second.body.linkedReferences).toHaveLength(0);
  expect(second.body.unlinkedMentions).toHaveLength(1);
  expect(second.body.counts).toEqual({
    linkedReferences: 3,
    unlinkedMentions: 1,
    unlinkedMentionsComplete: true,
  });
  expect(second.body.nextCursor).toBeNull();
});

for (const trashedRole of ["source", "target"] as const) {
  test(`link mention rejects a trashed ${trashedRole} and preserves the source`, async () => {
    const target = await createNote("苹果");
    const source = await createNote("来源", "苹果在这里");
    const trashed = trashedRole === "source" ? source : target;
    const deletion = await request(`/api/notes/${trashed.id}`, "PATCH", {
      version: trashed.version,
      deleted: true,
    });
    expect(deletion.response.status).toBe(200);
    const before = (await request(`/api/notes/${source.id}`)).body.note;
    const result = await request(`/api/notes/${target.id}/link-mention`, "POST", {
      sourceNoteId: source.id,
      sourceVersion: before.version,
      matchStart: 0,
      matchEnd: 2,
      matchText: "苹果",
    });
    expect(result.response.status).toBe(409);
    expect(result.body.error.code).toBe("NOTE_IN_TRASH");
    const after = (await request(`/api/notes/${source.id}`)).body.note;
    expect(after.contentMarkdown).toBe(before.contentMarkdown);
    expect(after.version).toBe(before.version);
    expect(after.deletedAt).toBe(before.deletedAt);
  });
}

test("link mention rejects replacements that would exceed the note content limit", async () => {
  const target = await createNote("苹果");
  const prefix = "x".repeat(999_998);
  const source = await createNote("来源", `${prefix}苹果`);
  const result = await request(`/api/notes/${target.id}/link-mention`, "POST", {
    sourceNoteId: source.id,
    sourceVersion: source.version,
    matchStart: prefix.length,
    matchEnd: prefix.length + 2,
    matchText: "苹果",
  });
  expect(source.contentMarkdown.length).toBe(1_000_000);
  expect(result.response.status).toBe(413);
  expect(result.body.error.code).toBe("NOTE_TOO_LARGE");
  const after = (await request(`/api/notes/${source.id}`)).body.note;
  expect(after.contentMarkdown).toBe(source.contentMarkdown);
  expect(after.version).toBe(source.version);
});

test("link mention rechecks the target after reading a delayed request body", async () => {
  const oldTitle = "原目标";
  const target = await createNote(oldTitle);
  const source = await createNote("来源", oldTitle);
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let onRead!: () => void;
  const reading = new Promise<void>((resolve) => {
    onRead = resolve;
  });
  const body = new ReadableStream<Uint8Array>(
    {
      start: (stream) => {
        controller = stream;
      },
      pull: () => onRead(),
    },
    { highWaterMark: 0 },
  );
  const linking = handleRequest(
    new Request(`http://xiangying.test/api/notes/${target.id}/link-mention`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        Origin: "http://xiangying.test",
      },
      body,
    }),
    { database, environment },
  );
  await Promise.race([
    reading,
    linking.then(() => {
      throw new Error("Request finished before reading the body");
    }),
  ]);
  const renamed = await request(`/api/notes/${target.id}`, "PATCH", {
    title: "改名后的目标",
    version: target.version,
  });
  expect(renamed.response.status).toBe(200);
  await createNote(oldTitle, "另一篇笔记");
  controller.enqueue(
    new TextEncoder().encode(
      JSON.stringify({
        sourceNoteId: source.id,
        sourceVersion: source.version,
        matchStart: 0,
        matchEnd: oldTitle.length,
        matchText: oldTitle,
      }),
    ),
  );
  controller.close();

  const response = await linking;
  expect(response.status).toBe(409);
  expect((await response.json()).error.code).toBe("MENTION_STALE");
  const { body: latest } = await request(`/api/notes/${source.id}`);
  expect(latest.note).toMatchObject({ contentMarkdown: oldTitle, version: source.version });
});

test("link mention uses the chosen UUID even when the source has the same title", async () => {
  const title = "同名笔记";
  const source = await createNote(title, title);
  const target = await createNote(title);
  const updateTime = database.query("UPDATE notes SET updated_at = ? WHERE id = ?");
  updateTime.run(1, source.id);
  updateTime.run(2, target.id);

  const linking = await request(`/api/notes/${target.id}/link-mention`, "POST", {
    sourceNoteId: source.id,
    sourceVersion: source.version,
    matchStart: 0,
    matchEnd: title.length,
    matchText: title,
  });
  expect(linking.response.status).toBe(200);
  const { body: latest } = await request(`/api/notes/${source.id}`);
  expect(latest.note).toMatchObject({
    contentMarkdown: `[[${target.id}|${title}]]`,
    version: source.version + 1,
  });
});

for (const limit of ["content", "former term-count"] as const) {
  test(`backlinks find a short-title mention beyond the ${limit} boundary`, async () => {
    const target = await createNote("苹果");
    const prefix =
      limit === "content"
        ? "甲".repeat(40_100)
        : Array.from({ length: 600 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join(" ");
    const content = `${prefix}\n苹果在这里`;
    const source = await createNote("来源", content);
    const result = await request(`/api/notes/${target.id}/backlinks`);
    expect(result.response.status).toBe(200);
    expect(result.body.truncated).toBe(false);
    expect(result.body.unlinkedMentions).toHaveLength(1);
    expect(result.body.unlinkedMentions[0]).toMatchObject({
      sourceNoteId: source.id,
      matchIndex: prefix.length + 1,
      matchText: "苹果",
      sourceVersion: source.version,
    });
  });
}

test("uppercase UUID wiki links resolve in backlinks and titles", async () => {
  const target = await createNote("大小写目标");
  const uppercaseId = target.id.toUpperCase();
  const source = await createNote("来源", `[[${uppercaseId}|大写目标]]`);

  const backlinks = await request(`/api/notes/${uppercaseId}/backlinks`);
  expect(backlinks.response.status).toBe(200);
  expect(backlinks.body.linkedReferences).toEqual([
    expect.objectContaining({ sourceNoteId: source.id, targetNoteId: target.id }),
  ]);
  expect(backlinks.body.unlinkedMentions).toEqual([]);

  const titles = await request(`/api/wiki-notes/titles?id=${uppercaseId}`);
  expect(titles.body.notes).toEqual([{ id: target.id, title: target.title }]);

  const opened = await request(`/api/notes/${uppercaseId}`);
  expect(opened.response.status).toBe(200);
  expect(opened.body.note.id).toBe(target.id);
});

test("creating a note with an uppercase UUID stores the canonical id", async () => {
  const requestedId = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
  const created = await request("/api/notes", "POST", {
    notebookId,
    title: "指定 ID",
    id: requestedId,
  });
  expect(created.response.status).toBe(201);
  expect(created.body.note.id).toBe(requestedId.toLowerCase());

  const duplicate = await request("/api/notes", "POST", {
    notebookId,
    title: "重复 ID",
    id: requestedId,
  });
  expect(duplicate.response.status).toBe(409);

  const source = await createNote("来源", `[[${requestedId.toLowerCase()}|目标]]`);
  const backlinks = await request(`/api/notes/${requestedId}/backlinks`);
  expect(backlinks.response.status).toBe(200);
  expect(backlinks.body.linkedReferences).toEqual([
    expect.objectContaining({ sourceNoteId: source.id, targetNoteId: requestedId.toLowerCase() }),
  ]);
});

test("graph groups UUID links, counts occurrences, and includes edges among neighbors", async () => {
  const root = await createNote("中心");
  const one = await createNote("同名", `[[${root.id}|中心]] [[${root.id}|中心|别名]]`);
  const two = await createNote("同名", `[[${one.id}|同名]]`);
  const path = "/api/notes/" + root.id;
  await request(path, "PATCH", {
    version: 1,
    contentMarkdown: `[[${one.id}|同名]] [[${two.id}|同名]] [[${root.id}|中心]] [[${crypto.randomUUID()}|失效]]`,
  });
  const result = await request(path + "/graph");
  expect(result.body.nodes.map((n: { id: string }) => n.id)).toEqual([root.id, one.id, two.id]);
  expect(result.body.edges).toHaveLength(4);
  expect(result.body.edges).toContainEqual({ source: one.id, target: root.id, count: 2 });
  expect(result.body.edges).toContainEqual({ source: two.id, target: one.id, count: 1 });
  expect(JSON.stringify(result.body)).not.toContain("snippet");
  const refs = await request(path + "/graph?references");
  expect(refs.body.references).toHaveLength(3);
  expect(refs.body.references).toContainEqual(
    expect.objectContaining({ source: one.id, count: 2, snippet: one.contentMarkdown }),
  );
  expect((await request(path + "/backlink-counts")).body.counts.linkedReferences).toBe(1);
  await request("/api/notes/" + one.id, "PATCH", {
    version: 1,
    contentMarkdown: `[[${root.id}|中心]]`,
  });
  expect((await request(path + "/graph")).body.edges).toContainEqual({
    source: one.id,
    target: root.id,
    count: 1,
  });
  await request("/api/notes/" + one.id, "PATCH", { version: 2, deleted: true });
  expect((await request(path + "/graph")).body.edges).toEqual([
    { source: root.id, target: two.id, count: 1 },
  ]);
  expect((await request("/api/notes/" + one.id + "/graph")).response.status).toBe(404);
  await request("/api/notes/" + one.id, "PATCH", { version: 3, deleted: false });
  expect((await request(path + "/graph")).body.edges).toHaveLength(4);
});

test("graph isolates other users, including explicit expansion IDs", async () => {
  const foreign = crypto.randomUUID();
  database.exec(
    "INSERT INTO users(id,username,password_hash,password_salt,created_at) VALUES('foreign','other','h','s',1); INSERT INTO notebooks(id,user_id,name,created_at,updated_at) VALUES('b','foreign','private',1,1)",
  );
  database
    .query(
      "INSERT INTO notes(id,user_id,notebook_id,title,created_at,updated_at) VALUES(?,'foreign','b','private',1,1)",
    )
    .run(foreign);
  database.query("INSERT INTO note_tags VALUES(?, 'foreign', 'shared','shared',0)").run(foreign);
  const root = await createNote("本地", `[[${foreign}|外部]] #shared`);
  for (const query of ["tag=shared", "related"])
    expect((await request("/api/notes/" + root.id + "/graph?" + query)).body.notes).toEqual([]);
  const path = "/api/notes/" + root.id + "/graph";
  expect((await request(path + "?depth=2")).body.nodes.map((n: { id: string }) => n.id)).toEqual([
    root.id,
    "tag:shared",
  ]);
  expect((await request(path, "POST", { visible: [foreign] })).body).toMatchObject({
    nodes: [{ id: root.id }],
    edges: [],
  });
  expect((await request(path + "?references")).body.references).toEqual([]);
  expect((await request("/api/notes/" + foreign + "/graph")).response.status).toBe(404);
  expect((await request(path + "?offset=-1")).response.status).toBe(400);
  expect((await request(path, "POST", { visible: ["bad"] })).response.status).toBe(400);
  const visible = Array.from({ length: 1000 }, () => crypto.randomUUID());
  expect((await request(path, "POST", { visible })).response.status).toBe(200);
  expect((await request(path, "POST", { visible: [...visible, root.id] })).response.status).toBe(
    400,
  );
});

test("graph paginates by distinct neighbors and connects new nodes to previously visible ones", async () => {
  const root = await createNote("目标");
  const first = await createNote("优先", `[[${root.id}|目标]] [[${root.id}|目标]]`);
  for (let i = 0; i < 100; i++)
    await createNote("来源" + i, `[[${root.id}|目标]] [[${first.id}|优先]]`);
  const path = "/api/notes/" + root.id + "/graph";
  const { body } = await request(path);
  const deep = (await request(path + "?depth=2")).body;
  expect(deep.nodes).toHaveLength(102);
  expect(deep.nextOffset).toBe(100);
  const full = (await request(path + "?depth=2&offset=100")).body;
  expect(full.nextOffset).toBeNull();
  expect(full.nodes).toHaveLength(102);
  expect(body.nodes).toHaveLength(101);
  expect(body.nodes[1].id).toBe(first.id);
  expect(body.nextOffset).toBe(100);
  const visible = body.nodes.map((n: { id: string }) => n.id);
  const second = (await request(path + "?offset=100", "POST", { visible })).body;
  expect(second.nextOffset).toBeNull();
  expect(second.nodes).toHaveLength(2);
  expect(visible).not.toContain(second.nodes[1].id);
  expect(second.edges).toContainEqual({ source: second.nodes[1].id, target: first.id, count: 1 });
});

test("graph references reject later pages after the collection changes", async () => {
  const root = await createNote("引用中心");
  for (let i = 0; i < 25; i++) await createNote(`引用来源${i}`, `[[${root.id}|引用中心]]`);
  const path = "/api/notes/" + root.id + "/graph?references";
  const first = await request(path);
  expect(first.response.status).toBe(200);
  expect(first.body.references).toHaveLength(20);
  expect(first.body.more).toBe(true);
  expect(typeof first.body.version).toBe("string");

  const second = await request(
    `${path}&offset=20&version=${encodeURIComponent(first.body.version)}`,
  );
  expect(second.response.status).toBe(200);
  expect(second.body.references).toHaveLength(5);

  // 第二页请求前新增一条引用：集合版本变化，旧游标必须被拒绝并重取首页。
  await createNote("新引用来源", `[[${root.id}|引用中心]]`);
  const stale = await request(
    `${path}&offset=20&version=${encodeURIComponent(first.body.version)}`,
  );
  expect(stale.response.status).toBe(409);
  expect(stale.body.error.code).toBe("GRAPH_REFERENCES_CHANGED");
  const fresh = await request(path);
  expect(fresh.response.status).toBe(200);
  expect(fresh.body.version).not.toBe(first.body.version);
});

test("graph references detect swapped sources with identical counts, timestamps and snippets", async () => {
  const root = await createNote("中心");
  const sources = [];
  for (let i = 0; i < 22; i++) sources.push(await createNote("来源" + i, `[[${root.id}|中心]]`));
  database.exec("UPDATE notes SET updated_at=1");
  const setTrash = async (id: string, version: number, deleted: boolean) => {
    const { response } = await request("/api/notes/" + id, "PATCH", { version, deleted });
    expect(response.status).toBe(200);
  };
  const hidden = sources[0].id;
  await setTrash(hidden, 1, true);
  const path = "/api/notes/" + root.id + "/graph?references";
  const first = (await request(path)).body;
  await setTrash(first.references[0].source, 1, true);
  await setTrash(hidden, 2, false);
  const stale = await request(path + "&offset=20&version=" + encodeURIComponent(first.version));
  expect(stale.response.status).toBe(409);
  expect(stale.body.error.code).toBe("GRAPH_REFERENCES_CHANGED");
});

test("graph mention pages match the backlink list without returning linked rows", async () => {
  const target = await createNote("知识管理");
  const text = Array.from({ length: BACKLINK_MENTION_LIMIT + 1 }, () => "知识管理").join("\n\n");
  const source = await createNote(
    "读书笔记",
    `[[${target.id}|知识管理]]\n\n\u0060知识管理\u0060\n\n${text}`,
  );
  const path = "/api/notes/" + target.id + "/backlinks";
  const list = (await request(path)).body;
  const first = (await request(path + "?mentionsOnly=1")).body;
  expect(list.linkedReferences).toHaveLength(1);
  expect(first.linkedReferences).toBeUndefined();
  expect(first.unlinkedMentions).toEqual(list.unlinkedMentions);
  expect(first.unlinkedMentions).toHaveLength(BACKLINK_MENTION_LIMIT);
  const second = (await request(path + "?mentionsOnly=1&cursor=" + first.nextCursor)).body;
  expect(second.nextCursor).toBeNull();
  expect(second.unlinkedMentions).toHaveLength(1);
  expect(second.unlinkedMentions[0].sourceNoteId).toBe(source.id);
  await request("/api/notes/" + source.id, "PATCH", { version: 1, deleted: true });
  const stale = await request(path + "?mentionsOnly=1&cursor=" + first.nextCursor);
  expect(stale.response.status).toBe(409);
  expect(stale.body.error.code).toBe("BACKLINK_CURSOR_STALE");
  expect((await request(path + "?mentionsOnly=1")).body.unlinkedMentions).toEqual([]);
});

test("graph mentionsOnly returns outgoing mentions from the center note", async () => {
  const target = await createNote("出链目标");
  const code = "\u0060出链目标\u0060";
  const source = await createNote(
    "中心笔记",
    `[[${target.id}|出链目标]] ${code} 纯文本提及出链目标，还有出链目标。`,
  );
  const path = "/api/notes/" + source.id + "/backlinks?mentionsOnly=1";
  const first = (await request(path)).body;
  const outgoing = first.outgoingMentions ?? [];
  expect(outgoing).toHaveLength(2);
  expect(outgoing[0]).toEqual(
    expect.objectContaining({
      sourceNoteId: source.id,
      sourceNoteTitle: "中心笔记",
      targetNoteId: target.id,
      targetNoteTitle: "出链目标",
      matchText: "出链目标",
      sourceVersion: source.version,
    }),
  );
  expect(outgoing.map((m: { matchIndex: number }) => m.matchIndex)).toEqual([
    source.contentMarkdown.indexOf("纯文本提及") + "纯文本提及".length,
    source.contentMarkdown.lastIndexOf("出链目标"),
  ]);
  // 同一批纯文本出现从目标端看是 incoming，计数口径仍不含中心笔记的出链。
  const targetPage = (await request(`/api/notes/${target.id}/backlinks?mentionsOnly=1`)).body;
  expect(targetPage.outgoingMentions ?? []).toEqual([]);
  expect(targetPage.unlinkedMentions).toHaveLength(2);
  expect(targetPage.unlinkedMentions[0].sourceNoteId).toBe(source.id);
  const counts = (await request(`/api/notes/${source.id}/backlink-counts`)).body.counts;
  expect(counts.unlinkedMentions).toBe(0);
});

test("linking the second point on one line preserves both other occurrences and refreshes their offsets", async () => {
  const target = await createNote("知识管理");
  const prefix = "  📝 知识管理与";
  const content = prefix + "知识管理，还有知识管理。";
  const source = await createNote("阅读路径", content);
  const path = "/api/notes/" + target.id;
  const matches = async () =>
    (await request(path + "/backlinks?mentionsOnly=1")).body.unlinkedMentions;
  const before = await matches();
  expect(before).toHaveLength(3);
  const chosen = before[1];
  expect(chosen.matchIndex).toBe(prefix.length);
  expect(chosen.snippet.slice(0, chosen.snippetOffset)).toBe(prefix.trimStart());
  const payload = {
    sourceNoteId: source.id,
    sourceVersion: chosen.sourceVersion,
    matchStart: chosen.matchIndex,
    matchEnd: chosen.matchIndex + chosen.matchText.length,
    matchText: chosen.matchText,
  };
  expect((await request(path + "/link-mention", "POST", payload)).response.status).toBe(200);
  const updated = (await request("/api/notes/" + source.id)).body.note;
  expect(updated.contentMarkdown).toBe(prefix + "[[" + target.id + "|知识管理]]，还有知识管理。");
  const remaining = await matches();
  expect(remaining).toHaveLength(2);
  expect(remaining[1].sourceVersion).toBe(updated.version);
  expect(remaining[1].matchIndex).toBe(updated.contentMarkdown.lastIndexOf("知识管理"));
  expect((await request(path + "/link-mention", "POST", payload)).body.error.code).toBe(
    "VERSION_CONFLICT",
  );
});

test("linking excludes existing destinations, reference labels and escaped openings", async () => {
  const target = await createNote("Alpha");
  const markdown = [
    "<https://abc.org/Alpha>",
    "https://abc.org/Alpha",
    "[site](https://a.test/x(y)/Alpha)",
    "[Alpha][ref]",
    "![Alpha](https://a.test/img.png)",
    "\\Alpha",
    "",
    "[ref]: https://example.org/Alpha",
    "",
    "| \u540D\u79F0 | \u8D1F\u8D23\u4EBA |",
    "| --- | --- |",
    "| Alpha | \u5C0F\u738B |",
  ].join("\r\n");
  const source = await createNote("\u6765\u6E90", markdown);
  const path = "/api/notes/" + target.id;
  const matches = (await request(path + "/backlinks")).body.unlinkedMentions;
  expect(matches).toHaveLength(1);
  expect(matches[0].matchIndex).toBe(markdown.lastIndexOf("Alpha"));
  const link = (matchStart: number) =>
    request(path + "/link-mention", "POST", {
      sourceNoteId: source.id,
      sourceVersion: source.version,
      matchStart,
      matchEnd: matchStart + 5,
      matchText: "Alpha",
    });
  for (const start of [markdown.indexOf("Alpha"), markdown.indexOf("\\Alpha") + 1]) {
    expect((await link(start)).body.error.code).toBe("MENTION_STALE");
  }
  expect((await link(matches[0].matchIndex)).response.status).toBe(200);
  const updated = (await request("/api/notes/" + source.id)).body.note;
  expect(updated.contentMarkdown).toBe(
    markdown.replace("| Alpha |", "| [[" + target.id + "\\|Alpha]] |"),
  );
  expect((await request(path + "/backlinks")).body.linkedReferences).toHaveLength(1);
});

test("graph tags group normalized labels and rank unlinked notes", async () => {
  const root = await createNote("中心", "#One #two #one");
  const best = await createNote("最佳", "#one #two");
  const other = await createNote("其他", "#two");
  await createNote("引用", `#one [[${root.id}|中心]]`);
  const path = "/api/notes/" + root.id + "/graph?";
  expect((await request(path + "tags")).body.nodes.map((n: { title: string }) => n.title)).toEqual([
    "中心",
    "#One",
    "#two",
  ]);
  expect((await request(path + "related")).body.notes.map((n: { id: string }) => n.id)).toEqual([
    best.id,
    other.id,
  ]);
  expect((await request(path + "tag=one")).body.notes).toHaveLength(2);
});

test("graph tag pages exclude trash and cap recommendations", async () => {
  const root = await createNote("分页", "#shared");
  const insert = database.query(
    "INSERT INTO notes(id,user_id,notebook_id,created_at,updated_at,deleted_at) SELECT ?, user_id,notebook_id,1,?,? FROM notes WHERE id=?",
  );
  const tag = database.query(
    "INSERT INTO note_tags SELECT id,user_id,'shared','shared',0 FROM notes WHERE id=?",
  );
  for (let i = 0; i < 102; i++) {
    const id = crypto.randomUUID();
    insert.run(id, i, i === 101 ? 1 : null, root.id);
    tag.run(id);
  }
  const path = "/api/notes/" + root.id + "/graph?";
  expect((await request(path + "depth=2")).body.nodes).toHaveLength(103);
  const first = (await request(path + "tag=shared")).body;
  expect(first.notes).toHaveLength(100);
  expect(first.nextOffset).toBe(100);
  expect(typeof first.version).toBe("string");
  const continuation = path + "tag=shared&offset=100&version=" + first.version;
  const last = (await request(continuation)).body;
  expect(last.notes).toHaveLength(1);
  expect(last.nextOffset).toBeNull();
  expect((await request(path + "related")).body.notes).toHaveLength(5);
  database.query("UPDATE notes SET deleted_at = 2 WHERE id = ?").run(first.notes[0].id);
  const stale = await request(continuation);
  expect(stale.response.status).toBe(409);
  expect(stale.body.error.code).toBe("GRAPH_TAG_CHANGED");
  const fresh = (await request(path + "tag=shared")).body;
  expect(fresh.version).not.toBe(first.version);
  expect(fresh.notes).toHaveLength(100);
  expect(fresh.notes.at(-1).id).toBe(last.notes[0].id);
  expect(fresh.nextOffset).toBeNull();
});

test("two-hop graph stops at second notes and tags and includes cross edges", async () => {
  const far = await createNote("远端", "#private");
  const c = await createNote("丙", `[[${far.id}|远端]] #extra`);
  const b = await createNote("乙", `[[${c.id}|丙]] #private`);
  const a = await createNote("甲", `[[${b.id}|乙]] #shared`);
  const d = await createNote("丁", `#Shared #private [[${c.id}|丙]]`);
  const result = await request("/api/notes/" + a.id + "/graph?depth=2");
  expect(result.response.status).toBe(200);
  expect(result.body.nodes.map((n: { id: string }) => n.id).sort()).toEqual(
    [a.id, b.id, c.id, d.id, "tag:shared", "tag:private"].sort(),
  );
  expect(result.body.edges).toHaveLength(7);
  expect(result.body.edges).toContainEqual({ source: "tag:private", target: d.id, count: 1 });
});

test("two-hop graph shares capacity across branches and retains paths under edge limits", async () => {
  const root = await createNote("中心", "#hot #rare #one #two #three #four");
  const rare = await createNote("小分支", "#rare");
  const add = database.query(
    "INSERT INTO notes(id,user_id,notebook_id,created_at,updated_at) SELECT ?,user_id,notebook_id,1,? FROM notes WHERE id=?",
  );
  const tag = database.query("INSERT INTO note_tags SELECT id,user_id,?,?,0 FROM notes WHERE id=?");
  database.transaction(() => {
    for (let i = 0; i < 1010; i++) {
      const id = crypto.randomUUID();
      add.run(id, i, root.id);
      for (const label of ["hot", "one", "two", "three", "four"]) tag.run(label, label, id);
    }
  })();
  const { body } = await request("/api/notes/" + root.id + "/graph?depth=2");
  expect(body.nodes).toHaveLength(1000);
  expect(body.edges).toHaveLength(4000);
  expect(body.truncated).toBe(true);
  expect(body.nodes.map((n: { id: string }) => n.id)).toContain(rare.id);
  expect(
    new Set(body.edges.flatMap((e: { source: string; target: string }) => [e.source, e.target]))
      .size,
  ).toBe(1000);
});

test("outgoing and incoming mentions agree on trimmed titles, emoji and Markdown exclusions", async () => {
  const targets = [
    await createNote(" 读书计划 "),
    await createNote("📚"),
    await createNote("Book"),
  ];
  const source = await createNote(
    "来源",
    "`读书计划 📚 Book` [📚](https://example.org) 读书计划 📚 BOOK",
  );
  const mentions = async (id: string) =>
    (await request("/api/notes/" + id + "/backlinks?mentionsOnly=1")).body;
  const outgoing = (await mentions(source.id)).outgoingMentions;
  expect(outgoing).toHaveLength(3);
  for (const target of targets) {
    const incoming = (await mentions(target.id)).unlinkedMentions;
    expect(incoming).toHaveLength(1);
    expect(outgoing).toContainEqual(
      expect.objectContaining({
        targetNoteId: target.id,
        matchIndex: incoming[0].matchIndex,
        matchText: incoming[0].matchText,
      }),
    );
  }
});

test("nonmatching titles do not consume the outgoing candidate budget or scan the body in SQL", async () => {
  const target = await createNote("旧标题");
  const source = await createNote("来源", "正文".repeat(50000) + "旧标题");
  database.query("UPDATE notes SET updated_at=1 WHERE id=?").run(target.id);
  const insert = database.query(
    "INSERT INTO notes(id,user_id,notebook_id,title,created_at,updated_at) SELECT ?,user_id,notebook_id,?,2,2 FROM notes WHERE id=?",
  );
  for (let i = 0; i < 150; i++) insert.run(crypto.randomUUID(), "其他" + i, source.id);
  let scans = 0;
  database.function("search_contains", (text: string, term: string) => {
    if (text.length > 100000) scans++;
    return text.includes(term) ? 1 : 0;
  });
  const result = await request("/api/notes/" + source.id + "/backlinks?mentionsOnly=1");
  expect(result.body.outgoingMentions[0].targetNoteId).toBe(target.id);
  expect(scans).toBe(0);
});

test("cached mention offsets follow edits, renames and trash across count and list reads", async () => {
  const center = await createNote("清晨日记");
  const source = await createNote("来源", "[清晨日记](https://example.org) 清晨日记");
  const path = "/api/notes/" + center.id;
  const count = async () => (await request(path + "/backlink-counts")).body.counts.unlinkedMentions;
  const list = async () => (await request(path + "/backlinks")).body.unlinkedMentions;
  expect(await count()).toBe(1);
  expect((await list())[0].matchIndex).toBe(source.contentMarkdown.lastIndexOf("清晨日记"));
  const text = "清晨日记 晚间日记 清晨日记";
  expect(
    (await request("/api/notes/" + source.id, "PATCH", { version: 1, contentMarkdown: text }))
      .response.status,
  ).toBe(200);
  expect(await count()).toBe(2);
  expect((await list()).map((m: { matchIndex: number }) => m.matchIndex)).toEqual([0, 10]);
  await request(path, "PATCH", { version: 1, title: "晚间日记" });
  expect((await list())[0].matchIndex).toBe(5);
  await request("/api/notes/" + source.id, "PATCH", { version: 2, deleted: true });
  expect(await count()).toBe(0);
});

test("outgoing lookup checks complete titles and all occurrences of the rarest pair", async () => {
  const a = await createNote("项目记录121");
  const b = await createNote("项目记录123");
  await createNote("项目记录122");
  const root = await createNote("中心", "项目记录121 项目记录123 22 12 21 23");
  const page = await request("/api/notes/" + root.id + "/backlinks?mentionsOnly=1");
  expect(
    page.body.outgoingMentions.map((m: { targetNoteId: string }) => m.targetNoteId).sort(),
  ).toEqual([a.id, b.id].sort());
});

test("dense tag branches retain a rare branch and a path for each displayed node", async () => {
  const root = await createNote("中心", "#popular #common #rare");
  const rare = await createNote("少数", "#rare");
  const insert = database.query(
    "INSERT INTO notes(id,user_id,notebook_id,title,created_at,updated_at) SELECT ?,user_id,notebook_id,'共享',1,? FROM notes WHERE id=?",
  );
  const tags = database.query(
    "INSERT INTO note_tags SELECT ?,user_id,tag_normalized,tag,position FROM note_tags WHERE note_id=? AND position<2",
  );
  database.transaction(() => {
    for (let i = 0; i < 1100; i++) {
      const id = crypto.randomUUID();
      insert.run(id, i, root.id);
      tags.run(id, root.id);
    }
  })();
  const page = (await request("/api/notes/" + root.id + "/graph?depth=2")).body;
  const ids = new Set(page.nodes.map((node: { id: string }) => node.id));
  expect(ids.size).toBe(1000);
  expect(ids.has(rare.id)).toBe(true);
  const connected = new Set(
    page.edges.flatMap((e: { source: string; target: string }) => [e.source, e.target]),
  );
  expect(connected).toEqual(ids);
});
