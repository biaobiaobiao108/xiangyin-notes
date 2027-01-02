import { fillCounts } from "../server/word-count";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, readdir, rm, truncate, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  applyMigrations,
  CURRENT_SCHEMA_VERSION,
  openDatabase,
  reclaimDatabaseSpace,
  type SqliteDatabase,
} from "../server/db";
import { LOGIN_ADDRESS_MAX_FAILURES, NOTE_BODY_MAX_BYTES } from "../server/core";
import { handleRequest } from "../server/index";
import {
  cleanupOrphanAssetFiles,
  IMAGE_UPLOAD_MAX_BODY_BYTES,
  ORPHAN_ASSET_TTL_SECONDS,
  removeAssetFiles,
  retryPendingAssetDeletions,
  waitForOrphanAssetCleanup,
} from "../server/routes/assets";
import { IMPORT_RATE_LIMIT_MAX_REQUESTS } from "../server/routes/import";
import { loginClientKey, recordFailedLogin } from "../server/routes/auth";
import { createNote } from "../server/routes/notes";
import { SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS } from "../server/semantic-rate-limit";

let database: SqliteDatabase;
let assetRoot: string;
let staticRoot: string;
let clientAddress: string;
const environment: Record<string, string | undefined> = {
  XIANGYING_USERNAME: "owner",
  XIANGYING_PASSWORD: "a long passphrase 1234",
};
const ONE_PIXEL_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  ),
  (character) => character.charCodeAt(0),
);

function imageForm(name = "cat.png", bytes = ONE_PIXEL_PNG, mimeType = "image/png") {
  const formData = new FormData();
  formData.append("file", new File([bytes], name, { type: mimeType }));
  return formData;
}

beforeEach(async () => {
  database = await openDatabase(":memory:");
  await applyMigrations(database);
  assetRoot = join(tmpdir(), `xiangying-notes-assets-${crypto.randomUUID()}`);
  staticRoot = join(tmpdir(), `xiangying-notes-static-${crypto.randomUUID()}`);
  await mkdir(staticRoot, { recursive: true });
  clientAddress = `test-${crypto.randomUUID()}`;
});

afterEach(async () => {
  await waitForOrphanAssetCleanup(database);
  database.close();
  await rm(assetRoot, { recursive: true, force: true });
  await rm(staticRoot, { recursive: true, force: true });
});

async function emptyTrash(cookie?: string) {
  const snapshot = await request("/api/trash", {}, cookie);
  return request(
    "/api/trash",
    { method: "DELETE", headers: { "X-Trash-Revision": snapshot.body?.revision } },
    cookie,
  );
}

async function request(
  path: string,
  init: RequestInit = {},
  cookie?: string,
  targetEnvironment = environment,
  origin = "http://xiangying.test",
  targetClientRoot = "dist/client",
) {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) headers.set("Origin", origin);
  if (cookie) headers.set("Cookie", cookie);
  const response = await handleRequest(new Request(`${origin}${path}`, { ...init, headers }), {
    database,
    environment: targetEnvironment,
    clientRoot: targetClientRoot,
    assetRoot,
    clientAddress,
  });
  const body = (await response.json().catch(() => null)) as Record<string, any> | null;
  return { response, body, cookie: response.headers.get("Set-Cookie")?.split(";", 1)[0] };
}

for (const { endpoint, collection, field } of [
  { endpoint: "/api/import", collection: "/api/notes", field: "note" },
  { endpoint: "/api/memos/import", collection: "/api/memos", field: "memo" },
]) {
  test(`${endpoint} replays the original request after editing or deleting its result`, async () => {
    const token = "shortcut-api-token-1234567890abc";
    const importEnvironment = { ...environment, XIANGYING_API_TOKEN: token };
    const { cookie } = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    });
    const importContent = (body: string) =>
      request(
        endpoint,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "text/markdown",
            "Idempotency-Key": "shortcut-retry",
          },
          body,
        },
        undefined,
        importEnvironment,
      );
    const original = "原始导入正文";
    const results = await Promise.all([importContent(original), importContent(original)]);
    expect(results.map(({ response }) => response.status).sort()).toEqual([200, 201]);
    const saved = results[0].body?.[field];
    expect(results[1].body?.[field].id).toBe(saved.id);
    const path = `${collection}/${saved.id}`;
    const change = (method: string, body: Record<string, unknown>) =>
      request(path, { method, body: JSON.stringify(body) }, cookie);
    const editedMarkdown = "导入后修改的正文";
    const edited = await change("PATCH", {
      version: saved.version,
      contentMarkdown: editedMarkdown,
    });
    expect(edited.response.status).toBe(200);
    const replay = await importContent(original);
    expect(replay.response.status).toBe(200);
    expect(replay.response.headers.get("Idempotent-Replayed")).toBe("true");
    expect(replay.body?.[field]).toMatchObject({
      id: saved.id,
      version: edited.body?.[field].version,
    });
    if (field === "memo") expect(replay.body?.memo.contentMarkdown).toBe(editedMarkdown);
    expect((await importContent(editedMarkdown)).body?.error.code).toBe("IDEMPOTENCY_CONFLICT");

    let version = edited.body?.[field].version;
    if (field === "note") {
      const trashed = await change("PATCH", { version, deleted: true });
      expect(trashed.response.status).toBe(200);
      version = trashed.body?.note.version;
    }
    expect((await change("DELETE", { version })).response.status).toBe(200);
    if (field === "note") {
      const reuse = await request(
        collection,
        { method: "POST", body: JSON.stringify({ id: saved.id }) },
        cookie,
      );
      expect(reuse.response.status).toBe(409);
      expect(reuse.body?.error.code).toBe("NOTE_EXISTS");
    }
    const gone = await importContent(original);
    expect(gone.response.status).toBe(410);
    expect(gone.response.headers.get("Idempotent-Replayed")).toBe("true");
    expect(gone.body?.error.code).toBe("IMPORTED_RESOURCE_DELETED");
    expect(
      database
        .query(`SELECT id FROM ${field === "note" ? "notes" : "memos"} WHERE id = ?`)
        .get(saved.id),
    ).toBeNull();
  });
}

describe("Bun Server API", () => {
  test("workbench tracks committed body changes", async () => {
    const { cookie } = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    });
    const get = async () => (await request("/api/notes/overview?timeZone=UTC", {}, cookie)).body!;
    const base = await get();
    expect(base.days).toHaveLength(30);
    expect(base.days[28].delta).toBeNull();
    expect(base.days[29].delta).toBe(0);
    const save = async (path: string, method: string, payload: unknown) =>
      request("/api/notes" + path, { method, body: JSON.stringify(payload) }, cookie);
    const id = (await save("", "POST", { title: "测试", contentMarkdown: "甲乙" })).body!.note.id;
    expect(await get()).toMatchObject({ words: base.words + 2 });
    await save("/" + id, "PATCH", { version: 1, contentMarkdown: "甲乙丙" });
    expect(
      (await save("/" + id, "PATCH", { version: 1, contentMarkdown: "旧" })).response.status,
    ).toBe(409);
    expect((await get()).days[29].delta).toBe(3);
    await save("/batch", "PATCH", { notes: [{ id, version: 2 }] });
    expect((await get()).days[29].delta).toBe(0);
    await save("/batch", "PATCH", { deleted: false, notes: [{ id, version: 3 }] });
    expect((await get()).days[29].delta).toBe(3);
  });

  test("workbench progress is private and retry resumes an interrupted backfill", async () => {
    const path = "/api/notes/word-progress";
    expect((await request(path, { method: "POST" })).response.status).toBe(401);
    const { cookie } = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    });
    const get = async () => (await request(path, {}, cookie)).body;
    const initial = await get();
    database.exec("UPDATE notes SET word_count=NULL");
    expect(await get()).toEqual({ notes: 1, words: 0, counted: 0, failed: true });
    expect((await request(path, { method: "POST" }, cookie)).body).toMatchObject({ failed: false });
    await fillCounts(database);
    expect(await get()).toEqual(initial);
  });

  test("workbench summaries preserve order and review rotates anniversary first", async () => {
    const { cookie } = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    });
    const review = (offset = 0) =>
      request("/api/notes/review?timeZone=UTC&offset=" + offset, {}, cookie);
    expect((await review()).body?.note).toBeNull();
    const ids: string[] = [];
    const anniversary = new Date();
    anniversary.setUTCFullYear(anniversary.getUTCFullYear() - 4);
    for (const [i, title] of ["往年", "较早", "已删除", "未命名笔记", "新建"].entries()) {
      const { body } = await request(
        "/api/notes",
        { method: "POST", body: JSON.stringify({ title }) },
        cookie,
      );
      ids.push(body!.note.id);
      database
        .query("UPDATE notes SET created_at=?,deleted_at=? WHERE id=?")
        .run(
          Math.floor((i === 0 ? anniversary.getTime() : Date.now()) / 1000) -
            (i === 0 || i === 4 ? 0 : 45 * 86400),
          i === 2 ? 1 : null,
          body!.note.id,
        );
    }
    expect((await review()).body).toMatchObject({ total: 2, note: { id: ids[0] } });
    expect((await review(1)).body?.note.id).toBe(ids[1]);
    expect((await review(2)).body?.note.id).toBe(ids[0]);
    database.query("UPDATE notes SET deleted_at=1 WHERE id=?").run(ids[0]!);
    expect((await review()).body).toMatchObject({ total: 1, note: { id: ids[1] } });
    database.query("UPDATE notes SET deleted_at=NULL WHERE id=?").run(ids[0]!);
    expect((await review()).body).toMatchObject({ total: 2, note: { id: ids[0] } });
    const summaries = (values: unknown[]) =>
      request(
        "/api/notes/summaries",
        { method: "POST", body: JSON.stringify({ ids: values }) },
        cookie,
      );
    const result = await summaries([ids[1], ids[2], ids[0], ids[1], crypto.randomUUID()]);
    expect(result.body?.notes.map((n: { id: string }) => n.id)).toEqual([ids[1], ids[0]]);
    expect(result.body?.notes[0].contentMarkdown).toBeUndefined();
    expect((await summaries(Array(31).fill(ids[0]))).response.status).toBe(400);
  });

  test("activity and creation filters share local day boundaries and exclude trash", async () => {
    const { cookie } = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    });
    const fresh = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "今天" }) },
      cookie,
    );
    const timestamp = fresh.body!.note.createdAt * 1000;
    expect(Math.abs(timestamp - Date.now())).toBeLessThan(60000);
    const recent = await request(
      "/api/notes/activity?timeZone=UTC&from=" + timestamp + "&to=" + (timestamp + 1000),
      {},
      cookie,
    );
    expect(recent.body?.days[0].count).toBeGreaterThan(0);
    const from = Date.parse("2025-02-01T00:00:00+08:00"),
      to = from + 86400000;
    for (const [i, time] of [from - 1, from, to - 1, to, from].entries()) {
      const result = await request(
        "/api/notes",
        { method: "POST", body: JSON.stringify({ title: "测试" + i }) },
        cookie,
      );
      database
        .query("UPDATE notes SET created_at=?,deleted_at=? WHERE id=?")
        .run(Math.floor(time / 1000), i === 4 ? to / 1000 : null, result.body!.note.id);
    }
    const path = "/api/notes/activity?timeZone=Asia%2FShanghai&from=" + from + "&to=" + to;
    expect((await request(path, {}, cookie)).body?.days).toEqual([
      { date: "2025-02-01", count: 2 },
    ]);
    const list = await request(
      "/api/notes?sort=created&createdFrom=" + from + "&createdTo=" + to,
      {},
      cookie,
    );
    expect(list.body?.notes.map((n: { title: string }) => n.title)).toEqual(["测试2", "测试1"]);
    expect((await request("/api/notes?createdTo=42", {}, cookie)).response.status).toBe(400);
    expect(
      (await request(path.replace("Asia%2FShanghai", "wrong"), {}, cookie)).response.status,
    ).toBe(400);
  });

  test("rejects invalid create payloads without writing a default note", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const count = database.query("SELECT COUNT(*) FROM notes");
    const before = count.get();
    for (const payload of [[], "text", true, 42, { notebookId: 42 }, { notebookId: null }]) {
      const result = await request(
        "/api/notes",
        { method: "POST", body: JSON.stringify(payload) },
        login.cookie,
      );
      expect(result.response.status).toBe(400);
      expect(result.body?.error.code).toBe("INVALID_NOTE");
    }
    expect(count.get()).toEqual(before);
  });

  test("requires a session for library exports and allows authenticated download", async () => {
    const unauthorized = await request("/api/export/library");
    expect(unauthorized.response.status).toBe(401);
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const check = await request("/api/export/library", { method: "HEAD" }, login.cookie);
    expect(check.response.status).toBe(200);
    expect(check.response.headers.get("X-Xiangyin-Export-Estimate")).toMatch(/^\d+$/);
    const download = await handleRequest(
      new Request("http://xiangying.test/api/export/library?browser=1", {
        headers: { Cookie: login.cookie! },
      }),
      { database, environment, assetRoot, clientAddress },
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Type")).toBe("application/zip");
    expect(download.headers.get("Content-Disposition")).toMatch(/^attachment; filename=/);
    expect(download.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(download.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    expect((await download.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  test("returns a frameable browser error when the final library export check fails", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const user = database
      .query<{ id: string }, [string]>("SELECT id FROM users WHERE username = ?")
      .get("owner")!;
    const inbox = database
      .query<{ id: string }, [string]>(
        "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1",
      )
      .get(user.id)!;
    const noteId = createNote(database, user.id, inbox.id, "导出", "");
    const assetId = crypto.randomUUID();
    const storagePath = `${user.id}/${assetId}.png`;
    await mkdir(join(assetRoot, user.id), { recursive: true });
    const assetPath = join(assetRoot, storagePath);
    await Bun.write(assetPath, "x");
    await truncate(assetPath, 0xffffffff);
    database
      .query(
        "INSERT INTO image_assets (id,user_id,note_id,storage_path,original_name,mime_type,byte_size,width,height,created_at) VALUES (?,?,?,?,?,'image/png',1,1,1,1)",
      )
      .run(assetId, user.id, noteId, storagePath, "x.png");
    database
      .query("UPDATE notes SET content_markdown = ? WHERE id = ?")
      .run(`![x](/api/assets/${assetId})`, noteId);

    const response = await handleRequest(
      new Request("http://xiangying.test/api/export/library?browser=1", {
        headers: { Cookie: login.cookie! },
      }),
      { database, environment, assetRoot, clientAddress },
    );
    expect(response.status).toBe(413);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    expect(await response.text()).toContain('data-export-error="EXPORT_TOO_LARGE"');
  });
  test("lists open and completed Markdown tasks with note and notebook context", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "任务汇总测试" }) },
      login.cookie,
    );
    const notebook = notebookResponse.body?.notebook;
    const noteResponse = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "测试任务笔记",
          notebookId: notebook.id,
          contentMarkdown: "- [ ] 未完成\n- [x] 已完成",
        }),
      },
      login.cookie,
    );

    const open = await request(`/api/tasks?notebookId=${notebook.id}`, {}, login.cookie);
    expect(open.body?.total).toBe(1);
    expect(open.body?.tasks[0]).toMatchObject({
      noteId: noteResponse.body?.note.id,
      noteTitle: "测试任务笔记",
      notebookId: notebook.id,
      notebookName: "任务汇总测试",
      text: "未完成",
      done: false,
      ordinal: 0,
      depth: 0,
    });

    const done = await request("/api/tasks?status=done", {}, login.cookie);
    expect(done.body?.tasks).toMatchObject([{ text: "已完成", done: true, ordinal: 1 }]);
    const firstPage = await request(
      `/api/tasks?status=all&limit=1&notebookId=${notebook.id}`,
      {},
      login.cookie,
    );
    expect(firstPage.body?.total).toBe(2);
    expect(firstPage.body?.tasks).toMatchObject([{ text: "未完成", depth: 0 }]);
    const cursor = firstPage.body?.nextCursor;
    expect(typeof cursor).toBe("string");
    if (typeof cursor !== "string") throw new Error("first task page should have a cursor");
    const secondPage = await request(
      `/api/tasks?status=all&limit=1&notebookId=${notebook.id}&cursor=${encodeURIComponent(cursor)}`,
      {},
      login.cookie,
    );
    expect(secondPage.body?.tasks).toMatchObject([{ text: "已完成", depth: 0 }]);
    expect(secondPage.body?.nextCursor).toBeNull();
    expect(secondPage.body?.total).toBeUndefined();

    const trashed = await request(
      `/api/notes/${noteResponse.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: noteResponse.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    expect(trashed.response.status).toBe(200);
    expect((await request("/api/tasks?status=all", {}, login.cookie)).body?.total).toBe(0);
    const restored = await request(
      `/api/notes/${noteResponse.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: trashed.body?.note.version, deleted: false }),
      },
      login.cookie,
    );
    expect(restored.response.status).toBe(200);
    expect((await request("/api/tasks?status=all", {}, login.cookie)).body?.total).toBe(2);
  });

  test("synchronizes task indexes across batch trash, restore, and notebook deletion", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "任务索引生命周期" }) },
      login.cookie,
    );
    const notebookId = notebookResponse.body?.notebook.id as string;
    const noteResponse = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "任务索引生命周期笔记",
          notebookId,
          contentMarkdown: "- [ ] 未完成\n- [x] 已完成",
        }),
      },
      login.cookie,
    );
    const noteId = noteResponse.body?.note.id as string;
    const tasksForNotebook = () =>
      request(`/api/tasks?status=all&notebookId=${notebookId}`, {}, login.cookie);

    const batchTrashed = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({ notes: [{ id: noteId, version: 1 }] }),
      },
      login.cookie,
    );
    expect(batchTrashed.response.status).toBe(200);
    expect((await tasksForNotebook()).body).toMatchObject({ total: 0, tasks: [] });
    expect(
      database.query("SELECT COUNT(*) AS count FROM note_tasks WHERE note_id = ?").get(noteId),
    ).toEqual({ count: 0 });

    const batchRestored = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({ deleted: false, notes: [{ id: noteId, version: 2 }] }),
      },
      login.cookie,
    );
    expect(batchRestored.response.status).toBe(200);
    expect((await tasksForNotebook()).body?.total).toBe(2);

    const singlyTrashed = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 3, deleted: true }),
      },
      login.cookie,
    );
    expect(singlyTrashed.response.status).toBe(200);
    expect((await tasksForNotebook()).body?.total).toBe(0);
    const restoredInBatch = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          deleted: false,
          notes: [{ id: noteId, version: singlyTrashed.body?.note.version }],
        }),
      },
      login.cookie,
    );
    expect(restoredInBatch.response.status).toBe(200);
    expect((await tasksForNotebook()).body?.total).toBe(2);

    const inboxResponse = await request("/api/notebooks", {}, login.cookie);
    const inboxId = inboxResponse.body?.notebooks.find(
      (item: { isSystem: boolean }) => item.isSystem,
    )?.id as string;
    const deletedNotebook = await request(
      `/api/notebooks/${notebookId}`,
      {
        method: "DELETE",
        body: JSON.stringify({ expectedNoteCount: 1, trackedNoteIds: [noteId] }),
      },
      login.cookie,
    );
    expect(deletedNotebook.response.status).toBe(200);
    const previousVersion = 5;
    expect(deletedNotebook.body).toMatchObject({
      ok: true,
      movedCount: 1,
      movedNotes: [{ id: noteId, previousVersion, version: previousVersion + 1 }],
    });
    expect(
      database.query("SELECT notebook_id FROM note_tasks WHERE note_id = ?").get(noteId),
    ).toEqual({ notebook_id: inboxId });
    expect(
      (await request(`/api/tasks?status=all&notebookId=${inboxId}`, {}, login.cookie)).body?.total,
    ).toBe(2);
  });

  test("cleans task counts when permanently deleting indexed trashed notes", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "永久删除任务计数" }) },
      login.cookie,
    );
    const notebookId = notebookResponse.body?.notebook.id as string;
    const ownerId = login.body?.user.id as string;
    const createTaskNote = async (title: string) => {
      const result = await request(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({
            title,
            notebookId,
            contentMarkdown: "- [ ] 永久删除任务",
          }),
        },
        login.cookie,
      );
      return result.body?.note as { id: string };
    };
    const first = await createTaskNote("批量永久删除一");
    const second = await createTaskNote("批量永久删除二");
    const third = await createTaskNote("单篇永久删除");
    const fourth = await createTaskNote("清空回收站");

    // Model a version 4 database where bulk trash left the derived task rows behind.
    database
      .query("UPDATE notes SET deleted_at = 1, version = 2 WHERE id IN (?, ?, ?, ?)")
      .run(first.id, second.id, third.id, fourth.id);
    expect(
      database
        .query("SELECT task_count FROM note_task_counts WHERE user_id = ? AND notebook_id = ?")
        .get(ownerId, notebookId),
    ).toEqual({ task_count: 4 });

    const batchDeleted = await request(
      "/api/notes/batch",
      {
        method: "DELETE",
        body: JSON.stringify({
          notes: [
            { id: first.id, version: 2 },
            { id: second.id, version: 2 },
          ],
        }),
      },
      login.cookie,
    );
    expect(batchDeleted.response.status).toBe(200);
    expect(
      database
        .query("SELECT task_count FROM note_task_counts WHERE user_id = ? AND notebook_id = ?")
        .get(ownerId, notebookId),
    ).toEqual({ task_count: 2 });

    const singleDeleted = await request(
      `/api/notes/${third.id}`,
      { method: "DELETE", body: JSON.stringify({ version: 2 }) },
      login.cookie,
    );
    expect(singleDeleted.response.status).toBe(200);
    expect(
      database
        .query("SELECT task_count FROM note_task_counts WHERE user_id = ? AND notebook_id = ?")
        .get(ownerId, notebookId),
    ).toEqual({ task_count: 1 });

    const emptied = await emptyTrash(login.cookie);
    expect(emptied.response.status).toBe(200);
    for (const note of [first, second, third, fourth]) {
      const reused = await request(
        "/api/notes",
        { method: "POST", body: JSON.stringify({ id: note.id.toUpperCase() }) },
        login.cookie,
      );
      expect(reused.response.status).toBe(409);
      expect(reused.body?.error.code).toBe("NOTE_EXISTS");
      const stale = await request(
        "/api/notes/" + note.id,
        { method: "PATCH", body: JSON.stringify({ version: 1, contentMarkdown: "旧正文" }) },
        login.cookie,
      );
      expect(stale.response.status).toBe(404);
    }
    expect(
      database
        .query("SELECT task_count FROM note_task_counts WHERE user_id = ? AND notebook_id = ?")
        .get(ownerId, notebookId),
    ).toBeNull();
    expect(
      database.query("SELECT COUNT(*) AS count FROM note_tasks WHERE user_id = ?").get(ownerId),
    ).toEqual({ count: 0 });
  });

  test("sorts task note groups by note creation time and keeps that order across edits and pages", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "任务顺序稳定性测试" }) },
      login.cookie,
    );
    const notebookId = notebookResponse.body?.notebook.id as string;
    const createTaskNote = async (title: string, task: string) => {
      const response = await request(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({
            title,
            notebookId,
            contentMarkdown: `- [ ] ${task}`,
          }),
        },
        login.cookie,
      );
      return response.body?.note;
    };
    const olderNote = await createTaskNote("较早的任务笔记", "原任务");
    const newerNote = await createTaskNote("较新的任务笔记", "另一项任务");
    const newestNote = await createTaskNote("最新的任务笔记", "最新任务");
    for (const [note, createdAt] of [
      [olderNote, 100] as const,
      [newerNote, 200] as const,
      [newestNote, 300] as const,
    ]) {
      database.query("UPDATE notes SET created_at = ? WHERE id = ?").run(createdAt, note.id);
      database
        .query("UPDATE note_tasks SET sort_created_at = ? WHERE note_id = ?")
        .run(-createdAt, note.id);
    }

    const listGroupIds = async () => {
      const response = await request("/api/tasks?status=all", {}, login.cookie);
      const tasks = response.body?.tasks as Array<{ noteId: string }>;
      return [...new Set(tasks.map((task) => task.noteId))];
    };
    const initialOrder = await listGroupIds();
    expect(initialOrder).toEqual([newestNote.id, newerNote.id, olderNote.id]);

    const edited = await request(
      `/api/notes/${olderNote.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: olderNote.version,
          title: olderNote.title,
          contentMarkdown: "- [ ] 原任务\n- [ ] 新增任务",
          notebookId,
        }),
      },
      login.cookie,
    );
    expect(edited.response.status).toBe(200);
    expect(await listGroupIds()).toEqual(initialOrder);

    const renamed = await request(
      `/api/notes/${olderNote.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: edited.body?.note.version, title: "重命名的任务笔记" }),
      },
      login.cookie,
    );
    expect(renamed.response.status).toBe(200);
    expect(await listGroupIds()).toEqual(initialOrder);

    const toggled = await request(
      "/api/tasks/toggle",
      {
        method: "POST",
        body: JSON.stringify({
          noteId: olderNote.id,
          version: renamed.body?.note.version,
          ordinal: 0,
          text: "原任务",
          completed: false,
        }),
      },
      login.cookie,
    );
    expect(toggled.response.status).toBe(200);
    expect(await listGroupIds()).toEqual(initialOrder);

    const firstPage = await request("/api/tasks?status=all&limit=2", {}, login.cookie);
    expect((firstPage.body?.tasks as Array<{ noteId: string }>).map((task) => task.noteId)).toEqual(
      [newestNote.id, newerNote.id],
    );
    const cursor = firstPage.body?.nextCursor;
    expect(typeof cursor).toBe("string");
    if (typeof cursor !== "string") throw new Error("first task page should have a cursor");
    const secondPage = await request(
      `/api/tasks?status=all&limit=2&cursor=${encodeURIComponent(cursor)}`,
      {},
      login.cookie,
    );
    expect(
      (secondPage.body?.tasks as Array<{ noteId: string }>).map((task) => task.noteId),
    ).toEqual([olderNote.id, olderNote.id]);
    expect(secondPage.body?.nextCursor).toBeNull();

    const updatedTasks = (await request("/api/tasks?status=all", {}, login.cookie)).body
      ?.tasks as Array<{
      noteId: string;
      done: boolean;
      text: string;
    }>;
    expect(updatedTasks.filter((task) => task.noteId === olderNote.id)).toMatchObject([
      { text: "原任务", done: true },
      { text: "新增任务", done: false },
    ]);
  });

  test("toggles Chinese inline formatting using the text returned by the task list", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const markdown = "- [ ] 这_重点_内容**“确认”**完成";
    const created = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ contentMarkdown: markdown }) },
      login.cookie,
    );
    expect(created.response.status).toBe(201);
    const [task] = (await request("/api/tasks", {}, login.cookie)).body?.tasks;
    expect(task.text).toBe("这重点内容“确认”完成");
    const toggled = await request(
      "/api/tasks/toggle",
      {
        method: "POST",
        body: JSON.stringify({ ...task, completed: task.done }),
      },
      login.cookie,
    );
    expect(toggled.response.status).toBe(200);
    expect(toggled.body?.note.contentMarkdown).toBe(markdown.replace("[ ]", "[x]"));
  });

  test("toggles one exact nested task marker and enforces the note version", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "任务切换测试" }) },
      login.cookie,
    );
    const noteResponse = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "重复与嵌套任务",
          notebookId: notebookResponse.body?.notebook.id,
          contentMarkdown: "- [ ] 重复\n  - [x] 子项\n- [ ] 重复",
        }),
      },
      login.cookie,
    );
    const note = noteResponse.body?.note;
    const tasks = (await request("/api/tasks?status=all", {}, login.cookie)).body?.tasks;
    expect(tasks).toHaveLength(3);
    expect(tasks.map((task: { depth: number }) => task.depth)).toEqual([0, 1, 0]);

    const toggled = await request(
      "/api/tasks/toggle",
      {
        method: "POST",
        body: JSON.stringify({
          noteId: note.id,
          version: note.version,
          ordinal: 1,
          text: "子项",
          completed: true,
        }),
      },
      login.cookie,
    );
    expect(toggled.response.status).toBe(200);
    expect(toggled.body?.note.contentMarkdown).toBe("- [ ] 重复\n  - [ ] 子项\n- [ ] 重复");
    expect(toggled.body?.note.version).toBe(note.version + 1);

    const stale = await request(
      "/api/tasks/toggle",
      {
        method: "POST",
        body: JSON.stringify({
          noteId: note.id,
          version: note.version,
          ordinal: 0,
          text: "重复",
          completed: false,
        }),
      },
      login.cookie,
    );
    expect(stale.response.status).toBe(409);
    expect(stale.body?.error.code).toBe("VERSION_CONFLICT");

    const updatedTasks = (await request("/api/tasks?status=all", {}, login.cookie)).body?.tasks;
    expect(updatedTasks.map((task: { done: boolean }) => task.done)).toEqual([false, false, false]);
    expect((await request("/api/tasks?status=open", {}, login.cookie)).body?.total).toBe(3);
    expect((await request("/api/tasks?status=done", {}, login.cookie)).body?.total).toBe(0);
  });

  test("toggles a long Unicode task nested on the same line as its parent", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "长任务切换测试" }) },
      login.cookie,
    );
    const text = "任务".repeat(11000);
    const noteResponse = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "长任务",
          notebookId: notebookResponse.body?.notebook.id,
          contentMarkdown: `- > - [ ] ${text}\r- [ ] 另一项`,
        }),
      },
      login.cookie,
    );
    const note = noteResponse.body?.note;
    const { body } = await request("/api/tasks?status=all", {}, login.cookie);
    const task = body?.tasks[0];
    expect(task).toMatchObject({ noteId: note.id, ordinal: 0, text, done: false });
    const response = await request(
      "/api/tasks/toggle",
      {
        method: "POST",
        body: JSON.stringify({
          noteId: task.noteId,
          version: task.version,
          ordinal: task.ordinal,
          text: task.text,
          completed: task.done,
        }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    expect(response.body?.note.contentMarkdown).toBe(`- > - [x] ${text}\r- [ ] 另一项`);
  });

  test("retries asset file deletions that failed after their database rows were removed", async () => {
    const warningSpy = spyOn(console, "warn").mockImplementation(() => undefined);
    const storagePath = "blocked/retry.png";
    const targetPath = join(assetRoot, storagePath);
    await mkdir(assetRoot, { recursive: true });
    await mkdir(targetPath, { recursive: true });
    await Bun.write(join(targetPath, "nested"), "keep directory non-empty");

    try {
      await removeAssetFiles(assetRoot, [storagePath]);
      const queueRoot = join(assetRoot, ".pending-delete");
      expect((await readdir(queueRoot)).length).toBe(1);

      await rm(targetPath, { recursive: true });
      await Bun.write(targetPath, "retry me");
      await retryPendingAssetDeletions(assetRoot);

      expect(await Bun.file(targetPath).exists()).toBe(false);
      expect(await readdir(queueRoot)).toEqual([]);
    } finally {
      warningSpy.mockRestore();
    }
  });

  test("serves the minimal install service worker without immutable caching", async () => {
    await Bun.write(join(staticRoot, "sw.js"), await Bun.file("app/sw.js").text());
    for (const NODE_ENV of ["development", "production"]) {
      const response = await handleRequest(new Request("http://xiangying.test/sw.js"), {
        database,
        environment: { ...environment, NODE_ENV },
        clientRoot: staticRoot,
        assetRoot,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("javascript");
      expect(response.headers.get("Cache-Control")).toBe("no-cache");
      expect(await response.text()).toContain("fetch(event.request)");
    }
  });

  test("automatically initializes a fresh database and does not rerun the baseline", async () => {
    const fresh = await openDatabase(":memory:");
    expect(fresh.query("PRAGMA user_version").get()).toEqual({
      user_version: CURRENT_SCHEMA_VERSION,
    });
    expect(
      fresh.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get(),
    ).toBeDefined();
    fresh.close();

    const databasePath = join(tmpdir(), `xiangying-notes-migration-${crypto.randomUUID()}.sqlite`);
    const initialized = await openDatabase(databasePath);
    initialized.close();

    const reopened = await openDatabase(databasePath);
    expect(reopened.query("PRAGMA user_version").get()).toEqual({
      user_version: CURRENT_SCHEMA_VERSION,
    });
    reopened.close();
    await Promise.all([
      rm(databasePath, { force: true }),
      rm(`${databasePath}-wal`, { force: true }),
      rm(`${databasePath}-shm`, { force: true }),
    ]);
  });

  test("applies SQLite migrations idempotently and reports health", async () => {
    await applyMigrations(database);
    expect(database.query("PRAGMA user_version").get()).toEqual({
      user_version: CURRENT_SCHEMA_VERSION,
    });
    expect(
      database
        .query("SELECT name FROM sqlite_master WHERE name = 'shares' OR name LIKE 'idx_shares_%'")
        .all(),
    ).toEqual([]);
    expect(
      database
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sync_%'")
        .all(),
    ).toEqual([]);

    const health = await request("/api/health");
    expect(health.response.status).toBe(200);
    expect(health.response.headers.get("Cache-Control")).toBe("no-store");
    expect(health.body).toEqual({
      status: "ok",
      database: "ok",
      schemaVersion: CURRENT_SCHEMA_VERSION,
    });
  });

  test("does not expose removed offline sync endpoints", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect((await request("/api/sync/pull?cursor=0", {}, login.cookie)).response.status).toBe(404);
    expect(
      (
        await request(
          "/api/sync/push",
          { method: "POST", body: JSON.stringify({ mutations: [] }) },
          login.cookie,
        )
      ).response.status,
    ).toBe(404);
  });

  test("imports JSON and raw Markdown through a Bearer token into the inbox", async () => {
    const apiToken = "shortcut-api-token-1234567890abc";
    const apiEnvironment = { ...environment, XIANGYING_API_TOKEN: apiToken };

    const unconfigured = await request("/api/import", { method: "POST", body: "内容" });
    expect(unconfigured.response.status).toBe(503);
    expect(unconfigured.body?.error.code).toBe("API_AUTH_NOT_CONFIGURED");

    const invalidToken = await request(
      "/api/import",
      {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token", "Content-Type": "text/markdown" },
        body: "内容",
      },
      undefined,
      apiEnvironment,
    );
    expect(invalidToken.response.status).toBe(401);
    expect(invalidToken.body?.error.code).toBe("INVALID_API_TOKEN");
    expect(invalidToken.response.headers.get("WWW-Authenticate")).toContain("Bearer");

    const login = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
      },
      undefined,
      apiEnvironment,
    );
    const cookieOnly = await request(
      "/api/import",
      { method: "POST", body: "内容" },
      login.cookie,
      apiEnvironment,
    );
    expect(cookieOnly.response.status).toBe(401);

    const markdown = "# 今日记录\n\n正文 #快捷导入\n\n[链接](https://example.com)";
    const imported = await request(
      "/api/import",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({ contentMarkdown: markdown }),
      },
      undefined,
      apiEnvironment,
      "https://notes.example.com",
    );
    expect(imported.response.status).toBe(201);
    expect(imported.body?.ok).toBe(true);
    expect(imported.body?.note).not.toHaveProperty("contentMarkdown");
    expect(imported.body?.note.title).toMatch(/^快捷导入 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);
    expect(imported.body?.note.notebookName).toBe("收件箱");
    // 幂等导入的 ID 也必须是 UUID，与 POST /api/notes 的校验保持同一契约。
    expect(imported.body?.note.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );

    const importedNote = database
      .query("SELECT id, title, content_markdown, notebook_id FROM notes WHERE id = ?")
      .get(imported.body?.note.id) as {
      id: string;
      title: string;
      content_markdown: string;
      notebook_id: string;
    };
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(login.body?.user?.id ?? "") as { id: string } | null;
    expect(importedNote.content_markdown).toBe(markdown);
    expect(importedNote.notebook_id).toBe(inbox?.id ?? "");

    const rawMarkdown = "![远程图片](https://example.com/image.png)\n\n来自原始 Markdown";
    const raw = await request(
      "/api/import",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "text/markdown",
          "Idempotency-Key": "shortcut-retry-1",
        },
        body: rawMarkdown,
      },
      undefined,
      apiEnvironment,
      "https://notes.example.com",
    );
    expect(raw.response.status).toBe(201);
    expect(
      database.query("SELECT content_markdown FROM notes WHERE id = ?").get(raw.body?.note.id),
    ).toEqual({ content_markdown: rawMarkdown });

    const plain = await request(
      "/api/import",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "text/plain" },
        body: "纯文本也按 Markdown 导入",
      },
      undefined,
      apiEnvironment,
    );
    expect(plain.response.status).toBe(201);

    const duplicate = await request(
      "/api/import",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "text/markdown",
          "Idempotency-Key": "shortcut-retry-1",
        },
        body: rawMarkdown,
      },
      undefined,
      apiEnvironment,
    );
    expect(duplicate.response.status).toBe(200);
    expect(duplicate.response.headers.get("Idempotent-Replayed")).toBe("true");
    expect(duplicate.body?.note.id).toBe(raw.body?.note.id);

    const conflict = await request(
      "/api/import",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "text/markdown",
          "Idempotency-Key": "shortcut-retry-1",
        },
        body: "同一个 Key 不允许写入另一篇笔记",
      },
      undefined,
      apiEnvironment,
    );
    expect(conflict.response.status).toBe(409);
    expect(conflict.body?.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  test("protects the versioned read API with the configured Bearer token", async () => {
    const apiToken = "shortcut-api-token-1234567890abc";
    const apiEnvironment = { ...environment, XIANGYING_API_TOKEN: apiToken };

    const unconfigured = await request("/api/v1/notes");
    expect(unconfigured.response.status).toBe(503);
    expect(unconfigured.body?.error.code).toBe("API_AUTH_NOT_CONFIGURED");

    const missingToken = await request("/api/v1/notes", {}, undefined, apiEnvironment);
    expect(missingToken.response.status).toBe(401);
    expect(missingToken.response.headers.get("WWW-Authenticate")).toContain("Bearer");

    const invalidToken = await request(
      "/api/v1/notes",
      { headers: { Authorization: "Bearer incorrect-token" } },
      undefined,
      apiEnvironment,
    );
    expect(invalidToken.response.status).toBe(401);
    expect(invalidToken.body?.error.code).toBe("INVALID_API_TOKEN");

    const cookieOnly = await request(
      "/api/v1/notes",
      {},
      "xiangying_session=not-an-api-token",
      apiEnvironment,
    );
    expect(cookieOnly.response.status).toBe(401);

    const readOnlyViolation = await request(
      "/api/v1/notes",
      { method: "POST", headers: { Authorization: `Bearer ${apiToken}` } },
      undefined,
      apiEnvironment,
    );
    expect(readOnlyViolation.response.status).toBe(405);
    expect(readOnlyViolation.response.headers.get("Allow")).toBe("GET");
  });

  test("lists recent note summaries with cursor pagination and reads note content", async () => {
    const apiToken = "shortcut-api-token-1234567890abc";
    const apiEnvironment = { ...environment, XIANGYING_API_TOKEN: apiToken };
    const noteIds: string[] = [];

    for (let index = 0; index < 3; index += 1) {
      const imported = await request(
        "/api/import",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "text/markdown",
          },
          body: `# 集成 API 笔记 ${index}\n\n内容 ${index}`,
        },
        undefined,
        apiEnvironment,
      );
      expect(imported.response.status).toBe(201);
      noteIds.push(imported.body?.note.id);
      database
        .query("UPDATE notes SET updated_at = ? WHERE id = ?")
        .run(4_000_000_000 + index, imported.body?.note.id);
    }

    const firstPage = await request(
      "/api/v1/notes?sort=updated&limit=2&includeTotal=0",
      { headers: { Authorization: `Bearer ${apiToken}` } },
      undefined,
      apiEnvironment,
    );
    expect(firstPage.response.status).toBe(200);
    expect(firstPage.body?.notes.map((note: { id: string }) => note.id)).toEqual([
      noteIds[2],
      noteIds[1],
    ]);
    expect(firstPage.body?.hasMore).toBe(true);
    expect(firstPage.body?.nextCursor).toBeString();
    expect(firstPage.body?.notes[0]).not.toHaveProperty("contentMarkdown");
    expect(firstPage.body?.notes[0]).not.toHaveProperty("thumbnail");

    const nextPage = await request(
      `/api/v1/notes?${new URLSearchParams({
        sort: "updated",
        limit: "2",
        includeTotal: "0",
        cursor: firstPage.body?.nextCursor,
      })}`,
      { headers: { Authorization: `Bearer ${apiToken}` } },
      undefined,
      apiEnvironment,
    );
    expect(nextPage.response.status).toBe(200);
    expect(nextPage.body?.notes[0]?.id).toBe(noteIds[0]);

    const detail = await request(
      `/api/v1/notes/${noteIds[2]}`,
      { headers: { Authorization: `Bearer ${apiToken}` } },
      undefined,
      apiEnvironment,
    );
    expect(detail.response.status).toBe(200);
    expect(detail.body?.note.contentMarkdown).toBe("# 集成 API 笔记 2\n\n内容 2");
    expect(detail.body?.note).not.toHaveProperty("thumbnail");
  });

  test("validates imported Markdown request bodies", async () => {
    const apiEnvironment = {
      ...environment,
      XIANGYING_API_TOKEN: "shortcut-api-token-1234567890abc",
    };
    const headers = { Authorization: `Bearer ${apiEnvironment.XIANGYING_API_TOKEN}` };

    const invalidJson = await request(
      "/api/import",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: "not-json",
      },
      undefined,
      apiEnvironment,
    );
    expect(invalidJson.response.status).toBe(400);
    expect(invalidJson.body?.error.code).toBe("INVALID_JSON");

    const invalidPayload = await request(
      "/api/import",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "没有正文" }),
      },
      undefined,
      apiEnvironment,
    );
    expect(invalidPayload.response.status).toBe(400);
    expect(invalidPayload.body?.error.code).toBe("INVALID_IMPORT_PAYLOAD");

    const unsupported = await request(
      "/api/import",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/xml" },
        body: "<note />",
      },
      undefined,
      apiEnvironment,
    );
    expect(unsupported.response.status).toBe(415);
    expect(unsupported.body?.error.code).toBe("UNSUPPORTED_MEDIA_TYPE");

    const empty = await request(
      "/api/import",
      { method: "POST", headers: { ...headers, "Content-Type": "text/markdown" }, body: " \n\t" },
      undefined,
      apiEnvironment,
    );
    expect(empty.response.status).toBe(400);
    expect(empty.body?.error.code).toBe("EMPTY_NOTE");

    const oversized = await request(
      "/api/import",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "text/markdown" },
        body: "字".repeat(1_000_001),
      },
      undefined,
      apiEnvironment,
    );
    expect(oversized.response.status).toBe(413);
    expect(oversized.body?.error.code).toBe("NOTE_TOO_LARGE");
  });

  test("rate limits authenticated API imports by client address", async () => {
    const apiToken = "shortcut-api-token-1234567890abc";
    const apiEnvironment = { ...environment, XIANGYING_API_TOKEN: apiToken };
    const headers = { Authorization: `Bearer ${apiToken}`, "Content-Type": "text/markdown" };

    for (let index = 0; index < IMPORT_RATE_LIMIT_MAX_REQUESTS; index += 1) {
      const response = await request(
        "/api/import",
        { method: "POST", headers, body: `限流测试 ${index}` },
        undefined,
        apiEnvironment,
      );
      expect(response.response.status).toBe(201);
    }
    const limited = await request(
      "/api/import",
      { method: "POST", headers, body: "超过限流" },
      undefined,
      apiEnvironment,
    );
    expect(limited.response.status).toBe(429);
    expect(limited.response.headers.get("Retry-After")).toMatch(/^\d+$/u);
    expect(limited.body?.error.code).toBe("TOO_MANY_IMPORTS");
  });

  test("creates the owner, manages notes, search, notebooks and versions", async () => {
    const bootstrap = await request("/api/bootstrap");
    expect(bootstrap.body?.configured).toBe(true);

    const setup = await request("/api/setup", { method: "POST", body: JSON.stringify({}) });
    expect(setup.response.status).toBe(409);
    expect(setup.body?.error.code).toBe("AUTH_MANAGED_BY_ENV");

    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect(login.response.status).toBe(200);
    expect(login.cookie).toMatch(/^xiangying_session=/);

    const unauthenticated = await request("/api/notes?view=all");
    expect(unauthenticated.response.status).toBe(401);

    const notebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "测试笔记本", color: "#5b7899" }) },
      login.cookie,
    );
    expect(notebookResponse.response.status).toBe(201);
    const notebook = notebookResponse.body?.notebook;
    expect(notebook.color).toBe("#5b7899");
    expect(notebook.icon).toBe("folder");

    const customIconNb = await request(
      "/api/notebooks",
      {
        method: "POST",
        body: JSON.stringify({ name: "灵感笔记", color: "#5b7899", icon: "lightbulb" }),
      },
      login.cookie,
    );
    expect(customIconNb.response.status).toBe(201);
    expect(customIconNb.body?.notebook.icon).toBe("lightbulb");

    const invalidIconNb = await request(
      "/api/notebooks",
      {
        method: "POST",
        body: JSON.stringify({ name: "非法图标", color: "#5b7899", icon: "invalid-icon-name" }),
      },
      login.cookie,
    );
    expect(invalidIconNb.response.status).toBe(400);

    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Searchable note",
          contentMarkdown: "A quiet integration test",
          notebookId: notebook.id,
        }),
      },
      login.cookie,
    );
    expect(created.response.status).toBe(201);
    const note = created.body?.note;

    const search = await request("/api/notes?view=all&query=quiet", {}, login.cookie);
    expect(search.response.status).toBe(200);
    expect(search.body?.notes.map((item: { id: string }) => item.id)).toContain(note.id);

    const wildcardNote = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "检索前缀命中", contentMarkdown: "仅用于验证搜索通配符" }),
      },
      login.cookie,
    );
    expect(wildcardNote.response.status).toBe(201);
    const wildcardSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("检索前缀%")}`,
      {},
      login.cookie,
    );
    expect(wildcardSearch.response.status).toBe(200);
    expect(wildcardSearch.body).toEqual({ notes: [], total: 0 });

    const cjkFtsSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("检索前缀")}`,
      {},
      login.cookie,
    );
    expect(cjkFtsSearch.response.status).toBe(200);
    expect(cjkFtsSearch.body?.notes.map((item: { id: string }) => item.id)).toContain(
      wildcardNote.body?.note.id,
    );

    const cjkShortSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("前缀")}`,
      {},
      login.cookie,
    );
    expect(cjkShortSearch.response.status).toBe(200);
    expect(cjkShortSearch.body?.notes.map((item: { id: string }) => item.id)).toContain(
      wildcardNote.body?.note.id,
    );

    const cjkMixedSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("验证 检索前缀")}`,
      {},
      login.cookie,
    );
    expect(cjkMixedSearch.response.status).toBe(200);
    expect(cjkMixedSearch.body?.notes.map((item: { id: string }) => item.id)).toContain(
      wildcardNote.body?.note.id,
    );

    const conflict = await request(
      `/api/notes/${note.id}`,
      { method: "PATCH", body: JSON.stringify({ version: 99, title: "stale" }) },
      login.cookie,
    );
    expect(conflict.response.status).toBe(409);
    expect(conflict.body?.error.code).toBe("VERSION_CONFLICT");

    const updated = await request(
      `/api/notes/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: note.version,
          title: "Updated",
          contentMarkdown: "Changed content",
          notebookId: notebook.id,
        }),
      },
      login.cookie,
    );
    expect(updated.response.status).toBe(200);
    expect(updated.body?.note.title).toBe("Updated");

    const invalidBoolean = await request(
      `/api/notes/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: updated.body?.note.version, isFavorite: "false" }),
      },
      login.cookie,
    );
    expect(invalidBoolean.response.status).toBe(400);
    expect(invalidBoolean.body?.error.code).toBe("INVALID_NOTE");

    const oversizedPatch = await request(
      `/api/notes/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: updated.body?.note.version,
          contentMarkdown: "a".repeat(NOTE_BODY_MAX_BYTES + 1),
        }),
      },
      login.cookie,
    );
    expect(oversizedPatch.response.status).toBe(413);
    expect(oversizedPatch.body?.error.code).toBe("NOTE_TOO_LARGE");

    const favoriteBaselineUpdatedAt = 1_700_000_000;
    database
      .query("UPDATE notes SET updated_at = ? WHERE id = ?")
      .run(favoriteBaselineUpdatedAt, note.id);
    const summaryUpdate = await request(
      `/api/notes/${note.id}?response=summary`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: updated.body?.note.version, isFavorite: true }),
      },
      login.cookie,
    );
    expect(summaryUpdate.response.status).toBe(200);
    expect(summaryUpdate.body?.note).not.toHaveProperty("contentMarkdown");
    expect(summaryUpdate.body?.note.isFavorite).toBe(true);
    expect(summaryUpdate.body?.note.updatedAt).toBe(favoriteBaselineUpdatedAt);

    const summaryRead = await request(`/api/notes/${note.id}?response=summary`, {}, login.cookie);
    expect(summaryRead.response.status).toBe(200);
    expect(summaryRead.body?.note).not.toHaveProperty("contentMarkdown");
    expect(summaryRead.body?.note.title).toBe("Updated");
    expect(summaryRead.body?.note.version).toBe(summaryUpdate.body?.note.version);

    const invalidCreate = await request(
      "/api/notes",
      { method: "POST", body: "not-json" },
      login.cookie,
    );
    expect(invalidCreate.response.status).toBe(400);
    expect(invalidCreate.body?.error.code).toBe("INVALID_JSON");

    const notebooks = await request("/api/notebooks", {}, login.cookie);
    expect(
      notebooks.body?.notebooks.find((item: { id: string }) => item.id === notebook.id).count,
    ).toBe(1);

    const unknownNoteSubresource = await request(
      `/api/notes/${note.id}/unknown-route`,
      {},
      login.cookie,
    );
    expect(unknownNoteSubresource.response.status).toBe(404);

    const unknownDeleteSubresource = await request(
      `/api/notes/${note.id}/unknown-route`,
      { method: "DELETE" },
      login.cookie,
    );
    expect(unknownDeleteSubresource.response.status).toBe(404);

    const noteStillExists = await request(`/api/notes/${note.id}`, {}, login.cookie);
    expect(noteStillExists.response.status).toBe(200);

    const unknownNotebookSubresource = await request(
      `/api/notebooks/${notebook.id}/unknown-route`,
      { method: "PATCH" },
      login.cookie,
    );
    expect(unknownNotebookSubresource.response.status).toBe(404);
  });

  test("keeps note edit time stable across non-content state changes", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const sourceNotebook = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "编辑时间来源" }) },
      login.cookie,
    );
    const targetNotebook = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "编辑时间目标" }) },
      login.cookie,
    );
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "状态变化不改编辑时间",
          contentMarkdown: "正文不应因状态变化而重写",
          notebookId: sourceNotebook.body?.notebook.id,
        }),
      },
      login.cookie,
    );
    const noteId = created.body?.note.id as string;
    const baseline = 1_700_000_000;
    database.query("UPDATE notes SET updated_at = ? WHERE id = ?").run(baseline, noteId);

    const readNote = async () =>
      (await request(`/api/notes/${noteId}`, {}, login.cookie)).body?.note as
        { version: number; updatedAt: number; notebookId: string } | undefined;
    const expectStable = async (version: number) => {
      expect(await readNote()).toMatchObject({ version, updatedAt: baseline });
    };

    let response = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 1, isFavorite: true }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    await expectStable(2);

    response = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 2, notebookId: targetNotebook.body?.notebook.id }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    await expectStable(3);

    response = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 3, deleted: true }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    await expectStable(4);

    response = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 4, deleted: false }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    await expectStable(5);

    response = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({ notes: [{ id: noteId, version: 5 }] }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    await expectStable(6);

    response = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({ deleted: false, notes: [{ id: noteId, version: 6 }] }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    await expectStable(7);

    const notebookPath = `/api/notebooks/${targetNotebook.body?.notebook.id}`;
    for (const body of ["{", "null", "[]"]) {
      const invalidDelete = await request(notebookPath, { method: "DELETE", body }, login.cookie);
      expect(invalidDelete.response.status).toBe(400);
      expect(invalidDelete.body?.error.code).toBe("INVALID_NOTEBOOK_DELETE_BODY");
      const unchanged = await request(`/api/notes/${noteId}`, {}, login.cookie);
      expect(unchanged.body?.note).toMatchObject({
        notebookId: targetNotebook.body?.notebook.id,
        version: 7,
      });
    }
    response = await request(notebookPath, { method: "DELETE" }, login.cookie);
    expect(response.response.status).toBe(200);
    await expectStable(8);

    response = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 8, title: "真正编辑后的标题" }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(200);
    expect(response.body?.note).toMatchObject({ version: 9 });
    expect(response.body?.note.updatedAt).toBeGreaterThan(baseline);
  });

  test("returns and searches exact body tags without matching headings or code", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const tagged = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "标签笔记",
          contentMarkdown: "正文#Project #项目-资料 #Project\n# 标题\n\n```md\n#hidden\n```",
        }),
      },
      login.cookie,
    );
    const similar = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "相似标签", contentMarkdown: "正文 #Projector" }),
      },
      login.cookie,
    );
    const titleOnly = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "#Project", contentMarkdown: "没有正文标签" }),
      },
      login.cookie,
    );

    expect(tagged.body?.note.tags).toEqual(["Project", "项目-资料"]);
    expect(
      (await request(`/api/notes/${tagged.body?.note.id}`, {}, login.cookie)).body?.note.tags,
    ).toEqual(["Project", "项目-资料"]);

    const projectSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("#project")}`,
      {},
      login.cookie,
    );
    expect(projectSearch.body?.total).toBe(1);
    expect(projectSearch.body?.notes.map((item: { id: string }) => item.id)).toEqual([
      tagged.body?.note.id,
    ]);
    expect(projectSearch.body?.notes[0].tags).toEqual(["Project", "项目-资料"]);

    const projectorSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("#Projector")}`,
      {},
      login.cookie,
    );
    expect(projectorSearch.body?.total).toBe(1);
    expect(projectorSearch.body?.notes.map((item: { id: string }) => item.id)).toEqual([
      similar.body?.note.id,
    ]);

    const hiddenSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("#hidden")}`,
      {},
      login.cookie,
    );
    expect(hiddenSearch.body).toEqual({ notes: [], total: 0 });

    const titleSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("#Project")}`,
      {},
      login.cookie,
    );
    expect(titleSearch.body?.notes.map((item: { id: string }) => item.id)).not.toContain(
      titleOnly.body?.note.id,
    );

    const filteredNotebookResponse = await request(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "标签筛选", color: "#5b7899" }) },
      login.cookie,
    );
    const filteredNotebook = filteredNotebookResponse.body?.notebook;
    const favorite = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "收藏标签",
          contentMarkdown: "正文 #筛选",
          notebookId: filteredNotebook.id,
        }),
      },
      login.cookie,
    );
    await request(
      `/api/notes/${favorite.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: favorite.body?.note.version, isFavorite: true }),
      },
      login.cookie,
    );
    const trashed = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "回收站标签", contentMarkdown: "正文 #筛选" }),
      },
      login.cookie,
    );
    await request(
      `/api/notes/${trashed.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: trashed.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    const notebookNote = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "笔记本标签",
          contentMarkdown: "正文 #筛选",
          notebookId: filteredNotebook.id,
        }),
      },
      login.cookie,
    );

    const favoriteSearch = await request(
      `/api/notes?view=favorites&query=${encodeURIComponent("#筛选")}`,
      {},
      login.cookie,
    );
    expect(favoriteSearch.body?.total).toBe(1);
    expect(favoriteSearch.body?.notes.map((item: { id: string }) => item.id)).toEqual([
      favorite.body?.note.id,
    ]);
    const trashSearch = await request(
      `/api/notes?view=trash&query=${encodeURIComponent("#筛选")}`,
      {},
      login.cookie,
    );
    expect(trashSearch.body?.total).toBe(1);
    expect(trashSearch.body?.notes.map((item: { id: string }) => item.id)).toEqual([
      trashed.body?.note.id,
    ]);
    const notebookSearch = await request(
      `/api/notes?view=all&notebookId=${filteredNotebook.id}&query=${encodeURIComponent("#筛选")}`,
      {},
      login.cookie,
    );
    expect(notebookSearch.body?.total).toBe(2);
    expect(notebookSearch.body?.notes.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([favorite.body?.note.id, notebookNote.body?.note.id]),
    );
  });

  test("rate limits repeated asset uploads after the per-user budget", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const { ASSET_UPLOAD_MAX_REQUESTS } = await import("../server/routes/assets");
    let lastStatus = 0;
    for (let index = 0; index < ASSET_UPLOAD_MAX_REQUESTS; index++) {
      const uploaded = await request(
        "/api/assets",
        { method: "POST", body: imageForm("rate.png") },
        login.cookie,
      );
      lastStatus = uploaded.response.status;
    }
    expect(lastStatus).toBe(201);
    const blocked = await request(
      "/api/assets",
      { method: "POST", body: imageForm("rate.png") },
      login.cookie,
    );
    expect(blocked.response.status).toBe(429);
    expect(blocked.body?.error.code).toBe("TOO_MANY_ASSET_UPLOADS");
  });

  test("uploads isolated image assets, returns thumbnails, and cleans files on permanent deletion", async () => {
    const unauthenticated = await request("/api/assets", { method: "POST", body: imageForm() });
    expect(unauthenticated.response.status).toBe(401);

    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const uploaded = await request(
      "/api/assets",
      { method: "POST", body: imageForm("猫.png") },
      login.cookie,
    );
    expect(uploaded.response.status).toBe(201);
    const asset = uploaded.body?.asset;
    expect(asset).toMatchObject({
      originalName: "猫.png",
      mimeType: "image/png",
      byteSize: ONE_PIXEL_PNG.byteLength,
      width: 1,
      height: 1,
    });

    const columns = database.query("PRAGMA table_info(image_assets)").all() as Array<{
      name: string;
      type: string;
    }>;
    expect(
      columns.some(
        (column) => /blob|data|content/iu.test(column.name) || /blob/iu.test(column.type),
      ),
    ).toBe(false);
    const stored = database
      .query("SELECT storage_path FROM image_assets WHERE id = ?")
      .get(asset.id) as { storage_path: string };
    expect(stored.storage_path).toMatch(/^.+\/[0-9a-f-]+\.png$/u);
    expect(await Bun.file(join(assetRoot, stored.storage_path)).exists()).toBe(true);

    const noteContent = `![猫](${asset.url}?w=320&h=240)`;
    const created = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "带图片", contentMarkdown: noteContent }) },
      login.cookie,
    );
    expect(created.response.status).toBe(201);
    expect(created.body?.note.thumbnail).toMatchObject({
      id: asset.id,
      url: asset.url,
      width: 1,
      height: 1,
    });
    const list = await request("/api/notes?view=all", {}, login.cookie);
    expect(
      list.body?.notes.find((item: { id: string }) => item.id === created.body?.note.id).thumbnail
        .id,
    ).toBe(asset.id);

    const imageResponse = await handleRequest(
      new Request(`http://xiangying.test${asset.url}`, { headers: { Cookie: login.cookie! } }),
      { database, environment, clientRoot: "dist/client", assetRoot },
    );
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get("Cache-Control")).toBe("private, no-store");
    expect(new Uint8Array(await imageResponse.arrayBuffer())).toEqual(ONE_PIXEL_PNG);

    const unsafe = database
      .query("UPDATE image_assets SET storage_path = ? WHERE id = ?")
      .run("../outside.png", asset.id);
    expect(unsafe.changes).toBe(1);
    const isolated = await request(asset.url, {}, login.cookie);
    expect(isolated.response.status).toBe(404);
  });

  test("uses Markdown destinations for image security, references, and thumbnail order", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const cookie = login.cookie!;
    const unknownCodeAssetId = crypto.randomUUID();
    const codeNote = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "代码中的图片示例",
          contentMarkdown: `\`\`\`md\n![example](/api/assets/${unknownCodeAssetId})\n\`\`\``,
        }),
      },
      cookie,
    );
    expect(codeNote.response.status).toBe(201);
    expect(codeNote.body?.note.thumbnail).toBeNull();

    const linkedUpload = await request(
      "/api/assets",
      { method: "POST", body: imageForm("linked.png") },
      cookie,
    );
    const imageUpload = await request(
      "/api/assets",
      { method: "POST", body: imageForm("visible.png") },
      cookie,
    );
    const linkedAsset = linkedUpload.body?.asset;
    const imageAsset = imageUpload.body?.asset;
    const note = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "链接与图片附件",
          contentMarkdown: `[下载](${linkedAsset.url})\n\n![显示](${imageAsset.url})`,
        }),
      },
      cookie,
    );
    expect(note.response.status).toBe(201);
    expect(note.body?.note.thumbnail.id).toBe(imageAsset.id);

    const assetRows = database
      .query("SELECT id, note_id, document_order FROM image_assets WHERE id IN (?, ?)")
      .all(linkedAsset.id, imageAsset.id) as Array<{
      id: string;
      note_id: string | null;
      document_order: number | null;
    }>;
    const rowsById = new Map(assetRows.map((row) => [row.id, row]));
    expect(rowsById.get(linkedAsset.id)).toEqual({
      id: linkedAsset.id,
      note_id: note.body?.note.id,
      document_order: null,
    });
    expect(rowsById.get(imageAsset.id)).toEqual({
      id: imageAsset.id,
      note_id: note.body?.note.id,
      document_order: 0,
    });

    const unsafeImage = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "不安全的外链图片",
          contentMarkdown: String.raw`![escaped \] alt](http://example.com/image.png)`,
        }),
      },
      cookie,
    );
    expect(unsafeImage.response.status).toBe(400);
    expect(unsafeImage.body?.error).toMatchObject({ code: "INVALID_ASSET" });
  });

  test("cleans stale orphan files and recovers interrupted uploads with database rows", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const ownerId = login.body?.user.id as string;
    const ownerRoot = join(assetRoot, ownerId);
    await mkdir(ownerRoot, { recursive: true });
    const orphanPath = join(ownerRoot, `${crypto.randomUUID()}.png`);
    const recentPath = join(ownerRoot, `${crypto.randomUUID()}.png`);
    const abandonedUploadPath = join(
      ownerRoot,
      `${crypto.randomUUID()}.png.uploading-${crypto.randomUUID()}`,
    );
    const recoverableId = crypto.randomUUID();
    const recoverableStoragePath = `${ownerId}/${recoverableId}.png`;
    const recoverableUploadPath = join(
      ownerRoot,
      `${recoverableId}.png.uploading-${crypto.randomUUID()}`,
    );
    const oldTime = new Date(Date.now() - (ORPHAN_ASSET_TTL_SECONDS + 60) * 1000);

    await Promise.all([
      Bun.write(orphanPath, "orphan"),
      Bun.write(recentPath, "recent"),
      Bun.write(abandonedUploadPath, "abandoned"),
      Bun.write(recoverableUploadPath, "recoverable"),
    ]);
    await Promise.all([
      utimes(orphanPath, oldTime, oldTime),
      utimes(abandonedUploadPath, oldTime, oldTime),
      utimes(recoverableUploadPath, oldTime, oldTime),
    ]);
    database
      .query(
        "INSERT INTO image_assets (id, user_id, storage_path, original_name, mime_type, byte_size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        recoverableId,
        ownerId,
        recoverableStoragePath,
        "recovered.png",
        "image/png",
        11,
        1,
        1,
        Math.floor(oldTime.getTime() / 1000),
      );

    await cleanupOrphanAssetFiles(database, assetRoot);

    expect(await Bun.file(orphanPath).exists()).toBe(false);
    expect(await Bun.file(recentPath).exists()).toBe(true);
    expect(await Bun.file(abandonedUploadPath).exists()).toBe(false);
    expect(await Bun.file(recoverableUploadPath).exists()).toBe(false);
    expect(await Bun.file(join(ownerRoot, `${recoverableId}.png`)).text()).toBe("recoverable");
  });

  test("rejects oversized chunked image uploads before multipart parsing", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const oversizedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(IMAGE_UPLOAD_MAX_BODY_BYTES + 1));
        controller.close();
      },
    });
    const response = await request(
      "/api/assets",
      {
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=oversized" },
        body: oversizedBody,
      },
      login.cookie,
    );
    expect(response.response.status).toBe(413);
    expect(response.body?.error.code).toBe("IMAGE_TOO_LARGE");
  });

  test("rolls back note updates when asset references become invalid during the transaction", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "事务一致性", contentMarkdown: "原始内容" }),
      },
      login.cookie,
    );
    const note = created.body?.note;
    const uploaded = await request(
      "/api/assets",
      { method: "POST", body: imageForm("race.png") },
      login.cookie,
    );
    const asset = uploaded.body?.asset;
    database.exec(`
      CREATE TRIGGER invalidate_asset_before_note_update
      AFTER UPDATE OF content_markdown ON notes
      WHEN NEW.id = '${note.id}'
      BEGIN
        DELETE FROM image_assets WHERE id = '${asset.id}';
      END;
    `);

    const response = await request(
      `/api/notes/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: note.version, contentMarkdown: `![race](${asset.url})` }),
      },
      login.cookie,
    );
    expect(response.response.status).toBe(400);
    expect(response.body?.error.code).toBe("INVALID_ASSET");
    expect(
      database.query("SELECT version, content_markdown FROM notes WHERE id = ?").get(note.id),
    ).toEqual({ version: note.version, content_markdown: "原始内容" });
    expect(database.query("SELECT id FROM image_assets WHERE id = ?").get(asset.id)).toBeDefined();
  });

  test("rejects unsupported image bytes and protects private images across users", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const unsupported = await request(
      "/api/assets",
      {
        method: "POST",
        body: imageForm("vector.svg", new TextEncoder().encode("<svg></svg>"), "image/svg+xml"),
      },
      login.cookie,
    );
    expect(unsupported.response.status).toBe(415);
    expect(unsupported.body?.error.code).toBe("UNSUPPORTED_IMAGE");
    const oversized = await request(
      "/api/assets",
      { method: "POST", body: imageForm("large.png", new Uint8Array(25 * 1024 * 1024 + 1)) },
      login.cookie,
    );
    expect(oversized.response.status).toBe(413);
    expect(oversized.body?.error.code).toBe("IMAGE_TOO_LARGE");
    const largerImage = new Uint8Array(11 * 1024 * 1024);
    largerImage.set(ONE_PIXEL_PNG);
    const accepted = await request(
      "/api/assets",
      { method: "POST", body: imageForm("larger.png", largerImage) },
      login.cookie,
    );
    expect(accepted.response.status).toBe(201);
    const remoteImage = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "远程图片",
          contentMarkdown: "![remote](https://example.com/image.png)",
        }),
      },
      login.cookie,
    );
    expect(remoteImage.response.status).toBe(201);
    const insecureRemoteImage = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "不安全远程图片",
          contentMarkdown: "![remote](http://example.com/image.png)",
        }),
      },
      login.cookie,
    );
    expect(insecureRemoteImage.response.status).toBe(400);
    expect(insecureRemoteImage.body?.error.code).toBe("INVALID_ASSET");
    const dataImage = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "内联图片",
          contentMarkdown: "![remote](data:image/png;base64,AAAA)",
        }),
      },
      login.cookie,
    );
    expect(dataImage.response.status).toBe(400);
    expect(dataImage.body?.error.code).toBe("INVALID_ASSET");

    const uploaded = await request(
      "/api/assets",
      { method: "POST", body: imageForm() },
      login.cookie,
    );
    const asset = uploaded.body?.asset;
    const otherEnvironment = { ...environment, XIANGYING_USERNAME: "other" };
    const otherLogin = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "other", password: environment.XIANGYING_PASSWORD }),
      },
      undefined,
      otherEnvironment,
    );
    const crossUser = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "越权图片", contentMarkdown: `![x](${asset.url})` }),
      },
      otherLogin.cookie,
      otherEnvironment,
    );
    expect(crossUser.response.status).toBe(400);
    expect(crossUser.body?.error.code).toBe("INVALID_ASSET");

    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "私有图片",
          contentMarkdown: `![x](${asset.url}?w=400&h=300)`,
        }),
      },
      login.cookie,
    );
    expect(created.response.status).toBe(201);
    expect((await request(asset.url)).response.status).toBe(401);
    expect(
      (await request(asset.url, {}, otherLogin.cookie, otherEnvironment)).response.status,
    ).toBe(404);
  });

  test("reads uppercase asset UUIDs in private notes", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const uploaded = await request(
      "/api/assets",
      { method: "POST", body: imageForm() },
      login.cookie,
    );
    expect(uploaded.response.status).toBe(201);
    const id = String(uploaded.body?.asset.id).toUpperCase();
    const assetUrl = `/api/assets/${id}`;
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "uppercase image",
          contentMarkdown: `![image](${assetUrl})`,
        }),
      },
      login.cookie,
    );
    expect(created.response.status).toBe(201);
    for (const method of ["GET", "HEAD"]) {
      const response = await handleRequest(
        new Request(`http://xiangying.test${assetUrl}`, {
          method,
          headers: { Cookie: login.cookie! },
        }),
        { database, environment, clientRoot: "dist/client", assetRoot },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(
        method === "GET" ? ONE_PIXEL_PNG : new Uint8Array(),
      );
    }
    const otherEnvironment = { ...environment, XIANGYING_USERNAME: "other" };
    const otherLogin = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "other", password: environment.XIANGYING_PASSWORD }),
      },
      undefined,
      otherEnvironment,
    );
    expect((await request(assetUrl, {}, otherLogin.cookie, otherEnvironment)).response.status).toBe(
      404,
    );
  });

  test("deletes image assets and files with permanently deleted notes", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const uploaded = await request(
      "/api/assets",
      { method: "POST", body: imageForm("delete-me.png") },
      login.cookie,
    );
    const asset = uploaded.body?.asset;
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "待清理图片", contentMarkdown: `![x](${asset.url})` }),
      },
      login.cookie,
    );
    const stored = database
      .query("SELECT storage_path FROM image_assets WHERE id = ?")
      .get(asset.id) as { storage_path: string };
    expect(await Bun.file(join(assetRoot, stored.storage_path)).exists()).toBe(true);
    const trashed = await request(
      `/api/notes/${created.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: created.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    expect(trashed.response.status).toBe(200);
    const deleted = await request(
      `/api/notes/${created.body?.note.id}`,
      { method: "DELETE", body: JSON.stringify({ version: trashed.body?.note.version }) },
      login.cookie,
    );
    expect(deleted.response.status).toBe(200);
    expect(database.query("SELECT id FROM image_assets WHERE id = ?").get(asset.id)).toBeNull();
    expect(await Bun.file(join(assetRoot, stored.storage_path)).exists()).toBe(false);
  });

  test("requires the current version for permanently deleting a single trashed note", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "等待永久删除的旧内容", contentMarkdown: "初始正文" }),
      },
      login.cookie,
    );
    const noteId = created.body?.note.id;
    const firstTrash = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: created.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    expect(firstTrash.response.status).toBe(200);

    const restored = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: firstTrash.body?.note.version, deleted: false }),
      },
      login.cookie,
    );
    expect(restored.response.status).toBe(200);
    const updated = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: restored.body?.note.version,
          title: "设备 B 的新内容",
          contentMarkdown: "更新后的正文",
        }),
      },
      login.cookie,
    );
    expect(updated.response.status).toBe(200);
    const secondTrash = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: updated.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    expect(secondTrash.response.status).toBe(200);

    const missingVersion = await request(
      `/api/notes/${noteId}`,
      { method: "DELETE" },
      login.cookie,
    );
    expect(missingVersion.response.status).toBe(400);
    expect(missingVersion.body?.error.code).toBe("VERSION_REQUIRED");

    const staleDelete = await request(
      `/api/notes/${noteId}`,
      {
        method: "DELETE",
        body: JSON.stringify({ version: firstTrash.body?.note.version }),
      },
      login.cookie,
    );
    expect(staleDelete.response.status).toBe(409);
    expect(staleDelete.body?.error).toMatchObject({
      code: "VERSION_CONFLICT",
      current: { version: secondTrash.body?.note.version, title: "设备 B 的新内容" },
    });
    expect(
      (await request(`/api/notes/${noteId}`, {}, login.cookie)).body?.note.contentMarkdown,
    ).toBe("更新后的正文");

    const deleted = await request(
      `/api/notes/${noteId}`,
      {
        method: "DELETE",
        body: JSON.stringify({ version: secondTrash.body?.note.version }),
      },
      login.cookie,
    );
    expect(deleted.response.status).toBe(200);
    expect((await request(`/api/notes/${noteId}`, {}, login.cookie)).response.status).toBe(404);
  });

  test("releases images no longer referenced by the current note", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const uploaded = await request(
      "/api/assets",
      { method: "POST", body: imageForm("removed.png") },
      login.cookie,
    );
    const asset = uploaded.body?.asset;
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "可解绑图片", contentMarkdown: `![x](${asset.url})` }),
      },
      login.cookie,
    );
    const laterUpload = await request(
      "/api/assets",
      { method: "POST", body: imageForm("later.png") },
      login.cookie,
    );
    const laterAsset = laterUpload.body?.asset;

    const withLaterImage = await request(
      `/api/notes/${created.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: created.body?.note.version,
          contentMarkdown: `![x](${asset.url})\n![later](${laterAsset.url})`,
        }),
      },
      login.cookie,
    );
    expect(withLaterImage.response.status).toBe(200);

    const removed = await request(
      `/api/notes/${created.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: withLaterImage.body?.note.version,
          contentMarkdown: "图片已移除",
        }),
      },
      login.cookie,
    );
    expect(removed.response.status).toBe(200);
    expect(database.query("SELECT note_id FROM image_assets WHERE id = ?").get(asset.id)).toEqual({
      note_id: null,
    });

    const released = await request(
      `/api/notes/${created.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          version: removed.body?.note.version,
          contentMarkdown: "图片仍已移除",
        }),
      },
      login.cookie,
    );
    expect(released.response.status).toBe(200);
    expect(database.query("SELECT note_id FROM image_assets WHERE id = ?").get(asset.id)).toEqual({
      note_id: null,
    });
  });

  test("trashes, restores, and permanently deletes more than 500 notes in one request each", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const userId = login.body?.user.id as string;
    const inbox = database
      .query<{ id: string }, [string]>(
        "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1",
      )
      .get(userId)!;
    const ids = Array.from({ length: 501 }, () => crypto.randomUUID());
    const insert = database.query(
      "INSERT INTO notes (id, user_id, notebook_id, title, content_markdown, created_at, updated_at) VALUES (?, ?, ?, '', '', 1, 1)",
    );
    database.transaction(() => {
      for (const id of ids) insert.run(id, userId, inbox.id);
    })();
    for (const [method, deleted, version] of [
      ["PATCH", true, 1],
      ["PATCH", false, 2],
      ["PATCH", true, 3],
      ["DELETE", true, 4],
    ] as const) {
      const response = await request(
        "/api/notes/batch",
        { method, body: JSON.stringify({ deleted, notes: ids.map((id) => ({ id, version })) }) },
        login.cookie,
      );
      expect(response.response.status).toBe(200);
      expect(response.body?.[deleted ? "deletedIds" : "restoredIds"]).toEqual(ids);
    }
  });

  test("moves a batch of notes to trash atomically with version checks", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const first = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量移入一" }) },
      login.cookie,
    );
    const second = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量移入二" }) },
      login.cookie,
    );
    const third = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量移入三" }) },
      login.cookie,
    );

    const moved = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          notes: [
            { id: first.body?.note.id, version: first.body?.note.version },
            { id: second.body?.note.id, version: second.body?.note.version },
          ],
        }),
      },
      login.cookie,
    );
    expect(moved.response.status).toBe(200);
    expect(new Set(moved.body?.deletedIds)).toEqual(
      new Set([first.body?.note.id, second.body?.note.id]),
    );
    expect(
      (await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).not.toBeNull();
    expect(
      (await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie)).body?.note.version,
    ).toBe(2);
    expect(
      (await request(`/api/notes/${third.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).toBeNull();

    const rejectedChange = await request(
      `/api/notes/${second.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 2, title: "批量移入二（更新）" }),
      },
      login.cookie,
    );
    expect(rejectedChange.response.status).toBe(409);
    expect(rejectedChange.body?.error.code).toBe("NOTE_IN_TRASH");
    const changed = await request(
      `/api/notes/${third.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: 1, title: "仍在收件箱的笔记（更新）" }),
      },
      login.cookie,
    );
    expect(changed.response.status).toBe(200);
    const conflict = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          notes: [
            { id: third.body?.note.id, version: 1 },
            { id: second.body?.note.id, version: 2 },
          ],
        }),
      },
      login.cookie,
    );
    expect(conflict.response.status).toBe(409);
    expect(conflict.body?.error.code).toBe("VERSION_CONFLICT");
    expect(
      (await request(`/api/notes/${third.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).toBeNull();
    expect(
      (await request(`/api/notes/${second.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).not.toBeNull();
  });

  test("restores a batch atomically, increments versions, and preserves their UUID link targets", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const target = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量恢复目标" }) },
      login.cookie,
    );
    const source = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          title: "批量恢复引用",
          contentMarkdown: `[[${target.body?.note.id}|批量恢复目标]]`,
        }),
      },
      login.cookie,
    );
    const second = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量恢复第二篇" }) },
      login.cookie,
    );

    const trashed = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          notes: [
            { id: target.body?.note.id, version: target.body?.note.version },
            { id: second.body?.note.id, version: second.body?.note.version },
          ],
        }),
      },
      login.cookie,
    );
    expect(trashed.response.status).toBe(200);
    expect(
      database
        .query("SELECT target_note_id FROM note_links WHERE source_note_id = ?")
        .get(source.body?.note.id),
    ).toEqual({ target_note_id: target.body?.note.id });

    const restored = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          deleted: false,
          notes: [
            { id: target.body?.note.id, version: 2 },
            { id: second.body?.note.id, version: 2 },
          ],
        }),
      },
      login.cookie,
    );
    expect(restored.response.status).toBe(200);
    expect(new Set(restored.body?.restoredIds)).toEqual(
      new Set([target.body?.note.id, second.body?.note.id]),
    );
    const restoredTarget = await request(`/api/notes/${target.body?.note.id}`, {}, login.cookie);
    const restoredSecond = await request(`/api/notes/${second.body?.note.id}`, {}, login.cookie);
    expect(restoredTarget.body?.note).toMatchObject({ deletedAt: null, version: 3 });
    expect(restoredSecond.body?.note).toMatchObject({ deletedAt: null, version: 3 });
    expect(
      database
        .query("SELECT target_note_id FROM note_links WHERE source_note_id = ?")
        .get(source.body?.note.id),
    ).toEqual({ target_note_id: target.body?.note.id });
  });

  test("batch restore rejects stale, active, or another user's notes without partial changes", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const otherEnvironment = { ...environment, XIANGYING_USERNAME: "restore-other" };
    const otherLogin = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({
          username: "restore-other",
          password: environment.XIANGYING_PASSWORD,
        }),
      },
      undefined,
      otherEnvironment,
    );
    const first = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "原子恢复一" }) },
      login.cookie,
    );
    const stale = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "原子恢复二" }) },
      login.cookie,
    );
    const active = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "保持活动" }) },
      login.cookie,
    );
    const other = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "其他用户回收站笔记" }) },
      otherLogin.cookie,
      otherEnvironment,
    );

    for (const note of [first, stale, other]) {
      const cookie = note === other ? otherLogin.cookie : login.cookie;
      const targetEnvironment = note === other ? otherEnvironment : environment;
      const move = await request(
        "/api/notes/batch",
        {
          method: "PATCH",
          body: JSON.stringify({
            notes: [{ id: note.body?.note.id, version: note.body?.note.version }],
          }),
        },
        cookie,
        targetEnvironment,
      );
      expect(move.response.status).toBe(200);
    }
    database.query("UPDATE notes SET version = version + 1 WHERE id = ?").run(stale.body?.note.id);

    const staleBatch = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          deleted: false,
          notes: [
            { id: first.body?.note.id, version: 2 },
            { id: stale.body?.note.id, version: 2 },
          ],
        }),
      },
      login.cookie,
    );
    expect(staleBatch.response.status).toBe(409);
    expect(staleBatch.body?.error.code).toBe("VERSION_CONFLICT");
    expect(
      (await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).not.toBeNull();

    const activeBatch = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          deleted: false,
          notes: [
            { id: first.body?.note.id, version: 2 },
            { id: active.body?.note.id, version: 1 },
          ],
        }),
      },
      login.cookie,
    );
    expect(activeBatch.response.status).toBe(409);
    expect(
      (await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).not.toBeNull();
    expect(
      (await request(`/api/notes/${active.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).toBeNull();

    const unauthorizedBatch = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          deleted: false,
          notes: [
            { id: first.body?.note.id, version: 2 },
            { id: other.body?.note.id, version: 2 },
          ],
        }),
      },
      login.cookie,
    );
    expect(unauthorizedBatch.response.status).toBe(409);
    expect(
      (await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie)).body?.note.deletedAt,
    ).not.toBeNull();
    expect(
      (await request(`/api/notes/${other.body?.note.id}`, {}, otherLogin.cookie, otherEnvironment))
        .body?.note.deletedAt,
    ).not.toBeNull();
  });

  test("permanently deletes a batch of trashed notes without touching other users", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const otherEnvironment = { ...environment, XIANGYING_USERNAME: "other" };
    const otherLogin = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "other", password: environment.XIANGYING_PASSWORD }),
      },
      undefined,
      otherEnvironment,
    );
    const first = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量彻底一" }) },
      login.cookie,
    );
    const second = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "批量彻底二" }) },
      login.cookie,
    );
    const other = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "其他用户笔记" }) },
      otherLogin.cookie,
      otherEnvironment,
    );

    const trashed = await request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          notes: [
            { id: first.body?.note.id, version: first.body?.note.version },
            { id: second.body?.note.id, version: second.body?.note.version },
          ],
        }),
      },
      login.cookie,
    );
    expect(trashed.response.status).toBe(200);
    const firstCurrent = await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie);
    const secondCurrent = await request(`/api/notes/${second.body?.note.id}`, {}, login.cookie);

    const unauthorizedBatch = await request(
      "/api/notes/batch",
      {
        method: "DELETE",
        body: JSON.stringify({
          notes: [{ id: other.body?.note.id, version: other.body?.note.version }],
        }),
      },
      login.cookie,
    );
    expect(unauthorizedBatch.response.status).toBe(409);
    expect(unauthorizedBatch.body?.error.code).toBe("VERSION_CONFLICT");

    const deleted = await request(
      "/api/notes/batch",
      {
        method: "DELETE",
        body: JSON.stringify({
          notes: [
            { id: first.body?.note.id, version: firstCurrent.body?.note.version },
            { id: second.body?.note.id, version: secondCurrent.body?.note.version },
          ],
        }),
      },
      login.cookie,
    );
    expect(deleted.response.status).toBe(200);
    expect(new Set(deleted.body?.deletedIds)).toEqual(
      new Set([first.body?.note.id, second.body?.note.id]),
    );
    expect(
      (await request(`/api/notes/${first.body?.note.id}`, {}, login.cookie)).response.status,
    ).toBe(404);
    expect(
      (await request(`/api/notes/${second.body?.note.id}`, {}, login.cookie)).response.status,
    ).toBe(404);
    expect(
      (await request(`/api/notes/${other.body?.note.id}`, {}, otherLogin.cookie, otherEnvironment))
        .response.status,
    ).toBe(200);
  });

  test("serves installable PWA assets with update-safe cache headers", async () => {
    const manifest = await request(
      "/manifest.webmanifest",
      {},
      undefined,
      environment,
      "http://xiangying.test",
      "app",
    );
    expect(manifest.response.status).toBe(200);
    expect(manifest.response.headers.get("Content-Type")).toContain("application/manifest+json");
    expect(manifest.response.headers.get("Cache-Control")).toBe("no-cache");
    expect(manifest.response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const contentSecurityPolicy = manifest.response.headers.get("Content-Security-Policy");
    expect(contentSecurityPolicy).toContain("default-src 'self'");
    const html = await Bun.file("app/index.html").text();
    expect(html).not.toContain('name="apple-mobile-web-app-status-bar-style"');
    expect(html).toContain('media="(prefers-color-scheme: light)"');
    expect(html).toContain('media="(prefers-color-scheme: dark)"');
    const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(inlineScript).toBeDefined();
    const themeScriptHash = new Bun.CryptoHasher("sha256").update(inlineScript!).digest("base64");
    expect(contentSecurityPolicy).toContain(`'sha256-${themeScriptHash}'`);
    expect(contentSecurityPolicy).toContain("style-src 'self' 'unsafe-inline'");
    expect(contentSecurityPolicy).toContain("font-src 'self'");
    expect(contentSecurityPolicy).not.toContain("cdn.jsdelivr.net");
    expect(contentSecurityPolicy).toContain("img-src 'self' data: blob: https:");
    expect(manifest.body?.display).toBe("standalone");
    expect(manifest.body?.color_scheme_dark).toEqual({
      background_color: "#161819",
      theme_color: "#161819",
    });
    const icons = manifest.body?.icons as Array<{ src: string; sizes: string; purpose: string }>;
    expect(icons.filter((icon) => icon.purpose === "any").map((icon) => icon.src)).toEqual([
      "/icon-192.png?v=rounded-1",
      "/icon-512.png?v=rounded-1",
    ]);
    expect(icons.filter((icon) => icon.purpose === "maskable").map((icon) => icon.sizes)).toEqual([
      "512x512",
      "1024x1024",
    ]);
    const shortcutIcons = (
      manifest.body?.shortcuts as Array<{ icons: Array<{ src: string }> }>
    ).flatMap((shortcut) => shortcut.icons);
    expect(shortcutIcons.every((icon) => icon.src === "/icon-192.png?v=rounded-1")).toBe(true);
    for (const icon of icons) {
      const url = new URL(icon.src, "http://xiangying.test/manifest.webmanifest");
      const asset = await request(
        `${url.pathname}${url.search}`,
        {},
        undefined,
        environment,
        url.origin,
        "app",
      );
      expect(asset.response.status).toBe(200);
      expect(asset.response.headers.get("Content-Type")).toContain("image/png");
      expect(asset.response.headers.get("Cache-Control")).toBe("no-cache");
    }
  });

  test("revalidates static files with ETag instead of resending them", async () => {
    const first = await request(
      "/manifest.webmanifest",
      {},
      undefined,
      environment,
      "http://xiangying.test",
      "app",
    );
    expect(first.response.status).toBe(200);
    const etag = first.response.headers.get("etag");
    expect(etag).toBeString();
    expect(first.response.headers.get("last-modified")).toContain("GMT");

    const revalidated = await request(
      "/manifest.webmanifest",
      { headers: { "If-None-Match": etag! } },
      undefined,
      environment,
      "http://xiangying.test",
      "app",
    );
    expect(revalidated.response.status).toBe(304);
    expect(revalidated.response.headers.get("etag")).toBe(etag);

    const changed = await request(
      "/manifest.webmanifest",
      { headers: { "If-None-Match": 'W/"stale-tag"' } },
      undefined,
      environment,
      "http://xiangying.test",
      "app",
    );
    expect(changed.response.status).toBe(200);
  });

  test("revalidates static files by modification time and preserves ETag precedence", async () => {
    const clientRoot = join(assetRoot, "client");
    const path = join(clientRoot, "index.html");
    await Bun.write(path, "<!doctype html><p>cache test</p>");
    const modifiedAt = new Date("2026-01-01T12:00:00.789Z");
    await utimes(path, modifiedAt, modifiedAt);
    const get = (headers: HeadersInit = {}, method = "GET") =>
      handleRequest(new Request("http://xiangying.test/index.html", { headers, method }), {
        database,
        clientRoot,
      });
    const first = await get();
    const lastModified = first.headers.get("Last-Modified")!;
    expect(lastModified).toBe("Thu, 01 Jan 2026 12:00:00 GMT");
    await first.body?.cancel();
    for (const method of ["GET", "HEAD"]) {
      const response = await get({ "If-Modified-Since": lastModified }, method);
      expect(response.status).toBe(304);
      expect(await response.text()).toBe("");
    }
    for (const headers of [
      { "If-Modified-Since": "Thu, 01 Jan 2026 11:59:59 GMT" },
      { "If-Modified-Since": "invalid" },
      { "If-Modified-Since": lastModified, "If-None-Match": 'W/"stale"' },
    ] as HeadersInit[]) {
      const response = await get(headers);
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
  });

  test("negotiates gzip without overriding an explicit zero quality", async () => {
    const clientRoot = join(assetRoot, "client");
    const content = "<!doctype html><p>compression test</p>";
    const compressed = Bun.gzipSync(new TextEncoder().encode(content));
    await Bun.write(join(clientRoot, "index.html"), content);
    await Bun.write(join(clientRoot, "index.html.gz"), compressed);
    for (const [acceptEncoding, gzip] of [
      ["identity, gzip;q=0", false],
      ["gzip;q=0.000, *;q=1", false],
      ["br", false],
      ["*;q=0", false],
      ["gzip", true],
      ["br, GZIP; Q=0.5", true],
      ["*;q=0.5", true],
    ] as const) {
      const response = await handleRequest(
        new Request("http://xiangying.test/index.html", {
          headers: { "Accept-Encoding": acceptEncoding },
        }),
        { database, clientRoot },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Vary")).toBe("Accept-Encoding");
      expect(response.headers.get("Content-Encoding")).toBe(gzip ? "gzip" : null);
      const body = new Uint8Array(await response.arrayBuffer());
      expect(new TextDecoder().decode(gzip ? Bun.gunzipSync(body) : body)).toBe(content);
    }
  });

  test("prefers brotli when quality is equal and honors explicit preferences", async () => {
    const clientRoot = join(assetRoot, "client");
    const content = "<!doctype html><p>brotli compression test</p>";
    const bytes = new TextEncoder().encode(content);
    await Bun.write(join(clientRoot, "index.html"), content);
    await Bun.write(join(clientRoot, "index.html.gz"), Bun.gzipSync(bytes));
    await Bun.write(join(clientRoot, "index.html.br"), brotliCompressSync(bytes));
    for (const [acceptEncoding, encoding] of [
      ["gzip, br", "br"],
      ["br;q=0.4, gzip;q=0.8", "gzip"],
      ["br;q=0.8, gzip;q=0.8", "br"],
      ["br;q=0, gzip;q=1", "gzip"],
      ["*;q=0.5", "br"],
      ["br;q=0, *;q=1", "gzip"],
    ] as const) {
      const response = await handleRequest(
        new Request("http://xiangying.test/index.html", {
          headers: { "Accept-Encoding": acceptEncoding },
        }),
        { database, clientRoot },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Encoding")).toBe(encoding);
      const body = new Uint8Array(await response.arrayBuffer());
      expect(
        new TextDecoder().decode(encoding === "br" ? brotliDecompressSync(body) : gunzipSync(body)),
      ).toBe(content);
    }
  });

  test("serves source PWA asset aliases in development", async () => {
    const devEnvironment = { ...environment, NODE_ENV: "development" };
    const manifest = await request(
      "/manifest.webmanifest",
      {},
      undefined,
      devEnvironment,
      "http://xiangying.test",
      "dist/dev-client",
    );
    expect(manifest.response.status).toBe(200);
    expect(manifest.body?.short_name).toBe("象映笔记");

    for (const path of [
      "/icon-192.png?v=rounded-1",
      "/icon-maskable-1024.png",
      "/apple-touch-icon.png?v=rounded-1",
      "/favicon.png",
    ]) {
      const icon = await request(
        path,
        {},
        undefined,
        devEnvironment,
        "http://xiangying.test",
        "dist/dev-client",
      );
      expect(icon.response.status).toBe(200);
      expect(icon.response.headers.get("Content-Type")).toContain("image/png");
      expect(icon.response.headers.get("Cache-Control")).toBe("no-cache");
    }
  });

  test("returns no notes when a search query has no searchable terms", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "第一篇", contentMarkdown: "alpha content" }),
      },
      login.cookie,
    );
    await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "第二篇", contentMarkdown: "beta content" }),
      },
      login.cookie,
    );

    const all = await request("/api/notes?view=all", {}, login.cookie);
    expect(all.body?.notes.length).toBe(3);

    const punctuationOnly = await request(
      `/api/notes?view=all&query=${encodeURIComponent("!!!")}`,
      {},
      login.cookie,
    );
    expect(punctuationOnly.response.status).toBe(200);
    expect(punctuationOnly.body?.notes).toEqual([]);

    const underscores = await request(
      `/api/notes?view=all&query=${encodeURIComponent("(())")}`,
      {},
      login.cookie,
    );
    expect(underscores.body?.notes).toEqual([]);

    const real = await request("/api/notes?view=all&query=alpha", {}, login.cookie);
    expect(real.body?.notes).toHaveLength(1);
  });

  test("reports the full note count when the list is truncated", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const inbox = database.query("SELECT id FROM notebooks WHERE is_system = 1 LIMIT 1").get() as {
      id: string;
    };
    const owner = database.query("SELECT id FROM users WHERE username = ?").get("owner") as {
      id: string;
    };
    const insertNote = database.query(
      "INSERT INTO notes (id, user_id, notebook_id, title, content_markdown, version, created_at, updated_at) VALUES (?, ?, ?, ?, '', 1, ?, ?)",
    );
    const createdAt = Math.floor(Date.now() / 1000);
    const seed = database.transaction(() => {
      for (let index = 0; index < 105; index += 1) {
        const noteId = crypto.randomUUID();
        insertNote.run(
          noteId,
          owner.id,
          inbox.id,
          `批量笔记 ${index}`,
          createdAt,
          createdAt + index,
        );
      }
    });
    seed();

    const list = await request("/api/notes?view=all", {}, login.cookie);
    expect(list.response.status).toBe(200);
    expect(list.body?.notes).toHaveLength(100);
    expect(list.body?.total).toBe(106);
    expect(list.body?.notes[0]).not.toHaveProperty("contentMarkdown");
    expect(list.body?.hasMore).toBe(true);
    expect(list.body?.nextCursor).toEqual(expect.any(String));

    const offsetPage = await request("/api/notes?view=all&offset=100", {}, login.cookie);
    expect(offsetPage.response.status).toBe(400);
    expect(offsetPage.body?.error?.code).toBe("INVALID_OFFSET");

    const cursorPage2 = await request(
      `/api/notes?view=all&cursor=${encodeURIComponent(list.body?.nextCursor)}&includeTotal=0`,
      {},
      login.cookie,
    );
    expect(cursorPage2.response.status).toBe(200);
    expect(cursorPage2.body?.notes).toHaveLength(6);
    expect(cursorPage2.body).not.toHaveProperty("total");
    expect(cursorPage2.body?.hasMore).toBeUndefined();
    const firstIds = new Set(list.body?.notes.map((item: { id: string }) => item.id));
    expect(cursorPage2.body?.notes.every((item: { id: string }) => !firstIds.has(item.id))).toBe(
      true,
    );
  });

  // Inserts and empties 33k notes; the setup alone (insert triggers per row)
  // takes seconds on low-power hardware, so this case needs an explicit budget.
  test(
    "empties all owned trash beyond the list limit without deleting active or other users' notes",
    { timeout: 60_000 },
    async () => {
      const login = await request("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
      });
      const otherEnvironment: Record<string, string | undefined> = {
        ...environment,
        XIANGYING_USERNAME: "other",
      };
      const otherLogin = await request(
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({
            username: "other",
            password: otherEnvironment.XIANGYING_PASSWORD,
          }),
        },
        undefined,
        otherEnvironment,
      );
      const inbox = database
        .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
        .get(login.body?.user.id) as { id: string };
      const deletedIds = Array.from({ length: 33_000 }, () => crypto.randomUUID());
      const insertNote = database.query(
        "INSERT INTO notes (id, user_id, notebook_id, title, content_markdown, deleted_at, version, created_at, updated_at) VALUES (?, ?, ?, 'Trashed', 'trashneedle', 1, 1, 1, 1)",
      );
      database.transaction(() => {
        for (const id of deletedIds) {
          insertNote.run(id, login.body?.user.id, inbox.id);
        }
      })();
      database
        .query("UPDATE notes SET deleted_at = NULL WHERE id = ? AND user_id = ?")
        .run(deletedIds[0], login.body?.user.id);
      const active = await request(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({ title: "Active", contentMarkdown: "activeneedle" }),
        },
        login.cookie,
      );
      const other = await request(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({ title: "Other trash", contentMarkdown: "otherneedle" }),
        },
        otherLogin.cookie,
        otherEnvironment,
      );
      await request(
        `/api/notes/${deletedIds[0]}`,
        { method: "PATCH", body: JSON.stringify({ version: 1, deleted: true }) },
        login.cookie,
      );
      await request(
        `/api/notes/${other.body?.note.id}`,
        { method: "PATCH", body: JSON.stringify({ version: 1, deleted: true }) },
        otherLogin.cookie,
        otherEnvironment,
      );
      const beforeCounts = await request("/api/notebooks", {}, login.cookie);
      const list = await request("/api/notes?view=trash", {}, login.cookie);
      expect(list.body?.notes).toHaveLength(100);
      expect(list.body?.total).toBe(deletedIds.length);
      const imageAssetId = crypto.randomUUID();
      const storagePath = `${login.body?.user.id}/${imageAssetId}.png`;
      await mkdir(join(assetRoot, login.body?.user.id), { recursive: true });
      await Bun.write(join(assetRoot, storagePath), "trash attachment");
      database
        .query(
          "INSERT INTO image_assets (id, user_id, note_id, storage_path, original_name, mime_type, byte_size, width, height, document_order, created_at) VALUES (?, ?, ?, ?, 'trash.png', 'image/png', 16, 1, 1, NULL, 1)",
        )
        .run(imageAssetId, login.body?.user.id, deletedIds[1], storagePath);

      const snapshot = await request("/api/trash", {}, login.cookie);
      expect(snapshot.body?.total).toBe(deletedIds.length);
      expect(
        (await request("/api/trash", { method: "DELETE" }, login.cookie)).response.status,
      ).toBe(400);
      database.query("UPDATE notes SET version = version + 1 WHERE id = ?").run(deletedIds[0]);
      const stale = await request(
        "/api/trash",
        { method: "DELETE", headers: { "X-Trash-Revision": snapshot.body?.revision } },
        login.cookie,
      );
      expect(stale.response.status).toBe(409);
      expect(stale.body?.error.code).toBe("VERSION_CONFLICT");
      expect(await Bun.file(join(assetRoot, storagePath)).exists()).toBe(true);
      const unauthorized = await request("/api/trash", { method: "DELETE" });
      expect(unauthorized.response.status).toBe(401);
      expect((await request("/api/notes?view=trash", {}, login.cookie)).body?.total).toBe(
        deletedIds.length,
      );

      const emptied = await emptyTrash(login.cookie);
      expect(emptied.response.status).toBe(200);
      expect(emptied.body?.ok).toBe(true);
      expect(emptied.body?.deletedCount).toBe(deletedIds.length);
      expect(emptied.body).not.toHaveProperty("deletedIds");
      expect(await Bun.file(join(assetRoot, storagePath)).exists()).toBe(false);
      expect(
        database.query("SELECT id FROM image_assets WHERE id = ?").get(imageAssetId),
      ).toBeNull();
      expect((await request("/api/notes?view=trash", {}, login.cookie)).body).toEqual({
        notes: [],
        total: 0,
      });
      expect(
        database.query("SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?").all("trashneedle"),
      ).toHaveLength(0);
      const afterCounts = (await request("/api/notebooks", {}, login.cookie)).body
        ?.notebooks as Array<{ id: string; count: number; totalCount: number }>;
      const beforeNotebooks = beforeCounts.body?.notebooks as Array<{
        id: string;
        count: number;
        totalCount: number;
      }>;
      expect(afterCounts.map(({ id, count }) => ({ id, count }))).toEqual(
        beforeNotebooks.map(({ id, count }) => ({ id, count })),
      );
      for (const notebook of afterCounts) {
        const before = beforeNotebooks.find((candidate) => candidate.id === notebook.id)!;
        expect(notebook.totalCount).toBe(before.totalCount - deletedIds.length);
      }
      expect(
        (await request(`/api/notes/${active.body?.note.id}`, {}, login.cookie)).response.status,
      ).toBe(200);
      expect(
        (await request("/api/notes?view=all&query=activeneedle", {}, login.cookie)).body?.total,
      ).toBe(1);
      expect(
        (
          await request(
            "/api/notes?view=trash&query=otherneedle",
            {},
            otherLogin.cookie,
            otherEnvironment,
          )
        ).body?.total,
      ).toBe(1);
      expect((await emptyTrash(login.cookie)).body).toEqual({
        ok: true,
        deletedCount: 0,
      });
    },
  );

  test("rolls back notes and full-text entries together when emptying trash fails", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "Rollback", contentMarkdown: "rollbackneedle" }),
      },
      login.cookie,
    );
    const id = created.body?.note.id;
    await request(
      `/api/notes/${id}`,
      { method: "PATCH", body: JSON.stringify({ version: 1, deleted: true }) },
      login.cookie,
    );
    database.exec(
      "CREATE TEMP TRIGGER fail_trash_delete BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'simulated delete failure'); END",
    );
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const emptied = await emptyTrash(login.cookie);
      expect(emptied.response.status).toBe(500);
      expect(emptied.body?.error.code).toBe("INTERNAL_ERROR");
    } finally {
      log.mockRestore();
    }
    expect(
      (await request(`/api/notes/${id}`, {}, login.cookie)).body?.note.deletedAt,
    ).not.toBeNull();
    expect(
      (await request("/api/notes?view=trash&query=rollbackneedle", {}, login.cookie)).body?.total,
    ).toBe(1);
  });

  test("removes sharing routes and rejects the shared list view", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const created = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "私有笔记", contentMarkdown: "正文" }) },
      login.cookie,
    );
    const noteId = created.body?.note.id;
    for (const path of [
      `/api/notes/${noteId}/shares`,
      "/api/shares/unused-token",
      "/api/share-assets/unused-token/unused-image",
    ]) {
      const response = await request(path, {}, login.cookie);
      expect(response.response.status).toBe(404);
      expect(response.body?.error.code).toBe("NOT_FOUND");
    }
    expect(
      (await request(`/api/notes/${noteId}/shares`, { method: "POST", body: "{}" }, login.cookie))
        .response.status,
    ).toBe(404);
    for (const path of [
      "/api/shares/unused-token",
      "/api/share-assets/unused-token/unused-image",
    ]) {
      expect((await request(path)).response.status).toBe(404);
    }
    expect((await request(`/api/notes/${noteId}/shares`)).response.status).toBe(401);
    for (const path of ["/share/unused-token", "/unknown-page"]) {
      const response = await handleRequest(new Request(`http://xiangying.test${path}`), {
        database,
        environment,
        clientRoot: "dist/client",
        assetRoot,
      });
      expect(response.status).toBe(404);
    }
    const invalidView = await request("/api/notes?view=shared", {}, login.cookie);
    expect(invalidView.response.status).toBe(400);
    expect(invalidView.body?.error.code).toBe("INVALID_VIEW");
    expect(
      (await request(`/api/notes/${noteId}`, {}, login.cookie)).body?.note.contentMarkdown,
    ).toBe("正文");
  });

  test("rejects unknown list views and stores blank titles as empty", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });

    const invalidView = await request("/api/notes?view=bogus", {}, login.cookie);
    expect(invalidView.response.status).toBe(400);
    expect(invalidView.body?.error.code).toBe("INVALID_VIEW");

    const blank = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "   " }) },
      login.cookie,
    );
    expect(blank.response.status).toBe(201);
    expect(blank.body?.note.title).toBe("");

    const padded = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "  保留空格  " }) },
      login.cookie,
    );
    expect(padded.body?.note.title).toBe("  保留空格  ");

    const renamed = await request(
      `/api/notes/${padded.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: padded.body?.note.version, title: " \t " }),
      },
      login.cookie,
    );
    expect(renamed.response.status).toBe(200);
    expect(renamed.body?.note.title).toBe("");
  });

  test("keeps active sessions alive while still expiring inactive sessions", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect(login.response.status).toBe(200);
    expect(login.response.headers.get("Set-Cookie")).toContain("Max-Age=34560000");

    const nearExpiry = Math.floor(Date.now() / 1000) + 60;
    database.query("UPDATE sessions SET expires_at = ?").run(nearExpiry);
    const active = await request("/api/me", {}, login.cookie);
    const refreshed = database.query("SELECT expires_at FROM sessions").get() as {
      expires_at: number;
    } | null;
    expect(active.response.status).toBe(200);
    expect(active.response.headers.get("Set-Cookie")).toContain("Max-Age=34560000");
    expect(refreshed?.expires_at ?? 0).toBeGreaterThan(nearExpiry + 60 * 60 * 24 * 20);

    database.query("UPDATE sessions SET expires_at = 0").run();
    const expired = await request("/api/me", {}, login.cookie);
    expect(expired.response.status).toBe(401);
  });

  test("bootstraps the workspace with the current session and renews its expiry", async () => {
    const path = "/api/bootstrap?session=1";
    const unconfigured = await request(path, {}, undefined, {});
    expect(unconfigured.response.status).toBe(200);
    expect(unconfigured.body).toEqual({ configured: false });
    expect(unconfigured.cookie).toBeUndefined();

    const signedOut = await request(path);
    expect(signedOut.response.status).toBe(401);
    expect(signedOut.body?.error.code).toBe("UNAUTHENTICATED");
    expect(signedOut.cookie).toBeUndefined();

    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect(login.response.status).toBe(200);
    const nearExpiry = Math.floor(Date.now() / 1000) + 60;
    database.query("UPDATE sessions SET expires_at = ?").run(nearExpiry);
    const active = await request(path, {}, login.cookie);
    expect(active.response.status).toBe(200);
    expect(active.body).toEqual({ configured: true, user: login.body?.user });
    expect(active.cookie).toBe(login.cookie);
    expect(active.response.headers.get("Cache-Control")).toBe("no-store");
    const refreshed = database
      .query<{ expires_at: number }, []>("SELECT expires_at FROM sessions")
      .get();
    expect(refreshed?.expires_at ?? 0).toBeGreaterThan(nearExpiry);

    database.query("UPDATE sessions SET expires_at = 0").run();
    expect((await request(path, {}, login.cookie)).response.status).toBe(401);
  });

  test("revokes existing sessions when the environment password changes", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect(login.response.status).toBe(200);

    const rotatedEnvironment = {
      ...environment,
      XIANGYING_PASSWORD: "a replacement passphrase 5678",
    };
    const oldSession = await request("/api/me", {}, login.cookie, rotatedEnvironment);
    expect(oldSession.response.status).toBe(401);
    expect(database.query("SELECT COUNT(*) AS count FROM sessions").get()).toEqual({ count: 0 });

    const newLogin = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({
          username: "owner",
          password: rotatedEnvironment.XIANGYING_PASSWORD,
        }),
      },
      undefined,
      rotatedEnvironment,
    );
    expect(newLogin.response.status).toBe(200);
    expect(
      (await request("/api/me", {}, newLogin.cookie, rotatedEnvironment)).response.status,
    ).toBe(200);
  });

  test("rejects cookie-authenticated writes from another origin on the same site", async () => {
    const login = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
      },
      undefined,
      environment,
      "https://notes.example.com",
    );
    expect(login.response.status).toBe(200);

    const body = JSON.stringify({ title: "cross-origin-created" });
    const blocked = await request(
      "/api/notes",
      {
        method: "POST",
        headers: { Origin: "https://evil.example.com", "Content-Type": "text/plain" },
        body,
      },
      login.cookie,
      environment,
      "https://notes.example.com",
    );
    expect(blocked.response.status).toBe(403);
    expect(blocked.body?.error.code).toBe("FORBIDDEN_ORIGIN");
    expect(database.query("SELECT COUNT(*) AS count FROM notes").get()).toEqual({ count: 1 });

    const withoutOrigin = await request(
      "/api/notes",
      {
        method: "POST",
        headers: { "Sec-Fetch-Site": "same-site", "Content-Type": "text/plain" },
        body,
      },
      login.cookie,
      environment,
      "https://notes.example.com",
    );
    expect(withoutOrigin.response.status).toBe(403);

    const blockedLogout = await request(
      "/api/auth/logout",
      {
        method: "POST",
        headers: { Origin: "https://evil.example.com" },
      },
      login.cookie,
      environment,
      "https://notes.example.com",
    );
    expect(blockedLogout.response.status).toBe(403);

    const allowed = await request(
      "/api/notes",
      {
        method: "POST",
        headers: { Origin: "https://notes.example.com", "Content-Type": "application/json" },
        body,
      },
      login.cookie,
      environment,
      "https://notes.example.com",
    );
    expect(allowed.response.status).toBe(201);
  });

  test("logout revokes only the current session without broad cookie clearing", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: environment.XIANGYING_USERNAME,
        password: environment.XIANGYING_PASSWORD,
      }),
    });
    expect(login.response.status).toBe(200);
    const logout = await request("/api/auth/logout", { method: "POST" }, login.cookie);
    expect(logout.response.status).toBe(200);
    expect(logout.response.headers.get("Clear-Site-Data")).toBeNull();
    const reuse = await request("/api/notes", {}, login.cookie);
    expect(reuse.response.status).toBe(401);
  });

  test("rejects invalid credentials and missing environment configuration", async () => {
    const wrong = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: "wrong passphrase 1234" }),
    });
    expect(wrong.response.status).toBe(401);
    expect(wrong.body?.error.code).toBe("INVALID_CREDENTIALS");

    const unconfigured = { XIANGYING_USERNAME: undefined, XIANGYING_PASSWORD: undefined };
    const bootstrap = await request("/api/bootstrap", {}, undefined, unconfigured);
    expect(bootstrap.body?.configured).toBe(false);
    const missing = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
      },
      undefined,
      unconfigured,
    );
    expect(missing.response.status).toBe(503);
    expect(missing.body?.error.code).toBe("AUTH_NOT_CONFIGURED");
  });

  test("accepts passwords longer than the legacy login limit", async () => {
    const longPassword = "long-password-".repeat(30);
    const longPasswordEnvironment = { ...environment, XIANGYING_PASSWORD: longPassword };
    const login = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username: "owner", password: longPassword }),
      },
      undefined,
      longPasswordEnvironment,
    );

    expect(login.response.status).toBe(200);
    expect(login.body?.user.username).toBe("owner");
  });

  test("rate limits repeated login failures without trusting spoofed proxy headers", async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const failed = await request("/api/auth/login", {
        method: "POST",
        headers: { "X-Forwarded-For": `198.51.100.${attempt + 1}` },
        body: JSON.stringify({ username: "owner", password: "wrong passphrase 1234" }),
      });
      expect(failed.response.status).toBe(401);
    }
    const blocked = await request("/api/auth/login", {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.99" },
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect(blocked.response.status).toBe(429);
    expect(blocked.body?.error.code).toBe("TOO_MANY_LOGIN_ATTEMPTS");
    expect(blocked.response.headers.get("Retry-After")).toBeTruthy();
  });

  test("limits password spraying across changing usernames from one client address", async () => {
    const addressKey = loginClientKey(
      new Request("http://xiangying.test/api/auth/login", { method: "POST" }),
      environment,
      clientAddress,
    );
    const startedAt = Math.floor(Date.now() / 1000);
    for (let attempt = 0; attempt < LOGIN_ADDRESS_MAX_FAILURES - 1; attempt += 1)
      recordFailedLogin(database, addressKey, startedAt, "login_address");

    const failed = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "unknown-0", password: "wrong passphrase 1234" }),
    });
    expect(failed.response.status).toBe(401);

    const blocked = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    expect(blocked.response.status).toBe(429);
    expect(blocked.response.headers.get("Retry-After")).toBeTruthy();
  });

  test("automatically signs in with the development test account", async () => {
    const devEnvironment = {
      ...environment,
      NODE_ENV: "development",
      XIANGYING_DEV_AUTO_LOGIN: "true",
    };
    const bootstrap = await request("/api/bootstrap", {}, undefined, devEnvironment);
    expect(bootstrap.response.status).toBe(200);
    expect(bootstrap.body?.configured).toBe(true);
    expect(bootstrap.cookie).toMatch(/^xiangying_session=/);

    const me = await request("/api/me", {}, bootstrap.cookie, devEnvironment);
    expect(me.response.status).toBe(200);
    expect(me.body?.user.username).toBe("owner");
  });

  test("creates and returns the development workspace session in one request", async () => {
    const devEnvironment = {
      ...environment,
      NODE_ENV: "development",
      XIANGYING_DEV_AUTO_LOGIN: "true",
    };
    const path = "/api/bootstrap?session=1";
    const bootstrap = await request(path, {}, undefined, devEnvironment);
    expect(bootstrap.response.status).toBe(200);
    expect(bootstrap.body?.configured).toBe(true);
    expect(bootstrap.body?.user.username).toBe("owner");
    expect(bootstrap.cookie).toMatch(/^xiangying_session=/);

    const reload = await request(path, {}, bootstrap.cookie, devEnvironment);
    expect(reload.body).toEqual(bootstrap.body);
    expect(reload.cookie).toBe(bootstrap.cookie);
    expect(database.query("SELECT COUNT(*) AS count FROM sessions").get()).toEqual({ count: 1 });
    expect((await request("/api/bootstrap", {}, reload.cookie, devEnvironment)).body).toEqual({
      configured: true,
    });
  });

  test("exports only the selected note as Markdown with a safe UTF-8 filename", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const content = "# 今日记录\n\n保留原始 Markdown **格式**。";
    const firstNote = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "周报/2026.md", contentMarkdown: content }),
      },
      login.cookie,
    );
    const otherNote = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "汉".repeat(100), contentMarkdown: "不应被一起导出" }),
      },
      login.cookie,
    );
    expect(firstNote.response.status).toBe(201);
    expect(otherNote.response.status).toBe(201);
    const longName = await handleRequest(
      new Request("http://xiangying.test/api/notes/" + otherNote.body?.note.id + "/export", {
        headers: { Cookie: login.cookie ?? "" },
      }),
      { database, environment, clientRoot: "dist/client", assetRoot },
    );
    const disposition = decodeURIComponent(longName.headers.get("Content-Disposition")!);
    expect(disposition).toEndWith("汉".repeat(60) + ".md");
    expect(disposition).not.toContain("汉".repeat(61));

    const response = await handleRequest(
      new Request(`http://xiangying.test/api/notes/${firstNote.body?.note.id}/export`, {
        headers: { Cookie: login.cookie ?? "" },
      }),
      { database, environment, clientRoot: "dist/client", assetRoot },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toContain(
      "filename*=UTF-8''%E5%91%A8%E6%8A%A5_2026.md",
    );
    expect(await response.text()).toBe(content);
  });

  test("exports the user's trashed note but not another user's note", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const created = await request(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "私有笔记", contentMarkdown: "content" }) },
      login.cookie,
    );
    expect(created.response.status).toBe(201);
    const trashed = await request(
      `/api/notes/${created.body?.note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: created.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    expect(trashed.response.status).toBe(200);

    database
      .query(
        "INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("other-user", "other", "hash", "salt", 1);
    database
      .query(
        "INSERT INTO notebooks (id, user_id, name, is_system, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)",
      )
      .run("other-notebook", "other-user", "收件箱");
    const otherNoteId = crypto.randomUUID();
    database
      .query(
        "INSERT INTO notes (id, user_id, notebook_id, title, content_markdown, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1)",
      )
      .run(otherNoteId, "other-user", "other-notebook", "其他用户笔记", "secret");

    const trashedExport = await handleRequest(
      new Request(`http://xiangying.test/api/notes/${created.body?.note.id}/export`, {
        headers: { Cookie: login.cookie ?? "" },
      }),
      { database, environment, clientRoot: "dist/client", assetRoot },
    );
    expect(trashedExport.status).toBe(200);
    expect(await trashedExport.text()).toBe("content");

    const otherUserExport = await handleRequest(
      new Request(`http://xiangying.test/api/notes/${otherNoteId}/export`, {
        headers: { Cookie: login.cookie ?? "" },
      }),
      { database, environment, clientRoot: "dist/client", assetRoot },
    );
    expect(otherUserExport.status).toBe(404);
    expect((await otherUserExport.json()).error.code).toBe("NOTE_NOT_FOUND");
  });

  test("removes the all-notes ZIP export endpoint", async () => {
    const response = await handleRequest(new Request("http://xiangying.test/api/export"), {
      database,
      environment,
      clientRoot: "dist/client",
      assetRoot,
    });
    expect(response.status).toBe(404);
  });

  test("finds long note content with short search and synchronizes updates and deletion", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });

    const longContent = `${Array.from({ length: 600 }, (_, index) =>
      String.fromCodePoint(0x4e00 + index),
    ).join(" ")} ${"甲".repeat(40_100)} 靐靐`;
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "长正文短词搜索", contentMarkdown: longContent }),
      },
      login.cookie,
    );

    expect(created.response.status).toBe(201);
    const noteId = created.body?.note.id;
    const search = (term: string) =>
      request(`/api/notes?view=all&query=${encodeURIComponent(term)}`, {}, login.cookie);
    expect((await search("靐靐")).body?.notes.map((note: { id: string }) => note.id)).toContain(
      noteId,
    );

    const updated = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: created.body?.note.version, contentMarkdown: "龘龘" }),
      },
      login.cookie,
    );
    expect(updated.response.status).toBe(200);
    expect((await search("靐靐")).body?.notes.map((note: { id: string }) => note.id)).not.toContain(
      noteId,
    );
    expect((await search("龘龘")).body?.notes.map((note: { id: string }) => note.id)).toContain(
      noteId,
    );

    const trashed = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: updated.body?.note.version, deleted: true }),
      },
      login.cookie,
    );
    expect(trashed.response.status).toBe(200);
    const deleted = await request(
      `/api/notes/${noteId}`,
      { method: "DELETE", body: JSON.stringify({ version: trashed.body?.note.version }) },
      login.cookie,
    );
    expect(deleted.response.status).toBe(200);
    expect((await search("龘龘")).body?.notes.map((note: { id: string }) => note.id)).not.toContain(
      noteId,
    );
  });

  test("matches Unicode case-fold variants through trigram search", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "owner", password: environment.XIANGYING_PASSWORD }),
    });
    const created = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "Unicode 搜索", contentMarkdown: "xაy" }),
      },
      login.cookie,
    );
    expect(created.response.status).toBe(201);

    const search = await request(
      `/api/notes?view=all&query=${encodeURIComponent("xᲐy")}`,
      {},
      login.cookie,
    );
    expect(search.response.status).toBe(200);
    expect(search.body?.notes.map((note: { id: string }) => note.id)).toContain(
      created.body?.note.id,
    );

    const finalSigma = await request(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({ title: "Sigma 搜索", contentMarkdown: "xςy" }),
      },
      login.cookie,
    );
    const sigmaSearch = await request(
      `/api/notes?view=all&query=${encodeURIComponent("xσy")}`,
      {},
      login.cookie,
    );
    expect(sigmaSearch.body?.notes.map((note: { id: string }) => note.id)).toContain(
      finalSigma.body?.note.id,
    );
  });

  test("reclaims physical SQLite file size on disk after permanently deleting notes", async () => {
    const tempDbPath = join(tmpdir(), `xiangying-test-${crypto.randomUUID()}.sqlite`);
    const fileDb = await openDatabase(tempDbPath);
    await applyMigrations(fileDb);

    try {
      expect(
        (fileDb.query("PRAGMA auto_vacuum;").get() as { auto_vacuum: number }).auto_vacuum,
      ).toBe(2);

      fileDb
        .query(
          "INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('test-user', 'test', 'hash', 'salt', 1)",
        )
        .run();
      fileDb
        .query(
          "INSERT INTO notebooks (id, user_id, name, is_system, created_at, updated_at) VALUES ('test-nb', 'test-user', 'Inbox', 1, 1, 1)",
        )
        .run();
      const insert = fileDb.query(
        "INSERT INTO notes (id, user_id, notebook_id, title, content_markdown, version, created_at, updated_at) VALUES (?, 'test-user', 'test-nb', ?, ?, 1, 1, 1)",
      );

      const bigContent = "磁盘回收测试内容数据，包含大量文本用于撑大物理文件。".repeat(200);
      const insertedIds: string[] = [];
      fileDb.transaction(() => {
        for (let i = 0; i < 50; i++) {
          const id = crypto.randomUUID();
          insertedIds.push(id);
          insert.run(id, `批量笔记 ${i}`, bigContent);
        }
      })();

      fileDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      const populatedSize = (await Bun.file(tempDbPath).stat()).size;
      expect(populatedSize).toBeGreaterThan(100 * 1024);

      // Soft delete: file size should NOT shrink
      fileDb
        .query(
          "UPDATE notes SET deleted_at = 1 WHERE id IN (" +
            insertedIds.map(() => "?").join(",") +
            ")",
        )
        .run(...insertedIds);
      fileDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      const softDeletedSize = (await Bun.file(tempDbPath).stat()).size;
      expect(softDeletedSize).toBe(populatedSize);

      fileDb.query("DELETE FROM notes WHERE deleted_at IS NOT NULL").run();
      reclaimDatabaseSpace(fileDb);

      const reclaimedSize = (await Bun.file(tempDbPath).stat()).size;
      expect(reclaimedSize).toBeLessThan(populatedSize);
      expect(
        (fileDb.query("PRAGMA freelist_count;").get() as { freelist_count: number }).freelist_count,
      ).toBe(0);
    } finally {
      fileDb.close();
      await rm(tempDbPath, { force: true });
      await rm(`${tempDbPath}-wal`, { force: true });
      await rm(`${tempDbPath}-shm`, { force: true });
    }
  });

  test("allows trusted reverse proxy HTTPS origins without PUBLIC_URL and validates note/kanban edge cases", async () => {
    const proxyEnv = {
      ...environment,
      TRUST_PROXY: "true",
      TRUSTED_PROXY_ADDRESSES: "10.0.0.2",
    };
    const login = await request(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({
          username: environment.XIANGYING_USERNAME,
          password: environment.XIANGYING_PASSWORD,
        }),
      },
      undefined,
      proxyEnv,
    );
    expect(login.response.status).toBe(200);

    const proxiedCreate = await handleRequest(
      new Request("http://127.0.0.1:3000/api/notes", {
        method: "POST",
        headers: {
          Cookie: login.cookie ?? "",
          Origin: "https://notes.example.com",
          "X-Forwarded-Proto": "https",
          "X-Forwarded-Host": "notes.example.com",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title: "Proxy Note", contentMarkdown: "Hello" }),
      }),
      {
        database,
        environment: proxyEnv,
        clientRoot: "dist/client",
        assetRoot,
        clientAddress: "10.0.0.2",
      },
    );
    expect(proxiedCreate.status).toBe(201);
    const created = (await proxiedCreate.json()) as { note: { id: string } };
    const noteId = created.note.id;

    // Malformed JSON on PATCH /api/notes/:id returns 400 INVALID_JSON instead of VERSION_REQUIRED
    const malformedPatch = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{bad json",
      },
      login.cookie,
    );
    expect(malformedPatch.response.status).toBe(400);
    expect(malformedPatch.body?.error.code).toBe("INVALID_JSON");

    const nullPatch = await request(
      `/api/notes/${noteId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "null",
      },
      login.cookie,
    );
    expect(nullPatch.response.status).toBe(400);
    expect(nullPatch.body?.error.code).toBe("INVALID_NOTE");

    const uppercaseExport = await handleRequest(
      new Request(`http://xiangying.test/api/notes/${noteId.toUpperCase()}/export`, {
        headers: { Cookie: login.cookie ?? "" },
      }),
      { database, environment, clientRoot: "dist/client", assetRoot, clientAddress },
    );
    expect(uppercaseExport.status).toBe(200);
    expect(await uppercaseExport.text()).toBe("Hello");

    // Invalid sortOrder on POST /api/kanban/cards returns 400 INVALID_ARGUMENT
    const badKanbanOrder = await request(
      "/api/kanban/cards",
      {
        method: "POST",
        body: JSON.stringify({ noteId, status: "inbox", sortOrder: "abc" }),
      },
      login.cookie,
    );
    expect(badKanbanOrder.response.status).toBe(400);
    expect(badKanbanOrder.body?.error.code).toBe("INVALID_ARGUMENT");
  });

  test("rate limits semantic search requests after the per-user budget", async () => {
    let embeds = 0;
    const embeddingServer = Bun.serve({
      port: 0,
      fetch: () => {
        embeds++;
        return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
      },
    });
    const semanticEnvironment = {
      ...environment,
      XIANGYING_EMBEDDING_URL: String(embeddingServer.url),
      XIANGYING_EMBEDDING_MODEL: "test",
      XIANGYING_EMBEDDING_QUERY_CACHE: "0",
    };
    try {
      const login = await request(
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({
            username: environment.XIANGYING_USERNAME,
            password: environment.XIANGYING_PASSWORD,
          }),
        },
        undefined,
        semanticEnvironment,
      );
      for (let index = 0; index < SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS; index++) {
        const search = await request(
          "/api/notes/semantic-search",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query: "测试" }),
          },
          login.cookie,
          semanticEnvironment,
        );
        expect(search.response.status).toBe(200);
      }
      const limited = await request(
        "/api/notes/semantic-search",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "测试" }),
        },
        login.cookie,
        semanticEnvironment,
      );
      expect(limited.response.status).toBe(429);
      expect(limited.body?.error.code).toBe("TOO_MANY_SEMANTIC_SEARCHES");
      expect(embeds).toBe(SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS);
    } finally {
      await embeddingServer.stop(true);
    }
  });
});

test("restore rechecks all versions after preparing tasks and rolls back the entire batch", async () => {
  const { cookie } = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      username: environment.XIANGYING_USERNAME,
      password: environment.XIANGYING_PASSWORD,
    }),
  });
  const create = async (title: string) =>
    (
      await request(
        "/api/notes",
        { method: "POST", body: JSON.stringify({ title, contentMarkdown: "- [ ] 未完成" }) },
        cookie,
      )
    ).body!.note.id as string;
  const ids = [await create("第一篇"), await create("第二篇")];
  const batch = (deleted: boolean) =>
    request(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({
          deleted,
          notes: ids.map((id) => ({ id, version: deleted ? 1 : 2 })),
        }),
      },
      cookie,
    );
  expect((await batch(true)).response.status).toBe(200);
  const read = database.query.bind(database);
  let prepared = false;
  const query = spyOn(database, "query").mockImplementation((sql) => {
    if (sql.includes("SELECT content_markdown body FROM notes")) prepared = true;
    if (prepared && sql.includes("SELECT id, deleted_at, version, notebook_id"))
      read("UPDATE notes SET version=version+1 WHERE id=?").run(ids[1]);
    return read(sql);
  });
  try {
    const result = await batch(false);
    expect(result.response.status).toBe(409);
    expect(result.body?.error.code).toBe("VERSION_CONFLICT");
    expect(result.body?.error.conflictIds).toEqual([ids[1]]);
    expect(
      read("SELECT count(*) n FROM notes WHERE id IN (?,?) AND deleted_at IS NOT NULL").get(...ids),
    ).toEqual({ n: 2 });
    expect(read("SELECT count(*) n FROM note_tasks WHERE note_id IN (?,?)").get(...ids)).toEqual({
      n: 0,
    });
  } finally {
    query.mockRestore();
  }
});
