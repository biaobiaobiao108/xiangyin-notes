import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type SqliteDatabase } from "../server/db";
import { handleRequest } from "../server/index";

let database: SqliteDatabase;
let assetRoot: string;
const environment: Record<string, string | undefined> = {
  XIANGYING_USERNAME: "owner",
  XIANGYING_PASSWORD: "a long passphrase 1234",
};

beforeEach(async () => {
  database = await openDatabase(":memory:");
  assetRoot = join(tmpdir(), `xiangying-kanban-assets-${crypto.randomUUID()}`);
});

afterEach(async () => {
  database.close();
  await rm(assetRoot, { recursive: true, force: true });
});

async function api(path: string, init: RequestInit = {}, cookie?: string) {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) headers.set("Origin", "http://localhost");
  if (cookie) headers.set("Cookie", cookie);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return handleRequest(new Request(`http://localhost${path}`, { ...init, headers }), {
    database,
    environment,
    assetRoot,
    clientAddress: "127.0.0.1",
  });
}

async function login() {
  const response = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      username: "owner",
      password: "a long passphrase 1234",
    }),
  });
  const cookie = response.headers.get("Set-Cookie");
  expect(cookie).toBeTruthy();
  return cookie!;
}

describe("Kanban API", () => {
  test("rejects unsafe orders and appends after legacy extreme positions", async () => {
    const cookie = await login();
    const create = async (title: string, kanbanStatus?: string) => {
      const response = await api(
        "/api/notes",
        { method: "POST", body: JSON.stringify({ title, kanbanStatus }) },
        cookie,
      );
      expect(response.status).toBe(201);
      return (await response.json()).note.id as string;
    };
    const a = await create("A", "doing");
    const b = await create("B");
    const add = (sortOrder?: number) =>
      api(
        "/api/kanban/cards",
        { method: "POST", body: JSON.stringify({ noteId: b, status: "doing", sortOrder }) },
        cookie,
      );
    expect((await add(1e20)).status).toBe(400);
    database.query("UPDATE kanban_cards SET sort_order=1e20 WHERE note_id=?").run(a);
    const response = await add();
    expect(response.status).toBe(201);
    const { card } = await response.json();
    const patch = await api(
      `/api/kanban/cards/${b}`,
      {
        method: "PATCH",
        body: JSON.stringify({ sortOrder: -1e20, expectedUpdatedAt: card.updatedAt }),
      },
      cookie,
    );
    expect(patch.status).toBe(400);
    const c = await create("C", "doing");
    const list = await api("/api/kanban/cards?status=doing", {}, cookie);
    expect((await list.json()).cards).toMatchObject([
      { noteId: a, sortOrder: 1000 },
      { noteId: b, sortOrder: 2000, updatedAt: card.updatedAt },
      { noteId: c, sortOrder: 3000 },
    ]);
  });

  test("resolves a requested neighbor after another client reorders the target column", async () => {
    const cookie = await login();
    const createCard = async (title: string, kanbanStatus: string) => {
      const response = await api(
        "/api/notes",
        { method: "POST", body: JSON.stringify({ title, kanbanStatus }) },
        cookie,
      );
      expect(response.status).toBe(201);
      return (await response.json()).card as { noteId: string; updatedAt: number };
    };
    const first = await createCard("A", "doing");
    const anchor = await createCard("B", "doing");
    const moved = await createCard("X", "inbox");
    const patchCard = (noteId: string, body: object) =>
      api(`/api/kanban/cards/${noteId}`, { method: "PATCH", body: JSON.stringify(body) }, cookie);

    const reordered = await patchCard(anchor.noteId, {
      status: "doing",
      beforeNoteId: first.noteId,
      expectedUpdatedAt: anchor.updatedAt,
    });
    expect(reordered.status).toBe(200);

    const response = await patchCard(moved.noteId, {
      status: "doing",
      sortOrder: 1500,
      beforeNoteId: anchor.noteId,
      expectedUpdatedAt: moved.updatedAt,
    });
    expect(response.status).toBe(200);
    const listed = await api("/api/kanban?status=doing", { method: "GET" }, cookie);
    expect((await listed.json()).cards.map((card: { noteId: string }) => card.noteId)).toEqual([
      moved.noteId,
      anchor.noteId,
      first.noteId,
    ]);

    const { card } = await response.json();
    const firstPage = await api("/api/kanban?status=doing&limit=2", {}, cookie);
    const page = await firstPage.json();
    expect(page.hasMore).toBe(true);
    expect(page.cards.map((item: { noteId: string }) => item.noteId)).toEqual([
      moved.noteId,
      anchor.noteId,
    ]);
    const afterAnchor = await patchCard(moved.noteId, {
      status: "doing",
      afterNoteId: anchor.noteId,
      expectedUpdatedAt: card.updatedAt,
    });
    expect(afterAnchor.status).toBe(200);
    const allCards = await api("/api/kanban?status=doing", {}, cookie);
    expect((await allCards.json()).cards.map((item: { noteId: string }) => item.noteId)).toEqual([
      anchor.noteId,
      moved.noteId,
      first.noteId,
    ]);

    const missingAnchor = await patchCard(moved.noteId, {
      status: "inbox",
      sortOrder: 1,
      beforeNoteId: anchor.noteId,
      expectedUpdatedAt: (await afterAnchor.json()).card.updatedAt,
    });
    expect(missingAnchor.status).toBe(409);
    expect((await missingAnchor.json()).error.code).toBe("KANBAN_POSITION_CHANGED");
  });

  test("rejects moves of trashed notes and preserves the card when the note is restored", async () => {
    const cookie = await login();
    const created = await api(
      "/api/notes",
      { method: "POST", body: JSON.stringify({ title: "回收站卡片", kanbanStatus: "doing" }) },
      cookie,
    );
    expect(created.status).toBe(201);
    const { note, card } = await created.json();
    const patch = (path: string, body: object) =>
      api(path, { method: "PATCH", body: JSON.stringify(body) }, cookie);
    const path = `/api/notes/${note.id}`;
    const trashed = await patch(path, { version: note.version, deleted: true });
    expect(trashed.status).toBe(200);

    for (const position of [{ sortOrder: 42 }, { beforeNoteId: null }]) {
      const moved = await patch(`/api/kanban/cards/${note.id}`, {
        status: "inbox",
        expectedUpdatedAt: card.updatedAt,
        ...position,
      });
      expect(moved.status).toBe(409);
      expect((await moved.json()).error.code).toBe("KANBAN_CARD_CHANGED");
    }

    const restored = await patch(path, {
      version: (await trashed.json()).note.version,
      deleted: false,
    });
    expect(restored.status).toBe(200);
    const listed = await api(`/api/kanban?noteId=${note.id}`, { method: "GET" }, cookie);
    expect((await listed.json()).cards).toMatchObject([
      { noteId: note.id, status: "doing", updatedAt: card.updatedAt },
    ]);
  });

  test("rebalances equal sort values and places the card before its requested neighbor", async () => {
    const cookie = await login();
    const user = database.query("SELECT id FROM users WHERE username = 'owner'").get() as {
      id: string;
    };
    const notebook = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()].sort();
    for (const id of ids) {
      database
        .query(
          "INSERT INTO notes (id,user_id,notebook_id,title,title_normalized,content_markdown,version,created_at,updated_at) VALUES (?,?,?,?,?,'',1,1,1)",
        )
        .run(id, user.id, notebook.id, id, id);
      database
        .query(
          "INSERT INTO kanban_cards (note_id,user_id,status,sort_order,created_at,updated_at) VALUES (?,?,'inbox',?,1,1)",
        )
        .run(id, user.id, id === ids[2] ? 2 : 1);
    }
    const response = await api(
      `/api/kanban/cards/${ids[2]}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          status: "inbox",
          sortOrder: 1,
          expectedUpdatedAt: 1,
          beforeNoteId: ids[1],
        }),
      },
      cookie,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).reordered).toBe(true);
    const rows = database
      .query("SELECT note_id, sort_order FROM kanban_cards WHERE user_id = ? ORDER BY sort_order")
      .all(user.id) as Array<{ note_id: string; sort_order: number }>;
    expect(rows.findIndex((row) => row.note_id === ids[2]) + 1).toBe(
      rows.findIndex((row) => row.note_id === ids[1]),
    );
    expect(new Set(rows.map((row) => row.sort_order)).size).toBe(3);
    const stale = await api(
      `/api/kanban/cards/${ids[2]}`,
      {
        method: "PATCH",
        body: JSON.stringify({ sortOrder: 1, expectedUpdatedAt: 1, beforeNoteId: ids[1] }),
      },
      cookie,
    );
    expect(stale.status).toBe(409);
  });
  test("rejects missing, blank, and non-string note IDs", async () => {
    const cookie = await login();
    for (const noteId of [undefined, null, "  ", 123, {}, []]) {
      const response = await api(
        "/api/kanban/cards",
        { method: "POST", body: JSON.stringify({ noteId }) },
        cookie,
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_ARGUMENT");
    }
  });

  test("does not return cards whose note or notebook belongs to another user", async () => {
    const cookie = await login();
    const owner = database.query("SELECT id FROM users WHERE username = ?").get("owner") as {
      id: string;
    };
    const foreignUserId = crypto.randomUUID();
    const foreignNotebookId = crypto.randomUUID();
    const foreignNoteId = crypto.randomUUID();
    const mismatchedNotebookNoteId = crypto.randomUUID();

    database
      .query(
        "INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(foreignUserId, "foreign-user", "hash", "salt", 1);
    database
      .query(
        "INSERT INTO notebooks (id, user_id, name, color, icon, is_system, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)",
      )
      .run(foreignNotebookId, foreignUserId, "外来笔记本", "#2d6a4f", "folder", 1, 1);
    database
      .query(
        "INSERT INTO notes (id, user_id, notebook_id, title, title_normalized, content_markdown, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
      )
      .run(
        foreignNoteId,
        foreignUserId,
        foreignNotebookId,
        "外来笔记",
        "外来笔记",
        "不应出现在当前用户的看板中",
        1,
        1,
      );
    database
      .query(
        "INSERT INTO kanban_cards (note_id, user_id, status, sort_order, created_at, updated_at) VALUES (?, ?, 'inbox', 100, 1, 1)",
      )
      .run(foreignNoteId, owner.id);

    database
      .query(
        "INSERT INTO notes (id, user_id, notebook_id, title, title_normalized, content_markdown, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
      )
      .run(
        mismatchedNotebookNoteId,
        owner.id,
        foreignNotebookId,
        "归属异常笔记",
        "归属异常笔记",
        "",
        1,
        1,
      );
    database
      .query(
        "INSERT INTO kanban_cards (note_id, user_id, status, sort_order, created_at, updated_at) VALUES (?, ?, 'inbox', 200, 1, 1)",
      )
      .run(mismatchedNotebookNoteId, owner.id);

    const response = await api("/api/kanban", { method: "GET" }, cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      cards: [],
      total: 0,
      hasMore: false,
      nextCursor: null,
    });
  });

  test("does not use another user's image asset as a card thumbnail", async () => {
    const cookie = await login();
    const owner = database.query("SELECT id FROM users WHERE username = ?").get("owner") as {
      id: string;
    };
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(owner.id) as { id: string };
    const foreignUserId = crypto.randomUUID();
    const noteId = crypto.randomUUID();
    const assetId = crypto.randomUUID();

    database
      .query(
        "INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(foreignUserId, "foreign-user", "hash", "salt", 1);
    database
      .query(
        "INSERT INTO notes (id, user_id, notebook_id, title, title_normalized, content_markdown, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
      )
      .run(noteId, owner.id, inbox.id, "缩略图隔离", "缩略图隔离", "", 1, 1);
    database
      .query(
        "INSERT INTO kanban_cards (note_id, user_id, status, sort_order, created_at, updated_at) VALUES (?, ?, 'inbox', 100, 1, 1)",
      )
      .run(noteId, owner.id);
    database
      .query(
        "INSERT INTO image_assets (id, user_id, note_id, storage_path, original_name, mime_type, byte_size, width, height, document_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
      )
      .run(
        assetId,
        foreignUserId,
        noteId,
        `${foreignUserId}/${assetId}.png`,
        "foreign.png",
        "image/png",
        128,
        16,
        8,
        1,
      );

    const response = await api("/api/kanban", { method: "GET" }, cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      cards: Array<{ noteId: string; note: { thumbnail: unknown } }>;
    };
    expect(body.cards).toHaveLength(1);
    expect(body.cards[0]?.noteId).toBe(noteId);
    expect(body.cards[0]?.note.thumbnail).toBeNull();
  });

  test("full kanban lifecycle: add card, move across columns, remove, trash and restore", async () => {
    const cookie = await login();

    const createNbRes = await api(
      "/api/notebooks",
      {
        method: "POST",
        body: JSON.stringify({ name: "自媒体选题", color: "#2d6a4f", icon: "folder" }),
      },
      cookie,
    );
    const { notebook } = (await createNbRes.json()) as { notebook: { id: string } };

    const note1Res = await api(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          notebookId: notebook.id,
          title: "选题 A：AI 时代工作流",
          contentMarkdown: "核心观点：简单实用。",
        }),
      },
      cookie,
    );
    const { note: note1 } = (await note1Res.json()) as { note: { id: string } };

    const note2Res = await api(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          notebookId: notebook.id,
          title: "选题 B：视频脚本结构拆解",
          contentMarkdown: "起承转合。",
        }),
      },
      cookie,
    );
    const { note: note2 } = (await note2Res.json()) as { note: { id: string } };
    const noteUpdatedAt = 1_700_000_000;
    database
      .query("UPDATE notes SET updated_at = ? WHERE id IN (?, ?)")
      .run(noteUpdatedAt, note1.id, note2.id);

    const add1Res = await api(
      "/api/kanban/cards",
      {
        method: "POST",
        body: JSON.stringify({ noteId: note1.id }),
      },
      cookie,
    );
    expect(add1Res.status).toBe(201);
    const { card: card1 } = (await add1Res.json()) as {
      card: {
        noteId: string;
        status: string;
        sortOrder: number;
        updatedAt: number;
        note: { updatedAt: number };
      };
    };
    expect(card1.noteId).toBe(note1.id);
    expect(card1.status).toBe("inbox");
    expect(card1.note.updatedAt).toBe(noteUpdatedAt);

    const add2Res = await api(
      "/api/kanban/cards",
      {
        method: "POST",
        body: JSON.stringify({ noteId: note2.id, status: "doing", sortOrder: 500 }),
      },
      cookie,
    );
    expect(add2Res.status).toBe(201);
    const { card: card2 } = (await add2Res.json()) as {
      card: { noteId: string; status: string; sortOrder: number; updatedAt: number };
    };
    expect(card2.noteId).toBe(note2.id);
    expect(card2.status).toBe("doing");
    expect(card2.sortOrder).toBe(500);

    const listRes = await api("/api/kanban", { method: "GET" }, cookie);
    expect(listRes.status).toBe(200);
    const { cards: activeCards } = (await listRes.json()) as {
      cards: Array<{ noteId: string; status: string; note: { title: string } }>;
    };
    expect(activeCards.length).toBe(2);
    expect(activeCards.find((c) => c.noteId === note1.id)?.status).toBe("inbox");
    expect(activeCards.find((c) => c.noteId === note2.id)?.status).toBe("doing");

    const filterRes = await api(`/api/kanban?notebookId=${notebook.id}`, { method: "GET" }, cookie);
    const { cards: filteredCards } = (await filterRes.json()) as { cards: unknown[] };
    expect(filteredCards.length).toBe(2);

    const patchRes = await api(
      `/api/kanban/cards/${note1.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          status: "doing",
          sortOrder: 200,
          expectedUpdatedAt: card1.updatedAt,
        }),
      },
      cookie,
    );
    expect(patchRes.status).toBe(200);
    const { card: patchedCard } = (await patchRes.json()) as {
      card: { status: string; sortOrder: number; updatedAt: number; note: { updatedAt: number } };
    };
    expect(patchedCard.status).toBe("doing");
    expect(patchedCard.sortOrder).toBe(200);
    expect(patchedCard.note.updatedAt).toBe(noteUpdatedAt);

    const doneRes = await api(
      `/api/kanban/cards/${note1.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "done", expectedUpdatedAt: patchedCard.updatedAt }),
      },
      cookie,
    );
    expect(doneRes.status).toBe(200);

    const doneListRes = await api("/api/kanban?status=done", { method: "GET" }, cookie);
    expect(doneListRes.status).toBe(200);
    const { cards: doneCards } = (await doneListRes.json()) as {
      cards: Array<{ noteId: string; status: string }>;
    };
    expect(doneCards.length).toBe(1);
    expect(doneCards[0].noteId).toBe(note1.id);
    expect(doneCards[0].status).toBe("done");

    const deleteCardRes = await api(
      `/api/kanban/cards/${note2.id}`,
      { method: "DELETE", body: JSON.stringify({ expectedUpdatedAt: card2.updatedAt }) },
      cookie,
    );
    expect(deleteCardRes.status).toBe(200);

    const listAfterDelete = await api("/api/kanban", { method: "GET" }, cookie);
    const { cards: finalCards } = (await listAfterDelete.json()) as {
      cards: Array<{ noteId: string }>;
    };
    expect(finalCards.length).toBe(1);
    expect(finalCards[0].noteId).toBe(note1.id);

    const note2Check = await api(`/api/notes/${note2.id}`, { method: "GET" }, cookie);
    expect(note2Check.status).toBe(200);
    expect(((await note2Check.json()) as { note: { updatedAt: number } }).note.updatedAt).toBe(
      noteUpdatedAt,
    );

    await api(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({ notes: [{ id: note1.id, version: 1 }], deleted: true }),
      },
      cookie,
    );
    const listAfterTrash = await api("/api/kanban", { method: "GET" }, cookie);
    const { cards: cardsAfterTrash } = (await listAfterTrash.json()) as {
      cards: Array<{ noteId: string }>;
    };
    expect(cardsAfterTrash.length).toBe(0);

    await api(
      "/api/notes/batch",
      {
        method: "PATCH",
        body: JSON.stringify({ notes: [{ id: note1.id, version: 2 }], deleted: false }),
      },
      cookie,
    );
    const listAfterRestore = await api("/api/kanban", { method: "GET" }, cookie);
    const { cards: cardsAfterRestore } = (await listAfterRestore.json()) as {
      cards: Array<{ noteId: string }>;
    };
    expect(cardsAfterRestore.length).toBe(1);
    expect(cardsAfterRestore[0].noteId).toBe(note1.id);
    const note1Check = await api(`/api/notes/${note1.id}`, { method: "GET" }, cookie);
    expect(note1Check.status).toBe(200);
    expect(((await note1Check.json()) as { note: { updatedAt: number } }).note.updatedAt).toBe(
      noteUpdatedAt,
    );
  });

  test("rejects stale kanban card moves", async () => {
    const cookie = await login();
    const createNbRes = await api(
      "/api/notebooks",
      { method: "POST", body: JSON.stringify({ name: "并发看板", color: "#2d6a4f" }) },
      cookie,
    );
    const notebook = ((await createNbRes.json()) as { notebook: { id: string } }).notebook;
    const createNoteRes = await api(
      "/api/notes",
      {
        method: "POST",
        body: JSON.stringify({
          notebookId: notebook.id,
          title: "并发卡片",
          contentMarkdown: "用于验证看板乐观锁",
        }),
      },
      cookie,
    );
    const note = ((await createNoteRes.json()) as { note: { id: string } }).note;
    await api(
      "/api/kanban/cards",
      { method: "POST", body: JSON.stringify({ noteId: note.id }) },
      cookie,
    );
    database
      .query("UPDATE kanban_cards SET updated_at = ? WHERE note_id = ?")
      .run(1_700_000_000, note.id);

    const missingVersion = await api(
      `/api/kanban/cards/${note.id}`,
      { method: "PATCH", body: JSON.stringify({ status: "doing" }) },
      cookie,
    );
    expect(missingVersion.status).toBe(400);
    expect(((await missingVersion.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_ARGUMENT",
    );

    const first = await api(
      `/api/kanban/cards/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "doing", expectedUpdatedAt: 1_700_000_000 }),
      },
      cookie,
    );
    expect(first.status).toBe(200);
    const updated = ((await first.json()) as { card: { updatedAt: number } }).card;

    const stale = await api(
      `/api/kanban/cards/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "done", expectedUpdatedAt: 1_700_000_000 }),
      },
      cookie,
    );
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: { code: string } }).error.code).toBe(
      "KANBAN_CARD_CHANGED",
    );

    const current = await api(
      `/api/kanban/cards/${note.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "done", expectedUpdatedAt: updated.updatedAt }),
      },
      cookie,
    );
    expect(current.status).toBe(200);
  });

  test("kanban column pagination: limit, cursor, total, and hasMore", async () => {
    const cookie = await login();

    const createNbRes = await api(
      "/api/notebooks",
      {
        method: "POST",
        body: JSON.stringify({ name: "分页测试", color: "#2d6a4f", icon: "folder" }),
      },
      cookie,
    );
    const { notebook } = (await createNbRes.json()) as { notebook: { id: string } };

    const noteIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await api(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({
            notebookId: notebook.id,
            title: `卡片 ${i}`,
            contentMarkdown: `内容 ${i}`,
          }),
        },
        cookie,
      );
      const { note } = (await res.json()) as { note: { id: string } };
      noteIds.push(note.id);

      await api(
        "/api/kanban/cards",
        {
          method: "POST",
          body: JSON.stringify({
            noteId: note.id,
            status: "inbox",
            sortOrder: i * 100,
          }),
        },
        cookie,
      );
    }

    const page1Res = await api("/api/kanban?status=inbox&limit=2", { method: "GET" }, cookie);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      cards: Array<{ noteId: string }>;
      total: number;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(page1.total).toBe(3);
    expect(page1.cards.length).toBe(2);
    expect(page1.cards[0].noteId).toBe(noteIds[0]);
    expect(page1.cards[1].noteId).toBe(noteIds[1]);
    expect(page1.hasMore).toBe(true);
    expect(typeof page1.nextCursor).toBe("string");

    const page2Res = await api(
      `/api/kanban?status=inbox&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
      { method: "GET" },
      cookie,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      cards: Array<{ noteId: string }>;
      total: number;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(page2.total).toBe(3);
    expect(page2.cards.length).toBe(1);
    expect(page2.cards[0].noteId).toBe(noteIds[2]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    const invalidLimitRes = await api("/api/kanban?limit=0", { method: "GET" }, cookie);
    expect(invalidLimitRes.status).toBe(400);

    const invalidCursorRes = await api(
      "/api/kanban?cursor=not-valid-base64-json",
      { method: "GET" },
      cookie,
    );
    expect(invalidCursorRes.status).toBe(400);
  });

  test("caps the default kanban page when limit is omitted", async () => {
    const cookie = await login();
    for (let index = 0; index < 21; index += 1) {
      const response = await api(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({ title: `默认分页 ${index}`, kanbanStatus: "inbox" }),
        },
        cookie,
      );
      expect(response.status).toBe(201);
    }

    const first = await api("/api/kanban?status=inbox", {}, cookie);
    expect(first.status).toBe(200);
    const firstPage = (await first.json()) as {
      cards: unknown[];
      total: number;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(firstPage.total).toBe(21);
    expect(firstPage.cards).toHaveLength(20);
    expect(firstPage.hasMore).toBe(true);
    expect(typeof firstPage.nextCursor).toBe("string");

    const second = await api(
      `/api/kanban?status=inbox&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      {},
      cookie,
    );
    expect(second.status).toBe(200);
    const secondPage = (await second.json()) as {
      cards: unknown[];
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(secondPage.cards).toHaveLength(1);
    expect(secondPage.hasMore).toBe(false);
    expect(secondPage.nextCursor).toBeNull();
  });
});
