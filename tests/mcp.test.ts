import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMigrations, openDatabase, type SqliteDatabase } from "../server/db";
import { handleRequest, redactSensitivePath } from "../server/index";
import {
  MCP_AUTH_FAILURE_MAX_REQUESTS,
  MCP_PATH,
  MCP_RATE_LIMIT_MAX_REQUESTS,
} from "../server/mcp-transport";
import { createNote } from "../server/routes/notes";
import { indexOneSemanticNote, semanticConfig } from "../server/semantic-search";
import { NOTE_BODY_MAX_BYTES } from "../server/core";
import { REALTIME_CLIENT_ID_HEADER, RealtimeHub } from "../server/realtime";
import { MCP_CONTRACTS } from "../server/mcp-contract";

let database: SqliteDatabase;
let assetRoot: string;
const token = "mcp-test-token-with-enough-randomness-1234567890";
const credentials = { XIANGYING_USERNAME: "owner", XIANGYING_PASSWORD: "a long passphrase 1234" };

beforeEach(async () => {
  database = await openDatabase(":memory:");
  await applyMigrations(database);
  assetRoot = join(tmpdir(), `xiangying-notes-mcp-${crypto.randomUUID()}`);
});

afterEach(async () => {
  database.close();
  await rm(assetRoot, { recursive: true, force: true });
});

async function request(
  path: string,
  init: RequestInit = {},
  environment: Record<string, string | undefined> = credentials,
  origin = "http://xiangying.test",
  realtime?: RealtimeHub,
) {
  const response = await handleRequest(new Request(`${origin}${path}`, init), {
    database,
    environment,
    assetRoot,
    realtime,
  });
  const body = (await response.json().catch(() => null)) as Record<string, any> | null;
  return { response, body };
}

function modernMcpRequest(
  method: string,
  id: number,
  params: Record<string, unknown> = {},
  name?: string,
) {
  const protocolVersion = "2026-07-28";
  return new Request(`http://xiangying.test${MCP_PATH}/${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": protocolVersion,
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientInfo": { name: "xiangying-notes-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

function requestWithBody(requestValue: Request, body: string) {
  const headers = new Headers(requestValue.headers);
  headers.delete("Content-Length");
  return new Request(requestValue.url, { method: requestValue.method, headers, body });
}

async function callMcp(
  requestValue: Request,
  environment: Record<string, string | undefined> = { ...credentials, XIANGYING_MCP_TOKEN: token },
  realtime?: RealtimeHub,
) {
  const response = await handleRequest(requestValue, {
    database,
    environment,
    assetRoot,
    realtime,
  });
  const text = await response.text();
  if (response.headers.get("Content-Type")?.toLowerCase().includes("text/event-stream")) {
    const data = text
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice(6);
    return { response, body: data ? (JSON.parse(data) as Record<string, any>) : null };
  }
  return { response, body: JSON.parse(text) as Record<string, any> };
}

async function callTool(
  name: string,
  argumentsValue: Record<string, unknown>,
  id = 1,
  environment?: Record<string, string | undefined>,
  realtime?: RealtimeHub,
) {
  return callMcp(
    modernMcpRequest("tools/call", id, { name, arguments: argumentsValue }, name),
    environment,
    realtime,
  );
}

function resultOf(responseBody: Record<string, any>) {
  return responseBody.result as Record<string, any>;
}

function toolData(responseBody: Record<string, any>) {
  const result = resultOf(responseBody);
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  expect(result.content[0].text.length).toBeLessThan(200);
  expect(() => JSON.parse(result.content[0].text)).toThrow();
  const data = result.structuredContent as Record<string, any>;
  expect(typeof data.ok).toBe("boolean");
  if (data.error) {
    expect(data.ok).toBe(false);
    expect(typeof data.error.recoverable).toBe("boolean");
    if (
      [
        "NOTE_EXISTS",
        "NOTEBOOK_EXISTS",
        "AMBIGUOUS_NOTE",
        "AMBIGUOUS_MATCH",
        "AMBIGUOUS_SECTION",
        "VERSION_CONFLICT",
        "NOTE_IN_TRASH",
        "NOT_FOUND",
        "SECTION_NOT_FOUND",
        "NOTEBOOK_COUNT_MISMATCH",
        "SYSTEM_NOTEBOOK",
        "KANBAN_CARD_CHANGED",
        "KANBAN_POSITION_CHANGED",
      ].includes(data.error.code)
    ) {
      expect(data.error.recoverable).toBe(true);
    }
    if (
      [
        "INVALID_ARGUMENT",
        "INVALID_NOTEBOOK_SELECTOR",
        "VERSION_REQUIRED",
        "EMPTY_UPDATE",
        "CONFIRMATION_REQUIRED",
      ].includes(data.error.code)
    ) {
      expect(data.error.recoverable).toBe(false);
    }
    expect(data.error.legacyCode).toBeUndefined();
    if (data.error.recoverable) {
      expect(result.isError).toBeUndefined();
      expect(typeof data.error.suggestedAction).toBe("string");
      expect(data.error.suggestedAction.length).toBeGreaterThan(0);
    } else {
      expect(result.isError).toBe(true);
    }
    if (data.error.current?.version !== undefined) {
      expect(data.error.currentVersion).toBe(data.error.current.version);
      expect(data.error.current.contentMarkdown).toBeUndefined();
    }
  }
  if (data.failedCount !== undefined) {
    expect(data.ok).toBe(data.failedCount === 0);
    expect(typeof data.partial).toBe("boolean");
    expect(data.partial).toBe(
      data.failedCount > 0 && data.results.some((entry: { ok: boolean }) => entry.ok),
    );
    expect(result.isError).toBeUndefined();
    for (const entry of data.results) {
      if (!entry.ok) {
        expect(typeof entry.error.recoverable).toBe("boolean");
        if (entry.error.recoverable) expect(typeof entry.error.suggestedAction).toBe("string");
        if (entry.error.current?.version !== undefined)
          expect(entry.error.currentVersion).toBe(entry.error.current.version);
      }
    }
  }
  return data;
}

describe("remote MCP endpoint", () => {
  test("web and MCP writes reject each other's stale versions without dropping the winner", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: credentials.XIANGYING_USERNAME,
        password: credentials.XIANGYING_PASSWORD,
      }),
    });
    const cookie = login.response.headers.get("Set-Cookie")!.split(";")[0];
    const created = toolData(
      (await callTool("save_note", { title: "共享写入", contentMarkdown: "initial" })).body!,
    ).note;
    const path = `/api/notes/${created.id}`;
    const patch = (version: number, contentMarkdown: string) =>
      request(path, {
        method: "PATCH",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ version, contentMarkdown }),
      });
    const update = async (expectedVersion: number, contentMarkdown: string) =>
      toolData(
        (await callTool("update_note", { noteId: created.id, expectedVersion, contentMarkdown }))
          .body!,
      );

    const webWinner = await patch(created.version, "web winner");
    expect(webWinner.response.status).toBe(200);
    expect((await update(created.version, "stale MCP")).error).toMatchObject({
      code: "VERSION_CONFLICT",
      current: { version: created.version + 1, wordCount: 2 },
    });

    const mcpWinner = await update(created.version + 1, "new MCP winner");
    expect(mcpWinner.note).toMatchObject({ version: created.version + 2, wordCount: 3 });
    expect(mcpWinner.note.contentMarkdown).toBeUndefined();
    const webConflict = await patch(created.version + 1, "stale web");
    expect(webConflict.response.status).toBe(409);
    expect(webConflict.body?.error).toMatchObject({
      code: "VERSION_CONFLICT",
      current: { version: created.version + 2, contentMarkdown: "new MCP winner" },
    });
    const persisted = await request(path, { headers: { Cookie: cookie } });
    expect(persisted.body?.note.contentMarkdown).toBe("new MCP winner");
  });

  test("local edits enforce the serialized note body limit after composing the new Markdown", async () => {
    const body = "\u0001".repeat(400_000);
    const created = toolData(
      (await callTool("save_note", { title: "字节边界", contentMarkdown: body })).body!,
    ).note;
    const appended = toolData(
      (
        await callTool("append_to_note", {
          noteId: created.id,
          expectedVersion: created.version,
          contentMarkdown: "\u0001".repeat(349_990),
        })
      ).body!,
    );
    expect(appended.note.version).toBe(created.version + 1);
    const rejected = toolData(
      (
        await callTool("append_to_note", {
          noteId: created.id,
          expectedVersion: appended.note.version,
          contentMarkdown: "\u0001".repeat(20),
        })
      ).body!,
    );
    expect(rejected.error.code).toBe("NOTE_TOO_LARGE");
    const persisted = toolData(
      (await callTool("get_note", { noteId: created.id, includeContent: false })).body!,
    );
    expect(persisted.note.version).toBe(appended.note.version);
  });

  test("applyToLatest conflicts if a write lands after the tool reads the body", async () => {
    const created = toolData(
      (await callTool("save_note", { title: "版本竞态", contentMarkdown: "原有片段" })).body!,
    ).note;
    const read = database.query.bind(database);
    let noteReads = 0;
    const query = spyOn(database, "query").mockImplementation((sql) => {
      // The second read belongs to the save, after the tool has chosen the version to write.
      if (sql.includes("WHERE n.id = ? AND n.user_id = ?") && ++noteReads === 2) {
        database.run("UPDATE notes SET content_markdown = ?, version = version + 1 WHERE id = ?", [
          "原有片段和另一份改动",
          created.id,
        ]);
      }
      return read(sql);
    });
    try {
      const replaced = await callTool("replace_in_note", {
        noteId: created.id,
        oldText: "原有片段",
        newText: "替换片段",
        expectedVersion: created.version,
        applyToLatest: true,
      });
      expect(toolData(replaced.body!).error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: created.version + 1,
      });
    } finally {
      query.mockRestore();
    }
    const persisted = await callTool("get_note", { noteId: created.id });
    expect(toolData(persisted.body!).note.contentMarkdown).toBe("原有片段和另一份改动");
  });

  test("note edits commit all derived data before notifying other clients and roll back on failure", async () => {
    const realtime = new RealtimeHub();
    const publish = spyOn(realtime, "publish");
    try {
      const login = await request("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: credentials.XIANGYING_USERNAME,
          password: credentials.XIANGYING_PASSWORD,
        }),
      });
      const userId = login.body!.user.id;
      const cookie = login.response.headers.get("Set-Cookie")!.split(";")[0];
      const target = toolData((await callTool("save_note", { title: "双链目标" })).body!).note;
      const otherTarget = toolData(
        (await callTool("save_note", { title: "另一双链目标" })).body!,
      ).note;
      const source = toolData((await callTool("save_note", { title: "索引来源" })).body!).note;
      const assetId = crypto.randomUUID();
      database.run(
        "INSERT INTO image_assets (id, user_id, storage_path, original_name, mime_type, byte_size, width, height, created_at) VALUES (?, ?, ?, 'test.png', 'image/png', 42, 1, 1, 1)",
        [assetId, userId, `${userId}/${assetId}.png`],
      );

      const markdown = `indexword\n\n- [ ] 一个待办\n\n[[${target.id}|双链目标]]\n\n![图片](/api/assets/${assetId})\n\n#新标签`;
      const patch = (version: number, contentMarkdown: string) =>
        request(
          `/api/notes/${source.id}`,
          {
            method: "PATCH",
            headers: { Cookie: cookie, [REALTIME_CLIENT_ID_HEADER]: "writing-tab" },
            body: JSON.stringify({ version, contentMarkdown }),
          },
          credentials,
          undefined,
          realtime,
        );
      const snapshot = () => ({
        note: database
          .query("SELECT content_markdown, version FROM notes WHERE id = ?")
          .get(source.id),
        search: database
          .query("SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'indexword'")
          .all(),
        links: database
          .query("SELECT target_note_id FROM note_links WHERE source_note_id = ?")
          .all(source.id),
        tasks: database.query("SELECT text, done FROM note_tasks WHERE note_id = ?").all(source.id),
        tags: database.query("SELECT tag FROM note_tags WHERE note_id = ?").all(source.id),
        asset: database
          .query("SELECT note_id, document_order FROM image_assets WHERE id = ?")
          .get(assetId),
      });

      const saved = await patch(source.version, markdown);
      const version = saved.body!.note.version;
      expect(saved.response.status).toBe(200);
      expect(version).toBe(source.version + 1);
      expect(publish.mock.calls).toEqual([
        [userId, { resource: "notes", noteId: source.id }, "writing-tab"],
      ]);
      const before = snapshot();
      expect(before).toMatchObject({
        note: { content_markdown: markdown, version },
        links: [{ target_note_id: target.id }],
        tasks: [{ text: "一个待办", done: 0 }],
        tags: [{ tag: "新标签" }],
        asset: { note_id: source.id, document_order: 0 },
      });
      expect(before.search).toHaveLength(1);
      publish.mockClear();

      const update = (contentMarkdown: string) =>
        callTool(
          "update_note",
          { noteId: source.id, expectedVersion: version, contentMarkdown },
          1,
          undefined,
          realtime,
        );
      const unchanged = toolData((await update(markdown)).body!).note;
      expect(unchanged.version).toBe(version);
      expect(publish).not.toHaveBeenCalled();

      database.exec(`CREATE TEMP TRIGGER fail_note_links BEFORE INSERT ON note_links
        BEGIN SELECT RAISE(ABORT, 'simulated derived data failure'); END`);
      // Link sync comes after the note, search terms, attachments, tasks and tags have changed.
      const failure = await update(`replacement\n\n[[${otherTarget.id}|另一双链目标]]`);
      expect(resultOf(failure.body!).isError).toBe(true);
      expect(snapshot()).toEqual(before);
      expect(publish).not.toHaveBeenCalled();

      database.exec("DROP TRIGGER fail_note_links");
      expect(toolData((await update(`${markdown}\n\n成功追加`)).body!).note.version).toBe(
        version + 1,
      );
      expect(publish.mock.calls).toEqual([
        [userId, { resource: "notes", noteId: source.id }, null],
      ]);
    } finally {
      realtime.stop();
    }
  });

  test("creates a note on the board and manages an existing note without changing its contents", async () => {
    const created = toolData(
      (
        await callTool("save_note", {
          title: "看板笔记",
          contentMarkdown: "保留正文",
          kanbanStatus: "doing",
        })
      ).body!,
    );
    const noteId = created.note.id;
    expect(created.note.contentMarkdown).toBeUndefined();
    expect(created.card).toMatchObject({ noteId, status: "doing" });
    expect(typeof created.card.updatedAt).toBe("number");
    const other = toolData((await callTool("save_note", { title: "普通笔记" })).body!);
    expect(other.card).toBeUndefined();
    const added = toolData(
      (await callTool("manage_kanban_card", { action: "add", noteId: other.note.id })).body!,
    );
    expect(added).toMatchObject({
      created: true,
      card: { noteId: other.note.id, status: "inbox" },
    });
    const duplicate = toolData(
      (
        await callTool("manage_kanban_card", {
          action: "add",
          noteId,
          status: "done",
        })
      ).body!,
    );
    expect(duplicate).toMatchObject({
      created: false,
      card: { ...created.card, title: "看板笔记" },
    });

    const removed = toolData(
      (
        await callTool("manage_kanban_card", {
          action: "remove",
          noteId,
          expectedUpdatedAt: created.card.updatedAt,
        })
      ).body!,
    );
    expect(removed).toMatchObject({ ok: true, removed: true, noteId });
    const listing = toolData((await callTool("list_kanban_cards", { noteId })).body!);
    expect(listing).toMatchObject({ cards: [], total: 0, hasMore: false, nextCursor: null });
    const read = toolData((await callTool("get_note", { noteId })).body!);
    expect(read.note).toMatchObject({ version: created.note.version, contentMarkdown: "保留正文" });
    const readded = toolData(
      (await callTool("manage_kanban_card", { action: "add", noteId })).body!,
    );
    expect(readded.created).toBe(true);
    expect(readded.card.updatedAt).toBeGreaterThan(created.card.updatedAt);
    const retry = toolData(
      (
        await callTool("manage_kanban_card", {
          action: "remove",
          noteId,
          expectedUpdatedAt: created.card.updatedAt,
        })
      ).body!,
    );
    expect(retry.error.code).toBe("KANBAN_CARD_CHANGED");
  });

  test("positions cards on the server and paginates the resulting column order", async () => {
    const createCard = async (title: string, status: string) =>
      toolData((await callTool("save_note", { title, kanbanStatus: status })).body!).card;
    const first = await createCard("第一张", "doing");
    const second = await createCard("第二张", "doing");
    const incoming = await createCard("待移入", "inbox");
    const move = async (card: { noteId: string; updatedAt: number }, beforeNoteId?: string) =>
      toolData(
        (
          await callTool("manage_kanban_card", {
            action: "move",
            noteId: card.noteId,
            status: "doing",
            beforeNoteId,
            expectedUpdatedAt: card.updatedAt,
          })
        ).body!,
      );

    const wrongColumn = await move(first, incoming.noteId);
    expect(wrongColumn.error.code).toBe("KANBAN_POSITION_CHANGED");
    const atEnd = await move(incoming);
    expect(atEnd.card.status).toBe("doing");
    expect(atEnd.card.updatedAt).toBeGreaterThan(incoming.updatedAt);
    const afterAppend = toolData((await callTool("list_kanban_cards", { status: "doing" })).body!);
    expect(afterAppend.cards.map((card: { noteId: string }) => card.noteId)).toEqual([
      first.noteId,
      second.noteId,
      incoming.noteId,
    ]);
    expect((await move(incoming, second.noteId)).error.code).toBe("KANBAN_CARD_CHANGED");

    // Old boards can contain equal ranks. Insert between these tied cards.
    database
      .query("UPDATE kanban_cards SET sort_order = 1000, updated_at = ? WHERE note_id = ?")
      .run(first.updatedAt + 1, first.noteId);
    database
      .query("UPDATE kanban_cards SET sort_order = 1000, updated_at = ? WHERE note_id = ?")
      .run(first.updatedAt, second.noteId);
    const beforeSecond = await move(atEnd.card, second.noteId);
    expect(beforeSecond.ok).toBe(true);
    const filter = { status: "doing", notebookId: beforeSecond.card.notebookId, limit: 2 };
    const page = toolData((await callTool("list_kanban_cards", filter)).body!);
    expect(page).toMatchObject({ total: 3, hasMore: true });
    expect(typeof page.nextCursor).toBe("string");
    expect(page.cards.map((card: { noteId: string }) => card.noteId)).toEqual([
      first.noteId,
      incoming.noteId,
    ]);
    const next = toolData(
      (await callTool("list_kanban_cards", { ...filter, cursor: page.nextCursor })).body!,
    );
    expect(next).toMatchObject({
      cards: [{ noteId: second.noteId }],
      total: 3,
      hasMore: false,
      nextCursor: null,
    });
    const staleRemoval = toolData(
      (
        await callTool("manage_kanban_card", {
          action: "remove",
          noteId: incoming.noteId,
          expectedUpdatedAt: atEnd.card.updatedAt,
        })
      ).body!,
    );
    expect(staleRemoval.error.code).toBe("KANBAN_CARD_CHANGED");
  });

  test("validates card actions and keeps other users' cards private", async () => {
    const environment = { ...credentials, XIANGYING_USERNAME: "other", XIANGYING_MCP_TOKEN: token };
    const foreign = toolData(
      (
        await callTool(
          "save_note",
          {
            title: "另一用户的笔记",
            kanbanStatus: "inbox",
          },
          1,
          environment,
        )
      ).body!,
    ).card;
    const { noteId, updatedAt } = foreign;
    expect(toolData((await callTool("list_kanban_cards", { noteId })).body!).cards).toEqual([]);
    const add = toolData((await callTool("manage_kanban_card", { action: "add", noteId })).body!);
    expect(add.error.code).toBe("NOT_FOUND");
    const badAction = toolData(
      (
        await callTool("manage_kanban_card", {
          action: "remove",
          noteId,
          status: "doing",
          expectedUpdatedAt: updatedAt,
        })
      ).body!,
    );
    expect(badAction.error.code).toBe("INVALID_ARGUMENT");
    for (const input of [{ action: "move", status: "doing" }, { action: "remove" }]) {
      const result = toolData(
        (
          await callTool("manage_kanban_card", {
            ...input,
            noteId,
            expectedUpdatedAt: updatedAt,
          })
        ).body!,
      );
      expect(result.error.code).toBe("KANBAN_CARD_CHANGED");
    }
    const list = toolData((await callTool("list_kanban_cards", { noteId }, 2, environment)).body!);
    expect(list.cards).toMatchObject([foreign]);
  });

  test("returns rendered characters and words without requiring the full body", async () => {
    const markdown =
      "# 标题\n\n你好，**world**！ 👩‍💻\n\n[链接](https://example.com)\n\n![图](https://images.example/a.png)";
    const expected = {
      textCharacterCount: 14,
      wordCount: 8,
    };
    const created = toolData(
      (await callTool("save_note", { title: "标题字段不计入正文", contentMarkdown: markdown }))
        .body!,
    );
    expect(created.note).toMatchObject(expected);
    expect(created.note).not.toHaveProperty("markdownCharacterCount");
    expect(created.note).not.toHaveProperty("contentLength");
    expect(created.note.contentMarkdown).toBeUndefined();

    const noteId = created.note.id;
    for (const includeContent of [true, false]) {
      const read = toolData((await callTool("get_note", { noteId, includeContent })).body!).note;
      expect(read).toMatchObject(expected);
      expect(read).not.toHaveProperty("markdownCharacterCount");
      expect(read).not.toHaveProperty("contentLength");
      expect(read.contentMarkdown).toBe(includeContent ? markdown : undefined);
    }
    const batch = toolData((await callTool("get_notes_batch", { noteIds: [noteId] })).body!);
    expect(batch.notes[0]).toMatchObject(expected);
    expect(batch.notes[0]).not.toHaveProperty("markdownCharacterCount");
    expect(batch.totalContentCharacters).toBe(Array.from(markdown).length);
    for (const [name, argumentsValue] of [
      ["get_note_outline", { noteId }],
      ["get_note_section", { noteId, heading: "标题" }],
    ] as const) {
      const data = toolData((await callTool(name, argumentsValue)).body!);
      expect(data.note).toMatchObject(expected);
      expect(data.note).not.toHaveProperty("markdownCharacterCount");
      expect(data.note.contentMarkdown).toBeUndefined();
    }

    const renamed = toolData(
      (
        await callTool("update_note", {
          noteId,
          title: "新标题",
          expectedVersion: created.note.version,
        })
      ).body!,
    ).note;
    expect(renamed).toMatchObject(expected);
    const appended = toolData(
      (await callTool("append_to_note", { noteId, contentMarkdown: "\n\n新增 123" })).body!,
    ).note;
    expect(appended).toMatchObject({ textCharacterCount: 19, wordCount: 11 });
    const replaced = toolData(
      (
        await callTool("replace_in_note", {
          noteId,
          oldText: "world",
          newText: "Bun",
          includeContent: true,
        })
      ).body!,
    ).note;
    expect(replaced).toMatchObject({ textCharacterCount: 17, wordCount: 11 });
    expect(replaced).not.toHaveProperty("markdownCharacterCount");
    expect(replaced).not.toHaveProperty("contentLength");
    const metadataBatch = toolData(
      (
        await callTool("manage_notes", {
          notes: [{ noteId, expectedVersion: replaced.version }],
          isFavorite: true,
        })
      ).body!,
    );
    expect(metadataBatch.results[0].note).toMatchObject({ textCharacterCount: 17, wordCount: 11 });
    expect(metadataBatch.results[0].note.contentMarkdown).toBeUndefined();
    expect(metadataBatch.results[0].note).not.toHaveProperty("contentLength");

    const fullUpdate = toolData(
      (
        await callTool("update_note", {
          noteId,
          expectedVersion: metadataBatch.results[0].note.version,
          contentMarkdown: "",
        })
      ).body!,
    ).note;
    expect(fullUpdate).toMatchObject({
      textCharacterCount: 0,
      wordCount: 0,
    });
    expect(fullUpdate).not.toHaveProperty("markdownCharacterCount");
    const search = toolData((await callTool("search_notes", {})).body!);
    expect(search.notes[0]).not.toHaveProperty("markdownCharacterCount");
  });

  test("supports read, error recovery, versioned writes and deletion confirmation through structured content", async () => {
    const structuredCall = async (name: string, args: Record<string, unknown>) => {
      const response = await callTool(name, args);
      return toolData(response.body!);
    };
    const notebook = (await structuredCall("ensure_notebook", { name: "结构化客户端" })).notebook;
    const saveArgs = {
      title: "可恢复笔记",
      contentMarkdown: "# 标题\n原正文",
      notebook: { notebookId: notebook.id },
    };
    const saved = await structuredCall("save_note", saveArgs);
    const search = await structuredCall("search_notes", { notebookId: notebook.id });
    expect(search.notes[0]).toMatchObject({
      id: saved.note.id,
      version: saved.note.version,
      title: saveArgs.title,
    });
    const read = await structuredCall("get_note", { noteId: search.notes[0].id });
    expect(read.note.contentMarkdown).toBe(saveArgs.contentMarkdown);
    const batchRead = await structuredCall("get_notes_batch", {
      noteIds: [read.note.id, "missing"],
    });
    expect(batchRead.notes[0].contentMarkdown).toBe(saveArgs.contentMarkdown);
    expect(batchRead.notFoundIds).toEqual(["missing"]);
    const outline = await structuredCall("get_note_outline", { noteId: read.note.id });
    expect(outline.version).toBe(read.note.version);
    expect(typeof outline.headings[0].sectionId).toBe("string");
    const duplicate = await structuredCall("save_note", saveArgs);
    expect(duplicate.error).toMatchObject({ code: "NOTE_EXISTS", recoverable: true });
    const candidate = duplicate.error.matches[0];
    expect(candidate).toMatchObject({ id: read.note.id, version: read.note.version });
    const updated = await structuredCall("save_note", {
      ...saveArgs,
      mode: "upsert",
      expectedVersion: candidate.version,
      contentMarkdown: "新正文",
    });
    expect(updated.ok).toBe(true);
    const batchWrite = await structuredCall("manage_notes", {
      notes: [{ noteId: updated.note.id, expectedVersion: updated.note.version }],
      isFavorite: true,
    });
    expect(batchWrite).toMatchObject({ ok: true, updatedCount: 1, partial: false });
    const notebooks = await structuredCall("list_notebooks", {});
    const currentNotebook = notebooks.notebooks.find(
      (entry: { id: string }) => entry.id === notebook.id,
    );
    expect(currentNotebook.totalCount).toBe(1);
    const deleted = await structuredCall("delete_notebook", {
      notebookId: currentNotebook.id,
      expectedNoteCount: currentNotebook.totalCount,
      confirm: true,
    });
    expect(deleted.ok).toBe(true);
  });

  test("keeps long-note data in structured content without duplicating JSON in text", async () => {
    const body = "唯一正文标记".repeat(2_000);
    const markdown = `# 长正文\n\n## 第一节\n\n${body}\n\n## 第二节\n尾声`;
    const save = await callTool("save_note", {
      title: "长正文回执",
      contentMarkdown: markdown,
      includeContent: true,
    });
    const note = toolData(save.body!).note;
    expect(note.contentMarkdown).toBe(markdown);
    const read = await callTool("get_note", { noteId: note.id });
    expect(toolData(read.body!).note.contentMarkdown).toBe(markdown);
    const outline = await callTool("get_note_outline", { noteId: note.id });
    expect(toolData(outline.body!).headings).toHaveLength(3);
    const section = await callTool("get_note_section", { noteId: note.id, heading: "第一节" });
    expect(toolData(section.body!).section.contentMarkdown).toContain(body);
    const search = await callTool("search_notes", { query: "长正文回执" });
    expect(toolData(search.body!).notes[0].id).toBe(note.id);
    for (const response of [save, read, outline, section, search]) {
      expect(resultOf(response.body!).content[0].text).not.toContain("唯一正文标记");
    }
  });

  test("rejects removed tag and force inputs without changing notes", async () => {
    const note = toolData(
      (
        await callTool("save_note", {
          title: "严格新参数",
          contentMarkdown: "保留正文",
          tags: ["标签"],
          includeContent: true,
        })
      ).body!,
    ).note;
    for (const [name, argumentsValue] of [
      ["search_notes", { tag: "标签" }],
      ["replace_in_note", { noteId: note.id, oldText: "保留", newText: "损坏", force: true }],
    ] as const) {
      const rejected = await callTool(name, argumentsValue);
      expect(resultOf(rejected.body!).isError).toBe(true);
    }
    expect(toolData((await callTool("get_note", { noteId: note.id })).body!).note).toMatchObject({
      version: note.version,
      contentMarkdown: note.contentMarkdown,
    });
    expect(
      toolData((await callTool("search_notes", { tags: ["标签"] })).body!).notes.map(
        (entry: { id: string }) => entry.id,
      ),
    ).toEqual([note.id]);
  });

  test("applyToLatest replaces the latest body and preserves changes after the supplied version", async () => {
    const original = toolData(
      (await callTool("save_note", { title: "最新正文替换", contentMarkdown: "原有片段" })).body!,
    ).note;
    const latest = toolData(
      (
        await callTool("append_to_note", {
          noteId: original.id,
          contentMarkdown: "\n独立新增内容",
          expectedVersion: original.version,
        })
      ).body!,
    ).note;
    const stale = toolData(
      (
        await callTool("replace_in_note", {
          noteId: original.id,
          oldText: "原有片段",
          newText: "替换片段",
          expectedVersion: original.version,
        })
      ).body!,
    );
    expect(stale.error).toMatchObject({
      code: "VERSION_CONFLICT",
      recoverable: true,
      currentVersion: latest.version,
    });
    const updated = toolData(
      (
        await callTool("replace_in_note", {
          noteId: original.id,
          oldText: "原有片段",
          newText: "替换片段",
          expectedVersion: original.version,
          applyToLatest: true,
          includeContent: true,
        })
      ).body!,
    ).note;
    expect(updated.version).toBe(latest.version + 1);
    expect(updated.contentMarkdown).toContain("替换片段");
    expect(updated.contentMarkdown).toContain("独立新增内容");
  });

  test("ensures notebooks idempotently and saves into a missing notebook in one call", async () => {
    const saved = toolData(
      (
        await callTool("save_note", {
          title: "文案初稿",
          contentMarkdown: "完整正文",
          notebook: { notebookName: "文案", createIfMissing: true },
          tags: ["初稿"],
        })
      ).body!,
    );
    expect(saved.created).toBe(true);
    expect(saved.note).toMatchObject({ title: "文案初稿", notebookName: "文案", tags: ["初稿"] });
    expect(saved.note.contentMarkdown).toBeUndefined();
    const ensured = toolData((await callTool("ensure_notebook", { name: "文案" })).body!);
    expect(ensured).toMatchObject({ created: false, notebook: { id: saved.note.notebookId } });
    const first = toolData(
      (await callTool("ensure_notebook", { name: "资料", color: "#52675b", icon: "briefcase" }))
        .body!,
    );
    const again = toolData((await callTool("ensure_notebook", { name: "资料" })).body!);
    expect(first).toMatchObject({
      created: true,
      notebook: { name: "资料", color: "#52675b", icon: "briefcase" },
    });
    expect(again).toMatchObject({ created: false, notebook: { id: first.notebook.id } });
    expect(
      toolData((await callTool("get_note", { noteId: saved.note.id })).body!).note.contentMarkdown,
    ).toContain("完整正文");
  });

  test("upserts only exact titles inside a specified notebook with full-content version protection", async () => {
    const args = {
      title: "同名报告",
      notebook: { notebookName: "报告", createIfMissing: true },
      mode: "upsert",
    };
    const first = toolData(
      (await callTool("save_note", { ...args, contentMarkdown: "第一版" })).body!,
    );
    expect(first.created).toBe(true);
    await callTool("save_note", {
      title: "同名报告扩展",
      notebook: { notebookName: "报告" },
      allowDuplicateTitle: true,
    });
    const other = toolData(
      (
        await callTool("save_note", {
          ...args,
          contentMarkdown: "另一本正文",
          notebook: { notebookName: "其他报告", createIfMissing: true },
        })
      ).body!,
    );
    expect(other.created).toBe(true);
    expect(other.note.id).not.toBe(first.note.id);
    const withoutVersion = toolData(
      (await callTool("save_note", { ...args, contentMarkdown: "不应覆盖" })).body!,
    );
    expect(withoutVersion.error.code).toBe("VERSION_REQUIRED");
    const second = toolData(
      (
        await callTool("save_note", {
          ...args,
          contentMarkdown: "第二版",
          expectedVersion: first.note.version,
          includeContent: true,
        })
      ).body!,
    );
    expect(second.created).toBe(false);
    expect(second.note).toMatchObject({
      id: first.note.id,
      contentMarkdown: "第二版",
      version: first.note.version + 1,
    });
    const conflict = toolData(
      (
        await callTool("save_note", {
          ...args,
          contentMarkdown: "过期正文",
          expectedVersion: first.note.version,
        })
      ).body!,
    );
    expect(conflict.error.code).toBe("VERSION_CONFLICT");
    expect(conflict.error.current.contentMarkdown).toBeUndefined();
    await callTool("save_note", {
      title: "同名报告",
      notebook: { notebookName: "报告" },
      allowDuplicateTitle: true,
    });
    const ambiguous = toolData(
      (
        await callTool("save_note", {
          ...args,
          contentMarkdown: "不应写入",
          expectedVersion: second.note.version,
        })
      ).body!,
    );
    expect(ambiguous.error.code).toBe("AMBIGUOUS_NOTE");
    const noNotebook = await callTool("save_note", {
      title: "同名报告",
      contentMarkdown: "无范围",
      mode: "upsert",
    });
    expect(resultOf(noNotebook.body!).isError).toBe(true);
    const missing = toolData(
      (
        await callTool("save_note", {
          title: "不存在",
          contentMarkdown: "正文",
          notebook: { notebookName: "未创建" },
        })
      ).body!,
    );
    expect(missing.error).toMatchObject({ code: "NOT_FOUND", target: "notebook" });
  });

  test("resolves notebook names for creation, reads, search, management, and batch moves with ID precedence", async () => {
    const first = toolData((await callTool("ensure_notebook", { name: "第一本" })).body!).notebook;
    const second = toolData((await callTool("ensure_notebook", { name: "第二本" })).body!).notebook;
    const note = toolData(
      (await callTool("save_note", { title: "按名归档", notebook: { notebookName: first.name } }))
        .body!,
    ).note;
    expect(note.notebookId).toBe(first.id);
    expect(
      toolData((await callTool("get_note", { title: "按名归档", notebookName: first.name })).body!)
        .note.id,
    ).toBe(note.id);
    expect(
      toolData((await callTool("search_notes", { notebookName: first.name })).body!).notes.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([note.id]);
    const moved = toolData(
      (
        await callTool("manage_notes", {
          notes: [{ noteId: note.id }],
          notebookName: second.name,
        })
      ).body!,
    ).results[0].note;
    expect(moved.notebookId).toBe(second.id);
    const batch = toolData(
      (
        await callTool("manage_notes", {
          notes: [{ noteId: note.id, expectedVersion: moved.version }],
          notebookName: first.name,
        })
      ).body!,
    );
    expect(batch.results[0].note.notebookId).toBe(first.id);
    const idWins = toolData(
      (
        await callTool("save_note", {
          title: "ID 优先",
          notebook: {
            notebookId: second.id,
            notebookName: "不存在的名字",
          },
        })
      ).body!,
    ).note;
    expect(idWins.notebookId).toBe(second.id);
    const saveIdWins = toolData(
      (
        await callTool("save_note", {
          title: "保存 ID 优先",
          contentMarkdown: "正文",
          notebook: { notebookId: second.id, notebookName: "不存在的名字" },
        })
      ).body!,
    ).note;
    expect(saveIdWins.notebookId).toBe(second.id);
  });

  test("serializes concurrent title upserts without creating duplicate notes", async () => {
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "并发保存" })).body!,
    ).notebook;
    const args = {
      title: "同时写入",
      contentMarkdown: "正文",
      mode: "upsert",
      notebook: { notebookId: notebook.id },
    };
    const responses = await Promise.all([
      callTool("save_note", args, 2),
      callTool("save_note", args, 3),
    ]);
    const results = responses.map((response) => toolData(response.body!));
    expect(results.filter((result) => result.created === true)).toHaveLength(1);
    expect(results.filter((result) => result.error?.code === "VERSION_REQUIRED")).toHaveLength(1);
    const notes = toolData(
      (await callTool("search_notes", { notebookId: notebook.id })).body!,
    ).notes;
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe(args.title);
  });

  test("rejects default and explicit create duplicates in their target notebook with recovery metadata", async () => {
    const first = toolData(
      (await callTool("save_note", { title: "Alpha", contentMarkdown: "原正文" })).body!,
    ).note;
    for (const extra of [{}, { mode: "create" }, { title: "alpha" }, { title: " Alpha " }]) {
      const duplicate = toolData(
        (await callTool("save_note", { title: "Alpha", contentMarkdown: "不应写入", ...extra }))
          .body!,
      );
      expect(duplicate.error.code).toBe("NOTE_EXISTS");
      expect(duplicate.error.matches).toEqual([
        expect.objectContaining({
          id: first.id,
          version: first.version,
          notebookName: first.notebookName,
        }),
      ]);
    }
    expect(toolData((await callTool("get_note", { title: "Alpha" })).body!).note).toMatchObject({
      id: first.id,
      version: first.version,
      contentMarkdown: "原正文",
    });
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "另一本" })).body!,
    ).notebook;
    const other = toolData(
      (
        await callTool("save_note", {
          title: "Alpha",
          contentMarkdown: "另一本正文",
          notebook: { notebookId: notebook.id },
        })
      ).body!,
    ).note;
    expect(other.id).not.toBe(first.id);
    const namedDuplicate = toolData(
      (
        await callTool("save_note", {
          title: "alpha",
          contentMarkdown: "不应覆盖",
          notebook: { notebookName: notebook.name },
        })
      ).body!,
    );
    expect(namedDuplicate.error).toMatchObject({
      code: "NOTE_EXISTS",
      matches: [
        expect.objectContaining({
          id: other.id,
          version: other.version,
          notebookName: notebook.name,
        }),
      ],
    });
    expect(
      toolData((await callTool("search_notes", { query: "Alpha", view: "all" })).body!).notes,
    ).toHaveLength(2);
  });

  test("serializes default create saves and excludes trash from duplicate checks", async () => {
    const args = { title: "并发创建", contentMarkdown: "正文" };
    const results = (
      await Promise.all([callTool("save_note", args, 2), callTool("save_note", args, 3)])
    ).map((response) => toolData(response.body!));
    const created = results.find((result) => result.created === true)!.note;
    expect(results.filter((result) => result.created === true)).toHaveLength(1);
    expect(results.filter((result) => result.error?.code === "NOTE_EXISTS")).toHaveLength(1);
    expect(
      toolData((await callTool("search_notes", { query: args.title, view: "inbox" })).body!).notes,
    ).toHaveLength(1);
    await callTool("manage_notes", {
      notes: [{ noteId: created.id, expectedVersion: created.version }],
      deleted: true,
    });
    const recreated = toolData((await callTool("save_note", args)).body!);
    expect(recreated.created).toBe(true);
    expect(recreated.note.id).not.toBe(created.id);
    expect(toolData((await callTool("search_notes", { view: "trash" })).body!).notes).toHaveLength(
      1,
    );
  });

  test("requires expectedVersion for full updates and rejects former version aliases without writes", async () => {
    const note = toolData(
      (await callTool("save_note", { title: "乐观锁", contentMarkdown: "初始正文" })).body!,
    ).note;
    const rejected = toolData(
      (await callTool("update_note", { noteId: note.id, contentMarkdown: "没有版本" })).body!,
    );
    expect(rejected.error.code).toBe("VERSION_REQUIRED");
    expect(
      toolData((await callTool("get_note", { noteId: note.id })).body!).note.contentMarkdown,
    ).toBe("初始正文");
    const updated = toolData(
      (
        await callTool("update_note", {
          noteId: note.id,
          expectedVersion: note.version,
          contentMarkdown: "新正文",
        })
      ).body!,
    ).note;
    for (const alias of ["version", "baseVersion"]) {
      const legacy = await callTool("update_note", {
        noteId: note.id,
        [alias]: updated.version,
        contentMarkdown: "不应覆盖",
      });
      expect(resultOf(legacy.body!).isError).toBe(true);
      expect(resultOf(legacy.body!).content[0].text).toContain(alias);
      expect(toolData((await callTool("get_note", { noteId: note.id })).body!).note).toMatchObject({
        contentMarkdown: "新正文",
        version: updated.version,
      });
    }
    const stale = toolData(
      (
        await callTool("update_note", {
          noteId: note.id,
          expectedVersion: note.version,
          contentMarkdown: "旧版本覆盖",
        })
      ).body!,
    );
    expect(stale.error).toMatchObject({
      code: "VERSION_CONFLICT",
      current: { version: updated.version },
    });
    expect(stale.error.current.contentMarkdown).toBeUndefined();
    const based = toolData(
      (
        await callTool("update_note", {
          noteId: note.id,
          expectedVersion: updated.version,
          contentMarkdown: "基准正文",
        })
      ).body!,
    ).note;
    const renamed = toolData(
      (await callTool("update_note", { noteId: note.id, title: "仅修改标题" })).body!,
    ).note;
    expect(renamed.version).toBe(based.version + 1);
  });

  test("MCP contracts match registered tools and version enforcement", async () => {
    const listed = await callMcp(modernMcpRequest("tools/list", 90));
    const registered = new Set(
      resultOf(listed.body!).tools.map((tool: { name: string }) => tool.name),
    );
    for (const contract of MCP_CONTRACTS) expect(registered.has(contract.tool)).toBe(true);

    const saveContract = MCP_CONTRACTS.find(({ tool }) => tool === "save_note")!;
    expect(saveContract.fields[0]?.requiredWhen).toBe("mode=upsert 且目标笔记已存在");
    const saveArgs = {
      title: "契约校验",
      notebook: { notebookName: "契约校验", createIfMissing: true },
      mode: "upsert",
    };
    const created = toolData(
      (
        await callTool(
          "save_note",
          { ...saveArgs, contentMarkdown: "# 契约校验\n\n## 小节\n\n初稿" },
          91,
        )
      ).body!,
    );
    expect(created.created).toBe(true);
    const missingSaveVersion = toolData(
      (await callTool("save_note", { ...saveArgs, contentMarkdown: "不应覆盖" }, 92)).body!,
    );
    expect(missingSaveVersion.error.code).toBe("VERSION_REQUIRED");
    const updatedBySave = toolData(
      (
        await callTool(
          "save_note",
          {
            ...saveArgs,
            contentMarkdown: "# 契约校验\n\n## 小节\n\n第二版",
            expectedVersion: created.note.version,
          },
          93,
        )
      ).body!,
    );
    expect(updatedBySave.created).toBe(false);

    const fullUpdate = toolData(
      (await callTool("update_note", { noteId: created.note.id, contentMarkdown: "缺少版本" }, 94))
        .body!,
    );
    expect(fullUpdate.error.code).toBe("VERSION_REQUIRED");
    const titleOnly = toolData(
      (await callTool("update_note", { noteId: created.note.id, title: "只改标题" }, 95)).body!,
    );
    expect(titleOnly.note.title).toBe("只改标题");

    for (const contract of MCP_CONTRACTS.filter(({ tool }) =>
      ["manage_notes", "replace_in_note", "replace_note_section"].includes(tool),
    )) {
      expect(contract.fields[0]?.requiredWhen).toBe("可选");
    }
    const managed = toolData(
      (
        await callTool(
          "manage_notes",
          { notes: [{ noteId: created.note.id }], isFavorite: true },
          96,
        )
      ).body!,
    );
    expect(managed).toMatchObject({ updatedCount: 1, partial: false });
    const bodyThroughManage = await callTool(
      "manage_notes",
      { notes: [{ noteId: created.note.id }], contentMarkdown: "不应更新" },
      99,
    );
    expect(resultOf(bodyThroughManage.body!).isError).toBe(true);
    const replaced = toolData(
      (
        await callTool(
          "replace_in_note",
          { noteId: created.note.id, oldText: "第二版", newText: "替换后" },
          97,
        )
      ).body!,
    );
    expect(replaced.note.version).toBeGreaterThan(titleOnly.note.version);
    const section = toolData(
      (
        await callTool(
          "replace_note_section",
          {
            noteId: created.note.id,
            heading: "小节",
            contentMarkdown: "## 小节\n\n新正文",
          },
          98,
        )
      ).body!,
    );
    expect(section.note.version).toBe(replaced.note.version + 1);
  });

  test("rejects obsolete version names on local writes and manage_notes items", async () => {
    const note = toolData(
      (await callTool("save_note", { title: "版本参数", contentMarkdown: "# 标题\n\n正文" })).body!,
    ).note;
    const writes = [
      ["append_to_note", { contentMarkdown: "追加" }],
      ["replace_in_note", { oldText: "正文", newText: "替换" }],
      ["replace_note_section", { heading: "标题", contentMarkdown: "# 标题\n替换" }],
    ] as const;
    for (const [name, args] of writes) {
      const result = await callTool(name, { noteId: note.id, version: note.version, ...args });
      expect(resultOf(result.body!).isError).toBe(true);
      expect(resultOf(result.body!).content[0].text).toContain("version");
    }
    const obsoleteBatchVersion = await callTool("manage_notes", {
      notes: [{ noteId: note.id, version: note.version }],
      isFavorite: true,
    });
    expect(resultOf(obsoleteBatchVersion.body!).isError).toBe(true);
    expect(toolData((await callTool("get_note", { noteId: note.id })).body!).note).toMatchObject({
      version: note.version,
      contentMarkdown: "# 标题\n\n正文",
      isFavorite: false,
      isDeleted: false,
    });
  });

  test("reads headings outside fences and edits only a selected Markdown section", async () => {
    const markdown =
      "# 总览\n\n开场\n\n## 结论\n\n旧结论\n\n### 子节\n\n子内容\n\n## 尾声\n\n保留尾声\n\n```md\n# 代码里的标题\n```\n";
    const note = toolData(
      (await callTool("save_note", { title: "章节编辑", contentMarkdown: markdown })).body!,
    ).note;
    const outline = toolData((await callTool("get_note_outline", { noteId: note.id })).body!);
    expect(outline.headings.map((heading: { text: string }) => heading.text)).toEqual([
      "总览",
      "结论",
      "子节",
      "尾声",
    ]);
    expect(outline.headings.map((heading: { level: number }) => heading.level)).toEqual([
      1, 2, 3, 2,
    ]);
    const sectionId = outline.headings[1].sectionId;
    const section = toolData(
      (await callTool("get_note_section", { noteId: note.id, sectionId })).body!,
    ).section;
    expect(section.contentMarkdown).toContain("旧结论");
    expect(section.contentMarkdown).toContain("子内容");
    expect(section.contentMarkdown).not.toContain("保留尾声");
    const replaced = toolData(
      (
        await callTool("replace_note_section", {
          noteId: note.id,
          heading: "结论",
          contentMarkdown: "## 结论\n\n新的结论\n\n",
          expectedVersion: note.version,
        })
      ).body!,
    ).note;
    expect(replaced.contentMarkdown).toBeUndefined();
    const final = toolData((await callTool("get_note", { noteId: note.id })).body!).note
      .contentMarkdown;
    expect(final).toBe(
      markdown.replace("## 结论\n\n旧结论\n\n### 子节\n\n子内容\n\n", "## 结论\n\n新的结论\n\n"),
    );
    const stale = toolData(
      (
        await callTool("replace_note_section", {
          noteId: note.id,
          heading: "结论",
          contentMarkdown: "## 结论\n旧版本",
          expectedVersion: note.version,
        })
      ).body!,
    );
    expect(stale.error.code).toBe("VERSION_CONFLICT");
    expect(stale.error.current.contentMarkdown).toBeUndefined();
  });

  test("skips full-note statistics throughout an opt-in section edit", async () => {
    const markdown = "## 甲\n\n旧内容\n\n## 乙\n\n保留内容\n";
    const note = toolData(
      (await callTool("save_note", { title: "章节统计", contentMarkdown: markdown })).body!,
    ).note;
    const withoutStats = (metadata: Record<string, unknown>) => {
      for (const key of ["textCharacterCount", "wordCount"])
        expect(metadata).not.toHaveProperty(key);
    };

    const outline = toolData(
      (await callTool("get_note_outline", { noteId: note.id, includeStats: false })).body!,
    );
    withoutStats(outline.note);
    const section = toolData(
      (
        await callTool("get_note_section", {
          noteId: note.id,
          sectionId: outline.headings[0].sectionId,
          includeStats: false,
        })
      ).body!,
    );
    withoutStats(section.note);
    expect(section.version).toBe(note.version);
    expect(section.section.contentMarkdown).toBe("## 甲\n\n旧内容\n\n");

    const input = {
      noteId: note.id,
      heading: "甲",
      contentMarkdown: "## 甲\n\n替换内容",
      expectedVersion: section.version,
      includeStats: false,
    };
    const replaced = toolData((await callTool("replace_note_section", input)).body!).note;
    withoutStats(replaced);
    expect(replaced.version).toBe(note.version + 1);
    expect(replaced).not.toHaveProperty("contentMarkdown");
    const stale = toolData((await callTool("replace_note_section", input)).body!).error;
    expect(stale.code).toBe("VERSION_CONFLICT");
    expect(stale.currentVersion).toBe(replaced.version);
    withoutStats(stale.current);
    expect(stale.current).not.toHaveProperty("contentMarkdown");

    const full = toolData(
      (
        await callTool("replace_note_section", {
          ...input,
          expectedVersion: replaced.version,
          includeContent: true,
        })
      ).body!,
    ).note;
    withoutStats(full);
    expect(full.contentMarkdown).toBe(markdown.replace("旧内容", "替换内容"));
    const defaultResult = toolData(
      (await callTool("get_note_section", { noteId: note.id, heading: "甲" })).body!,
    );
    expect(defaultResult.note.wordCount).toBeGreaterThan(0);
  });

  test("requires disambiguation for repeated headings and supports selecting an occurrence", async () => {
    const note = toolData(
      (
        await callTool("save_note", {
          title: "重复章节",
          contentMarkdown: "## 结论\n甲\n\n## 结论\n乙\n",
        })
      ).body!,
    ).note;
    const ambiguous = await callTool("get_note_section", { noteId: note.id, heading: "结论" });
    expect(toolData(ambiguous.body!).error.code).toBe("AMBIGUOUS_SECTION");
    const second = toolData(
      (await callTool("get_note_section", { noteId: note.id, heading: "结论", occurrence: 2 }))
        .body!,
    ).section;
    expect(second.contentMarkdown).toContain("乙");
    expect(second.contentMarkdown).not.toContain("甲");
    const replaced = toolData(
      (
        await callTool("replace_note_section", {
          noteId: note.id,
          heading: "结论",
          occurrence: 2,
          contentMarkdown: "## 结论\n丙\n",
          includeContent: true,
        })
      ).body!,
    ).note;
    expect(replaced.contentMarkdown).toBe("## 结论\n甲\n\n## 结论\n丙\n");
    expect(
      toolData(
        (await callTool("get_note_section", { noteId: note.id, sectionId: "missing" })).body!,
      ).error.code,
    ).toBe("SECTION_NOT_FOUND");
  });

  test("keeps a following Setext heading separate when section replacement has no trailing newline", async () => {
    const note = toolData(
      (
        await callTool("save_note", {
          title: "Setext 章节边界",
          contentMarkdown: "# A\nx\n\nB\n===\ny",
        })
      ).body!,
    ).note;
    await callTool("replace_note_section", {
      noteId: note.id,
      heading: "A",
      contentMarkdown: "# A\nnew",
      expectedVersion: note.version,
    });
    const outline = toolData((await callTool("get_note_outline", { noteId: note.id })).body!);
    expect(
      outline.headings.map((heading: { text: string; level: number }) => ({
        text: heading.text,
        level: heading.level,
      })),
    ).toEqual([
      { text: "A", level: 1 },
      { text: "B", level: 1 },
    ]);
    const second = toolData(
      (await callTool("get_note_section", { noteId: note.id, heading: "B" })).body!,
    ).section;
    expect(second.contentMarkdown).toBe("B\n===\ny");
    const current = toolData((await callTool("get_note", { noteId: note.id })).body!).note;
    expect(current.contentMarkdown).toBe("# A\nnew\n\nB\n===\ny");
  });

  test("rejects old section IDs after body changes and counts emoji as rendered characters", async () => {
    const note = toolData(
      (await callTool("save_note", { title: "章节标识安全", contentMarkdown: "## 标题\n😀😀\n" }))
        .body!,
    ).note;
    expect(note).toMatchObject({ textCharacterCount: 4, wordCount: 4 });
    const outline = toolData((await callTool("get_note_outline", { noteId: note.id })).body!);
    const oldId = outline.headings[0].sectionId;
    const appended = toolData(
      (await callTool("append_to_note", { noteId: note.id, contentMarkdown: "补充" })).body!,
    ).note;
    expect(appended).toMatchObject({ textCharacterCount: 6, wordCount: 6 });
    const obsolete = toolData(
      (
        await callTool("replace_note_section", {
          noteId: note.id,
          sectionId: oldId,
          contentMarkdown: "## 标题\n不应覆盖",
        })
      ).body!,
    );
    expect(obsolete.error.code).toBe("SECTION_NOT_FOUND");
    const current = toolData((await callTool("get_note", { noteId: note.id })).body!).note;
    expect(current.contentMarkdown).toBe("## 标题\n😀😀\n补充");
  });

  test("combines tag filters, sorts searches, and explains matching fields", async () => {
    const first = toolData(
      (
        await callTool("save_note", {
          title: "题目命中",
          contentMarkdown: "普通正文",
          tags: ["甲", "乙"],
        })
      ).body!,
    ).note;
    const second = toolData(
      (
        await callTool("save_note", {
          title: "另一篇",
          contentMarkdown: "正文中有命中",
          tags: ["乙"],
        })
      ).body!,
    ).note;
    database
      .query("UPDATE notes SET created_at = ?, updated_at = ? WHERE id = ?")
      .run(100, 300, first.id);
    database
      .query("UPDATE notes SET created_at = ?, updated_at = ? WHERE id = ?")
      .run(200, 250, second.id);
    const allTags = toolData(
      (await callTool("search_notes", { tags: ["甲", "乙"], tagMode: "all" })).body!,
    );
    expect(allTags.notes.map((item: { id: string }) => item.id)).toEqual([first.id]);
    const anyTags = toolData(
      (await callTool("search_notes", { tags: ["甲", "乙"], tagMode: "any", sort: "created_desc" }))
        .body!,
    );
    expect(anyTags.notes.map((item: { id: string }) => item.id)).toEqual([second.id, first.id]);
    const updated = toolData(
      (await callTool("search_notes", { tags: ["乙"], sort: "updated_desc" })).body!,
    );
    expect(updated.notes.map((item: { id: string }) => item.id)).toEqual([first.id, second.id]);
    const firstPage = toolData(
      (await callTool("search_notes", { tags: ["乙"], sort: "created_desc", limit: 1 })).body!,
    );
    const secondPage = toolData(
      (
        await callTool("search_notes", {
          tags: ["乙"],
          sort: "created_desc",
          limit: 1,
          cursor: firstPage.nextCursor,
        })
      ).body!,
    );
    expect(firstPage.notes.map((item: { id: string }) => item.id)).toEqual([second.id]);
    expect(secondPage.notes.map((item: { id: string }) => item.id)).toEqual([first.id]);
    const matches = toolData(
      (await callTool("search_notes", { query: "命中", sort: "relevance" })).body!,
    ).notes;
    expect(matches.find((item: { id: string }) => item.id === first.id).match.field).toBe("title");
    expect(matches.find((item: { id: string }) => item.id === second.id).match.field).toBe(
      "content",
    );
    const tags = toolData((await callTool("search_notes", { tags: ["甲"] })).body!).notes;
    expect(tags[0].match.field).toBe("tag");
  });

  test("previews notebook deletion without mutation or confirmation and includes trashed notes", async () => {
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "旧资料" })).body!,
    ).notebook;
    const note = toolData(
      (
        await callTool("save_note", {
          title: "保留笔记",
          notebook: { notebookName: notebook.name },
        })
      ).body!,
    ).note;
    await callTool("manage_notes", { notes: [{ noteId: note.id }], deleted: true });
    const preview = toolData(
      (await callTool("delete_notebook", { notebookName: notebook.name, dryRun: true })).body!,
    );
    expect(preview).toMatchObject({ wouldDeleteNotebook: notebook.name, wouldMoveNotes: 1 });
    expect(toolData((await callTool("get_note", { noteId: note.id })).body!).note.notebookId).toBe(
      notebook.id,
    );
    expect(
      toolData((await callTool("list_notebooks", {})).body!).notebooks.some(
        (item: { id: string }) => item.id === notebook.id,
      ),
    ).toBe(true);
  });

  test("returns note links only from a configured valid public URL", async () => {
    const withoutOrigin = toolData(
      (await callTool("save_note", { title: "无公共链接" })).body!,
    ).note;
    expect(withoutOrigin.webUrl).toBeUndefined();
    expect(withoutOrigin.deepLink).toBeUndefined();
    const environment = {
      ...credentials,
      XIANGYING_MCP_TOKEN: token,
      PUBLIC_URL: "https://notes.example.com",
    };
    const note = toolData(
      (await callTool("save_note", { title: "公共链接", contentMarkdown: "正文" }, 2, environment))
        .body!,
    ).note;
    expect(note.webUrl).toBe(`https://notes.example.com/app?note=${note.id}`);
    expect(note.deepLink).toBeUndefined();
    expect(
      toolData((await callTool("get_note", { noteId: note.id }, 3, environment)).body!).note.webUrl,
    ).toBe(note.webUrl);
    const invalidEnvironment = { ...environment, PUBLIC_URL: "javascript:alert(1)" };
    const invalid = toolData(
      (await callTool("get_note", { noteId: note.id }, 4, invalidEnvironment)).body!,
    ).note;
    expect(invalid.webUrl).toBeUndefined();
  });

  test("rejects removed tool names rather than redirecting them", async () => {
    for (const name of ["note_operation", "list_trash"]) {
      const result = await callTool(name, {});
      expect(result.body?.error).toBeDefined();
      expect(result.body?.result).toBeUndefined();
    }
  });

  test("authenticates only with a path token and rejects bearer headers, cookies, and the import token", async () => {
    const unconfigured = await request(`${MCP_PATH}/${token}`, { method: "POST" });
    expect(unconfigured.response.status).toBe(503);
    expect(unconfigured.body?.error.code).toBe("MCP_AUTH_NOT_CONFIGURED");

    const configuredEnvironment = {
      ...credentials,
      XIANGYING_MCP_TOKEN: token,
      XIANGYING_API_TOKEN: "shortcut-import-token-1234567890",
    };
    const invalid = await request(
      `${MCP_PATH}/wrong-token`,
      { method: "POST" },
      configuredEnvironment,
    );
    expect(invalid.response.status).toBe(401);
    expect(invalid.response.headers.get("Cache-Control")).toBe("no-store");
    expect(invalid.response.headers.get("Referrer-Policy")).toBe("no-referrer");

    const nestedTokenPath = await request(
      `${MCP_PATH}/${token}/extra`,
      { method: "POST" },
      configuredEnvironment,
    );
    expect(nestedTokenPath.response.status).toBe(401);

    const headerOnly = await request(
      MCP_PATH,
      { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      configuredEnvironment,
    );
    expect(headerOnly.response.status).toBe(401);

    const apiToken = await request(
      `${MCP_PATH}/shortcut-import-token-1234567890`,
      { method: "POST" },
      configuredEnvironment,
    );
    expect(apiToken.response.status).toBe(401);

    const loginResponse = await handleRequest(
      new Request("http://xiangying.test/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: credentials.XIANGYING_USERNAME,
          password: credentials.XIANGYING_PASSWORD,
        }),
      }),
      { database, environment: configuredEnvironment, assetRoot },
    );
    const cookie = loginResponse.headers.get("Set-Cookie")?.split(";", 1)[0];
    const cookieOnly = await request(
      MCP_PATH,
      { method: "POST", headers: cookie ? { Cookie: cookie } : {} },
      configuredEnvironment,
    );
    expect(cookieOnly.response.status).toBe(401);
  });

  test("rate limits MCP requests per client and token", async () => {
    const configuredEnvironment = {
      ...credentials,
      XIANGYING_MCP_TOKEN: token,
    };
    let lastStatus = 0;
    let retryAfter: string | null = null;
    for (let index = 0; index <= MCP_RATE_LIMIT_MAX_REQUESTS; index += 1) {
      const result = await request(
        `${MCP_PATH}/${token}`,
        { method: "POST" },
        configuredEnvironment,
      );
      lastStatus = result.response.status;
      retryAfter = result.response.headers.get("Retry-After");
    }
    expect(lastStatus).toBe(429);
    expect(retryAfter).not.toBeNull();
  });

  test("validates Origin when present and accepts native clients without Origin", async () => {
    const environment = {
      ...credentials,
      XIANGYING_MCP_TOKEN: token,
      PUBLIC_URL: "https://notes.example.com",
    };
    const invalidOrigin = await handleRequest(
      new Request(`https://notes.example.com${MCP_PATH}/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      }),
      { database, environment, assetRoot },
    );
    expect(invalidOrigin.status).toBe(403);

    const noOrigin = await callMcp(modernMcpRequest("tools/list", 1), environment);
    expect(noOrigin.response.status).toBe(200);
    const tools = resultOf(noOrigin.body!).tools;
    expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual(
      [
        "list_notebooks",
        "ensure_notebook",
        "update_notebook",
        "delete_notebook",
        "search_notes",
        "semantic_search_notes",
        "get_note",
        "get_notes_batch",
        "get_note_outline",
        "get_note_section",
        "save_note",
        "update_note",
        "replace_in_note",
        "replace_note_section",
        "append_to_note",
        "manage_notes",
        "list_kanban_cards",
        "manage_kanban_card",
      ].sort(),
    );
    const assertClosedSchemas = (schema: Record<string, any>) => {
      if ((schema.type === "object" || schema.properties) && !schema.oneOf && !schema.anyOf)
        expect(schema.additionalProperties).toBe(false);
      for (const property of Object.values(schema.properties ?? {})) {
        if (property && typeof property === "object")
          assertClosedSchemas(property as Record<string, any>);
      }
      if (schema.items && typeof schema.items === "object")
        assertClosedSchemas(schema.items as Record<string, any>);
      for (const branch of [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])])
        assertClosedSchemas(branch);
    };
    const assertNoPattern = (schema: Record<string, any>) => {
      expect(schema.pattern).toBeUndefined();
      for (const property of Object.values(schema.properties ?? {})) {
        if (property && typeof property === "object")
          assertNoPattern(property as Record<string, any>);
      }
      if (schema.items && typeof schema.items === "object")
        assertNoPattern(schema.items as Record<string, any>);
      for (const branch of [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])])
        assertNoPattern(branch);
    };
    for (const tool of tools) {
      assertClosedSchemas(tool.inputSchema);
      assertNoPattern(tool.inputSchema);
    }
    const updateSchema = tools.find(
      (tool: { name: string }) => tool.name === "update_note",
    ).inputSchema;
    expect(Object.keys(updateSchema.properties)).toEqual([
      "noteId",
      "expectedVersion",
      "title",
      "contentMarkdown",
      "includeContent",
    ]);
    expect(updateSchema.required).toEqual(["noteId"]);
    expect(updateSchema.additionalProperties).toBe(false);
    for (const tool of tools) expect(tool.description.length).toBeLessThan(400);
    const searchTool = tools.find((tool: { name: string }) => tool.name === "search_notes");
    expect(
      tools.some((tool: { name: string }) =>
        ["create_share", "list_shares", "revoke_share"].includes(tool.name),
      ),
    ).toBe(false);
    expect(searchTool.inputSchema.properties.view.enum).toEqual([
      "all",
      "inbox",
      "favorites",
      "trash",
    ]);
    expect(searchTool.inputSchema.properties.sort.enum).toEqual([
      "relevance",
      "updated_desc",
      "created_desc",
    ]);
    expect(searchTool.inputSchema.properties.tagMode.enum).toEqual(["all", "any"]);
    expect(searchTool.inputSchema.properties.tag).toBeUndefined();
    expect(searchTool.inputSchema.properties.tags.type).toBe("array");
    expect(
      tools.some((tool: { name: string }) =>
        [
          "note_operation",
          "list_trash",
          "create_notebook",
          "create_note",
          "insert_into_note",
          "manage_note",
          "batch_update_notes",
        ].includes(tool.name),
      ),
    ).toBe(false);
    const replaceSchema = tools.find(
      (tool: { name: string }) => tool.name === "replace_in_note",
    ).inputSchema;
    expect(Object.keys(replaceSchema.properties)).toEqual([
      "noteId",
      "oldText",
      "newText",
      "replaceAll",
      "occurrence",
      "expectedVersion",
      "applyToLatest",
      "includeContent",
    ]);
    const manageNotesTool = tools.find((tool: { name: string }) => tool.name === "manage_notes");
    expect(manageNotesTool.inputSchema.properties.notebookName.type).toBe("string");
    expect(manageNotesTool.inputSchema.properties.notes.items.required).toEqual(["noteId"]);
    expect(manageNotesTool.description).toContain("partial");
    const saveTool = tools.find((tool: { name: string }) => tool.name === "save_note");
    expect(saveTool.inputSchema.properties.mode.default).toBe("create");
    expect(saveTool.inputSchema.properties.kanbanStatus.enum).toEqual(["inbox", "doing", "done"]);
    expect(saveTool.inputSchema.properties.allowDuplicateTitle.type).toBe("boolean");
    expect(saveTool.description).toContain("create");
    expect(saveTool.description).toContain("NOTE_EXISTS");
    for (const name of [
      "save_note",
      "update_note",
      "replace_in_note",
      "replace_note_section",
      "append_to_note",
    ]) {
      const tool = tools.find((entry: { name: string }) => entry.name === name);
      expect(tool.description).toContain("图片");
    }
    const getNoteTool = tools.find((tool: { name: string }) => tool.name === "get_note");
    expect(getNoteTool.inputSchema.properties.notebookName.type).toBe("string");
    expect(getNoteTool.description).toContain("ASCII");
    expect(getNoteTool.description).toContain("首尾空白");
    expect(getNoteTool.description).toContain("includeContent");
    expect(getNoteTool.description).toContain("matchCount");

    const validOriginRequest = modernMcpRequest("tools/list", 2);
    validOriginRequest.headers.set("Origin", "https://notes.example.com");
    const validOrigin = await callMcp(validOriginRequest, environment);
    expect(validOrigin.response.status).toBe(200);
  });

  test("semantic MCP search reports an unconfigured embedding service", async () => {
    const result = toolData((await callTool("semantic_search_notes", { query: "水果" })).body!);
    expect(result.error.code).toBe("SEMANTIC_NOT_CONFIGURED");
  });

  test("semantic search returns indexed results, progress and provider errors through MCP", async () => {
    let unavailable = false;
    const embedding = Bun.serve({
      port: 0,
      fetch: () =>
        unavailable
          ? new Response(null, { status: 503 })
          : Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
    });
    const environment = {
      ...credentials,
      XIANGYING_MCP_TOKEN: token,
      XIANGYING_EMBEDDING_URL: String(embedding.url),
      XIANGYING_EMBEDDING_MODEL: "test",
      XIANGYING_EMBEDDING_QUERY_CACHE: "0",
    };
    try {
      const first = toolData(
        (
          await callTool(
            "save_note",
            { title: "语义笔记", contentMarkdown: "苹果和水果" },
            1,
            environment,
          )
        ).body!,
      ).note;
      await callTool("save_note", { title: "另一篇", contentMarkdown: "其他内容" }, 2, environment);
      const config = semanticConfig(environment)!;
      await indexOneSemanticNote(database, config);
      let result = toolData(
        (await callTool("semantic_search_notes", { query: "水果", limit: 1 }, 3, environment))
          .body!,
      );
      expect(result.incomplete).toBe(true);
      expect(result.pending).toBeGreaterThan(0);
      while (await indexOneSemanticNote(database, config)) {}
      result = toolData(
        (
          await callTool(
            "semantic_search_notes",
            { query: "水果", notebookName: first.notebookName, limit: 1 },
            4,
            environment,
          )
        ).body!,
      );
      expect(result.notes).toHaveLength(1);
      expect(result.notes[0].semanticScore).toBeNumber();
      expect(result.notes[0].semanticPosition).toBeNumber();
      expect(result.notes[0].semanticSnippet).toBeString();
      expect(result.notes[0].semanticEvidence).toMatchObject({
        version: 1,
        anchor: { kind: "text" },
      });
      expect(result.notes[0]).not.toHaveProperty("contentMarkdown");
      expect(result.incomplete).toBe(false);
      expect(result.pending).toBe(0);
      unavailable = true;
      const failed = toolData(
        (await callTool("semantic_search_notes", { query: "水果" }, 5, environment)).body!,
      );
      expect(failed.error.code).toBe("SEMANTIC_PROVIDER_ERROR");
    } finally {
      await embedding.stop(true);
    }
  });

  test("provides server-level usage instructions during discovery", async () => {
    const discovered = await callMcp(modernMcpRequest("server/discover", 1), {
      ...credentials,
      XIANGYING_MCP_TOKEN: token,
    });
    expect(discovered.response.status).toBe(200);
    const instructions = resultOf(discovered.body!).instructions;
    const listed = await callMcp(modernMcpRequest("tools/list", 2));
    const tools = resultOf(listed.body!).tools as { name: string }[];
    for (const { name } of tools) expect(instructions).toMatch(new RegExp(`\\b${name}\\b`));
    expect(instructions).toMatch(/save_note.+allowDuplicateTitle.+kanbanStatus/);
    expect(instructions).toMatch(
      /Pele.+Mermaid.+全部内置图表类型.+优先使用.+`mermaid`.+围栏代码块/,
    );
    expect(instructions).toMatch(/semantic_search_notes.+incomplete.+pending/);
    expect(instructions).toMatch(/structuredContent.+ok.+error\.code/);
    expect(instructions).toMatch(/note\.version.+expectedVersion.+expectedUpdatedAt.+先重读/);
  });

  test("keeps tag and color validation on the server without publishing regex patterns", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const listed = await callMcp(modernMcpRequest("tools/list", 1), environment);
    const tools = resultOf(listed.body!).tools as Array<{
      name: string;
      description: string;
      inputSchema: Record<string, any>;
    }>;
    const semanticSearchTool = tools.find((tool) => tool.name === "semantic_search_notes")!;
    expect(semanticSearchTool.description).toContain("远程嵌入服务");
    expect(semanticSearchTool.inputSchema.properties.limit.description).toContain("默认 10");
    expect(semanticSearchTool.inputSchema.properties.query.description).toContain("主题");
    const search = tools.find((tool) => tool.name === "search_notes")!;
    expect(search.inputSchema.properties.tag).toBeUndefined();
    expect(search.inputSchema.properties.tags.items).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 40,
    });
    expect(search.inputSchema.properties.tags.items.pattern).toBeUndefined();
    const updateNotebookTool = tools.find((tool) => tool.name === "update_notebook")!;
    expect(updateNotebookTool.inputSchema.properties.color.minLength).toBeUndefined();
    expect(updateNotebookTool.inputSchema.properties.color.maxLength).toBeUndefined();

    const invalidSearchTag = await callTool("search_notes", { tags: ["bad tag"] }, 2, environment);
    expect(toolData(invalidSearchTag.body!).error).toMatchObject({
      code: "INVALID_ARGUMENT",
      field: "tags",
      invalidTags: ["bad tag"],
    });

    const invalidCreateTag = await callTool(
      "save_note",
      {
        title: "非法标签不会写入",
        contentMarkdown: "正文",
        tags: ["含空格 标签", "正常标签"],
      },
      3,
      environment,
    );
    expect(toolData(invalidCreateTag.body!).error).toMatchObject({
      code: "INVALID_ARGUMENT",
      field: "tags",
      invalidTags: ["含空格 标签"],
    });

    const validNote = toolData(
      (await callTool("save_note", { title: "批量非法标签定位" }, 7, environment)).body!,
    ).note;
    const invalidBatchTags = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: validNote.id, expectedVersion: validNote.version }],
        tags: ["bad tag", "valid_tag"],
      },
      8,
      environment,
    );
    expect(toolData(invalidBatchTags.body!).error).toMatchObject({
      code: "INVALID_ARGUMENT",
      field: "tags",
      invalidTags: ["bad tag"],
    });

    const invalidNotebookColor = await callTool(
      "ensure_notebook",
      {
        name: "非法颜色校验",
        color: "#GGGGGG",
      },
      4,
      environment,
    );
    expect(toolData(invalidNotebookColor.body!).error).toMatchObject({
      code: "INVALID_ARGUMENT",
      field: "color",
      message: "请输入有效的六位十六进制颜色",
    });

    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "更新颜色校验" }, 5, environment)).body!,
    ).notebook;
    const invalidUpdatedNotebookColor = await callTool(
      "update_notebook",
      {
        notebookId: notebook.id,
        color: "#xyz",
        expectedUpdatedAt: notebook.updatedAt,
      },
      6,
      environment,
    );
    expect(toolData(invalidUpdatedNotebookColor.body!).error).toMatchObject({
      code: "INVALID_ARGUMENT",
      field: "color",
      message: "请输入有效的六位十六进制颜色",
    });
  });

  test("redacts MCP path tokens from application error log paths", () => {
    expect(redactSensitivePath(`${MCP_PATH}/${token}`)).toBe(`${MCP_PATH}/[REDACTED]`);
    expect(redactSensitivePath(`${MCP_PATH}/${token}/extra`)).toBe(`${MCP_PATH}/[REDACTED]/extra`);
  });

  test("creates, renames, and deletes a notebook while preserving its notes", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = await callTool(
      "ensure_notebook",
      {
        name: "MCP 项目资料",
        color: "#52675b",
        icon: "briefcase",
      },
      1,
      environment,
    );
    expect(created.response.status).toBe(200);
    const notebook = toolData(created.body!).notebook;
    expect(notebook).toMatchObject({
      name: "MCP 项目资料",
      color: "#52675b",
      icon: "briefcase",
      isSystem: false,
      count: 0,
    });
    expect(typeof notebook.id).toBe("string");

    const note = await callTool(
      "save_note",
      { title: "项目会议", notebook: { notebookId: notebook.id } },
      2,
      environment,
    );
    const createdNote = toolData(note.body!).note;
    expect(createdNote.notebookId).toBe(notebook.id);
    expect(toolData(note.body!).note.contentMarkdown).toBeUndefined();

    const renamed = await callTool(
      "update_notebook",
      {
        notebookId: notebook.id,
        name: "MCP 项目资料（已重命名）",
        color: "#62776a",
        expectedUpdatedAt: notebook.updatedAt,
      },
      3,
      environment,
    );
    expect(toolData(renamed.body!).notebook).toMatchObject({
      id: notebook.id,
      name: "MCP 项目资料（已重命名）",
      color: "#62776a",
    });

    const withoutConfirmation = await callTool(
      "delete_notebook",
      { notebookId: notebook.id },
      4,
      environment,
    );
    expect(resultOf(withoutConfirmation.body!).isError).toBe(true);

    const wrongCount = await callTool(
      "delete_notebook",
      { notebookId: notebook.id, confirm: true, expectedNoteCount: 99 },
      4,
      environment,
    );
    expect(toolData(wrongCount.body!).error.code).toBe("NOTEBOOK_COUNT_MISMATCH");

    const deleted = await callTool(
      "delete_notebook",
      { notebookId: notebook.id, confirm: true },
      4,
      environment,
    );
    expect(toolData(deleted.body!)).toMatchObject({
      ok: true,
      movedCount: 1,
      versionsInvalidated: true,
    });
    const preservedNote = toolData(
      (await callTool("get_note", { noteId: createdNote.id }, 5, environment)).body!,
    ).note;
    expect(preservedNote.notebookId).not.toBe(notebook.id);
    expect(preservedNote.notebookName).toBe("收件箱");
    const inboxes = toolData(
      (await callTool("list_notebooks", {}, 6, environment)).body!,
    ).notebooks;
    expect(inboxes.some((entry: { id: string }) => entry.id === notebook.id)).toBe(false);
    expect(inboxes[0].updatedAtISO).toBe(new Date(inboxes[0].updatedAt * 1000).toISOString());

    const systemNotebook = inboxes.find((entry: { isSystem: boolean }) => entry.isSystem);
    const rejectedDeletion = await callTool(
      "delete_notebook",
      { notebookId: systemNotebook.id, confirm: true },
      7,
      environment,
    );
    expect(resultOf(rejectedDeletion.body!).isError).toBeUndefined();
    expect(toolData(rejectedDeletion.body!).error.code).toBe("SYSTEM_NOTEBOOK");

    const missingNotebookCreate = await callTool(
      "save_note",
      { title: "缺失笔记本", notebook: { notebookId: "missing-notebook-id" } },
      8,
      environment,
    );
    expect(toolData(missingNotebookCreate.body!).error).toMatchObject({
      code: "NOT_FOUND",
      target: "notebook",
    });
    const existingNote = toolData(
      (await callTool("save_note", { title: "笔记本错误码一致性" }, 9, environment)).body!,
    ).note;
    const missingNotebookUpdate = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: existingNote.id, expectedVersion: existingNote.version }],
        notebookId: "missing-notebook-id",
      },
      10,
      environment,
    );
    expect(toolData(missingNotebookUpdate.body!).results[0].error).toMatchObject({
      code: "NOT_FOUND",
      target: "notebook",
    });
  });

  test("confirms notebook deletion against totalCount including trashed notes", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "含回收站笔记的笔记本" }, 1, environment)).body!,
    ).notebook;
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "已删除的笔记", notebook: { notebookId: notebook.id } },
          2,
          environment,
        )
      ).body!,
    ).note;
    const deleted = await callTool(
      "manage_notes",
      { notes: [{ noteId: created.id, expectedVersion: created.version }], deleted: true },
      3,
      environment,
    );
    const trashed = toolData(deleted.body!).results[0].note;

    const listed = toolData((await callTool("list_notebooks", {}, 4, environment)).body!).notebooks;
    const listedNotebook = listed.find((item: { id: string }) => item.id === notebook.id);
    expect(listedNotebook).toMatchObject({ count: 0, totalCount: 1 });

    const wrongCount = await callTool(
      "delete_notebook",
      {
        notebookId: notebook.id,
        confirm: true,
        expectedNoteCount: listedNotebook.count,
      },
      5,
      environment,
    );
    expect(toolData(wrongCount.body!).error).toMatchObject({
      code: "NOTEBOOK_COUNT_MISMATCH",
      actualCount: 1,
      expectedNoteCount: 0,
    });
    expect(
      toolData((await callTool("list_notebooks", {}, 6, environment)).body!).notebooks.some(
        (item: { id: string }) => item.id === notebook.id,
      ),
    ).toBe(true);

    const deletedNotebook = await callTool(
      "delete_notebook",
      {
        notebookId: notebook.id,
        confirm: true,
        expectedNoteCount: listedNotebook.totalCount,
      },
      7,
      environment,
    );
    expect(toolData(deletedNotebook.body!)).toMatchObject({ ok: true, movedCount: 1 });
    const movedNote = toolData(
      (await callTool("get_note", { noteId: trashed.id }, 8, environment)).body!,
    ).note;
    expect(movedNote.notebookId).not.toBe(notebook.id);
    expect(movedNote.isDeleted).toBe(true);
  });

  test("adds requested tags on a clean line after trailing newlines", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const trailingNewline = await callTool(
      "save_note",
      {
        title: "标签换行格式",
        contentMarkdown: "正文末行\n",
        tags: ["格式标签"],
        includeContent: true,
      },
      1,
      environment,
    );
    expect(toolData(trailingNewline.body!).note.contentMarkdown).toBe("正文末行\n#格式标签");

    const trailingWhitespace = await callTool(
      "save_note",
      {
        title: "标签尾随空白格式",
        contentMarkdown: "正文末行\n  \t",
        tags: ["格式标签"],
        includeContent: true,
      },
      2,
      environment,
    );
    expect(toolData(trailingWhitespace.body!).note.contentMarkdown).toBe("正文末行\n#格式标签");
  });

  test("appends, inserts by unique anchor, lists trash, and restores soft-deleted notes", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = await callTool(
      "save_note",
      { title: "追加与删除测试", contentMarkdown: "原有正文" },
      1,
      environment,
    );
    const note = toolData(created.body!).note;
    expect(note.contentMarkdown).toBeUndefined();
    expect(note.isDeleted).toBe(false);

    const appended = await callTool(
      "append_to_note",
      {
        noteId: note.id,
        expectedVersion: note.version,
        contentMarkdown: "\n追加内容",
      },
      2,
      environment,
    );
    const appendResult = toolData(appended.body!).note;
    expect(appendResult.version).toBe(2);
    expect(appendResult.contentMarkdown).toBeUndefined();
    expect(
      toolData((await callTool("get_note", { noteId: note.id }, 3, environment)).body!).note
        .contentMarkdown,
    ).toBe("原有正文\n追加内容");

    const deleted = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id, expectedVersion: appendResult.version }], deleted: true },
      8,
      environment,
    );
    const deletedNote = toolData(deleted.body!).results[0].note;
    expect(deletedNote.deletedAt).not.toBeNull();
    expect(deletedNote.version).toBe(3);
    const deletedAgain = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id, expectedVersion: deletedNote.version }], deleted: true },
      9,
      environment,
    );
    expect(toolData(deletedAgain.body!).results[0]).toMatchObject({
      noop: true,
      note: { version: deletedNote.version, deletedAt: deletedNote.deletedAt },
    });
    const trash = await callTool(
      "search_notes",
      { view: "trash", limit: 5, previewLength: 20 },
      10,
      environment,
    );
    const trashedNote = toolData(trash.body!).notes.find(
      (entry: { id: string }) => entry.id === note.id,
    );
    expect(trashedNote).toMatchObject({
      id: note.id,
      deletedAt: deletedNote.deletedAt,
      version: deletedNote.version,
    });
    expect(trashedNote.updatedAtISO).toBe(new Date(trashedNote.updatedAt * 1000).toISOString());
    expect(Array.from(trashedNote.preview).length).toBeLessThanOrEqual(20);
    const reread = await callTool("get_note", { noteId: note.id }, 11, environment);
    expect(toolData(reread.body!).note.deletedAt).not.toBeNull();
    expect(toolData(reread.body!).note.isDeleted).toBe(true);
    const restored = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id, expectedVersion: deletedNote.version }], deleted: false },
      12,
      environment,
    );
    const restoredNote = toolData(restored.body!).results[0].note;
    expect(restoredNote.deletedAt).toBeNull();
    expect(restoredNote.isDeleted).toBe(false);
    const alreadyRestored = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id, expectedVersion: restoredNote.version }], deleted: false },
      13,
      environment,
    );
    expect(toolData(alreadyRestored.body!).results[0].noop).toBe(true);
    expect(toolData(alreadyRestored.body!).results[0].note.version).toBe(restoredNote.version);
  });

  test("batch restore supports deleted:false and marks repeated batch deletes as no-op", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const first = toolData(
      (await callTool("save_note", { title: "批量恢复甲" }, 1, environment)).body!,
    ).note;
    const second = toolData(
      (await callTool("save_note", { title: "批量恢复乙" }, 2, environment)).body!,
    ).note;
    const trashedFirst = toolData(
      (
        await callTool(
          "manage_notes",
          { notes: [{ noteId: first.id, expectedVersion: first.version }], deleted: true },
          3,
          environment,
        )
      ).body!,
    ).results[0].note;
    const trashedSecond = toolData(
      (
        await callTool(
          "manage_notes",
          { notes: [{ noteId: second.id, expectedVersion: second.version }], deleted: true },
          4,
          environment,
        )
      ).body!,
    ).results[0].note;
    const notes = [trashedFirst, trashedSecond].map((note) => ({
      noteId: note.id,
      expectedVersion: note.version,
    }));

    const repeatedDelete = await callTool("manage_notes", { notes, deleted: true }, 5, environment);
    const repeatedDeleteData = toolData(repeatedDelete.body!);
    expect(repeatedDeleteData).toMatchObject({ updatedCount: 0, noopCount: 2, failedCount: 0 });
    expect(repeatedDeleteData.results.map((result: Record<string, any>) => result.noop)).toEqual([
      true,
      true,
    ]);
    expect(
      repeatedDeleteData.results.map((result: Record<string, any>) => result.note.version),
    ).toEqual([trashedFirst.version, trashedSecond.version]);

    const restored = await callTool("manage_notes", { notes, deleted: false }, 6, environment);
    const restoredData = toolData(restored.body!);
    expect(restoredData).toMatchObject({ updatedCount: 2, failedCount: 0 });
    expect(
      restoredData.results.map((result: Record<string, any>) => result.note.deletedAt),
    ).toEqual([null, null]);
    expect(restoredData.results.map((result: Record<string, any>) => result.note.version)).toEqual([
      trashedFirst.version + 1,
      trashedSecond.version + 1,
    ]);
  });

  test("marks repeated batch favorite and move requests as no-op", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const note = toolData(
      (await callTool("save_note", { title: "批量幂等收藏与移动" }, 1, environment)).body!,
    ).note;
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "批量幂等目标" }, 2, environment)).body!,
    ).notebook;

    const favorited = toolData(
      (
        await callTool(
          "manage_notes",
          {
            notes: [{ noteId: note.id, expectedVersion: note.version }],
            isFavorite: true,
          },
          3,
          environment,
        )
      ).body!,
    );
    const favoriteNote = favorited.results[0].note;
    const favoriteAgain = toolData(
      (
        await callTool(
          "manage_notes",
          {
            notes: [{ noteId: note.id, expectedVersion: favoriteNote.version }],
            isFavorite: true,
          },
          4,
          environment,
        )
      ).body!,
    );
    expect(favoriteAgain.results[0]).toMatchObject({
      noop: true,
      note: { version: favoriteNote.version, isFavorite: true },
    });
    expect(favoriteAgain).toMatchObject({ updatedCount: 0, noopCount: 1, failedCount: 0 });

    const noopWithFailure = toolData(
      (
        await callTool(
          "manage_notes",
          {
            notes: [
              { noteId: note.id, expectedVersion: favoriteNote.version },
              { noteId: "00000000-0000-4000-8000-000000000001", expectedVersion: 1 },
            ],
            isFavorite: true,
          },
          41,
          environment,
        )
      ).body!,
    );
    expect(noopWithFailure).toMatchObject({
      updatedCount: 0,
      noopCount: 1,
      failedCount: 1,
      partial: true,
    });

    const moved = toolData(
      (
        await callTool(
          "manage_notes",
          {
            notes: [{ noteId: note.id, expectedVersion: favoriteNote.version }],
            notebookId: notebook.id,
          },
          5,
          environment,
        )
      ).body!,
    );
    const movedNote = moved.results[0].note;
    const movedAgain = toolData(
      (
        await callTool(
          "manage_notes",
          {
            notes: [{ noteId: note.id, expectedVersion: movedNote.version }],
            notebookId: notebook.id,
          },
          6,
          environment,
        )
      ).body!,
    );
    expect(movedAgain.results[0]).toMatchObject({
      noop: true,
      note: { version: movedNote.version, notebookId: notebook.id },
    });
    expect(movedAgain).toMatchObject({ updatedCount: 0, noopCount: 1, failedCount: 0 });
  });

  test("unifies note management operations and makes favorite setting idempotent", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "专用工具目标" }, 1, environment)).body!,
    ).notebook;
    const created = await callTool(
      "save_note",
      {
        title: "专用操作样本",
        contentMarkdown: "正文 #旧标签\n代码示例 `#代码标签`",
      },
      2,
      environment,
    );
    let note = toolData(created.body!).note;

    const emptyUpdate = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id, expectedVersion: note.version }] },
      2,
      environment,
    );
    expect(toolData(emptyUpdate.body!).error.code).toBe("EMPTY_UPDATE");

    const tagged = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        replaceTags: ["新标签"],
      },
      3,
      environment,
    );
    note = toolData(tagged.body!).results[0].note;
    expect(note.tags).toEqual(["新标签"]);
    expect(note.contentMarkdown).toBeUndefined();
    let fullNote = toolData(
      (await callTool("get_note", { noteId: note.id }, 4, environment)).body!,
    ).note;
    expect(fullNote.contentMarkdown).toBe("正文\n代码示例 `#代码标签`\n#新标签");
    expect(fullNote.updatedAtISO).toBe(new Date(fullNote.updatedAt * 1000).toISOString());

    const favorited = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        isFavorite: true,
      },
      5,
      environment,
    );
    note = toolData(favorited.body!).results[0].note;
    expect(note.isFavorite).toBe(true);
    const favoritedVersion = note.version;

    const autoVersionFavorite = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id }], isFavorite: false },
      55,
      environment,
    );
    note = toolData(autoVersionFavorite.body!).results[0].note;
    expect(note.isFavorite).toBe(false);
    expect(note.version).toBe(favoritedVersion + 1);
    const refavorited = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id }], isFavorite: true },
      56,
      environment,
    );
    note = toolData(refavorited.body!).results[0].note;
    expect(note.version).toBe(favoritedVersion + 2);
    const favoriteAgain = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        isFavorite: true,
      },
      6,
      environment,
    );
    const favoriteAgainResult = toolData(favoriteAgain.body!).results[0];
    note = favoriteAgainResult.note;
    expect(note.isFavorite).toBe(true);
    expect(note.version).toBe(favoritedVersion + 2);
    expect(favoriteAgainResult.noop).toBe(true);
    const staleFavorite = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: fullNote.version }],
        isFavorite: false,
      },
      7,
      environment,
    );
    expect(toolData(staleFavorite.body!).results[0].error.code).toBe("VERSION_CONFLICT");

    const moved = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        notebookId: notebook.id,
      },
      8,
      environment,
    );
    note = toolData(moved.body!).results[0].note;
    expect(note.notebookId).toBe(notebook.id);
    expect(note.isFavorite).toBe(true);
    const movedAgain = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        notebookId: notebook.id,
      },
      81,
      environment,
    );
    expect(toolData(movedAgain.body!).results[0]).toMatchObject({
      noop: true,
      note: { version: note.version, notebookId: notebook.id },
    });

    const cleared = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        replaceTags: [],
      },
      9,
      environment,
    );
    note = toolData(cleared.body!).results[0].note;
    expect(note.tags).toEqual([]);
    fullNote = toolData(
      (await callTool("get_note", { noteId: note.id }, 10, environment)).body!,
    ).note;
    expect(fullNote.contentMarkdown).toBe("正文\n代码示例 `#代码标签`");

    const trashedResult = await callTool(
      "manage_notes",
      { notes: [{ noteId: note.id, expectedVersion: fullNote.version }], deleted: true },
      11,
      environment,
    );
    const trashedNote = toolData(trashedResult.body!).results[0].note;
    const batchRejected = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: trashedNote.version }],
        isFavorite: false,
        tags: ["不应写入"],
      },
      14,
      environment,
    );
    expect(toolData(batchRejected.body!).results[0].error.code).toBe("NOTE_IN_TRASH");
    const updateRejected = await callTool(
      "update_note",
      {
        noteId: note.id,
        expectedVersion: trashedNote.version,
        title: "不应改标题",
        contentMarkdown: "不应改正文",
      },
      15,
      environment,
    );
    expect(toolData(updateRejected.body!).error.code).toBe("NOTE_IN_TRASH");
    const appendRejected = await callTool(
      "append_to_note",
      { noteId: note.id, expectedVersion: trashedNote.version, contentMarkdown: "不应追加" },
      16,
      environment,
    );
    expect(toolData(appendRejected.body!).error.code).toBe("NOTE_IN_TRASH");
    const replaceRejected = await callTool(
      "replace_in_note",
      {
        noteId: note.id,
        expectedVersion: trashedNote.version,
        oldText: "不存在的正文片段",
        newText: "不应替换",
      },
      17,
      environment,
    );
    expect(toolData(replaceRejected.body!).error.code).toBe("NOTE_IN_TRASH");
    const batchMoveRejected = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: trashedNote.version }],
        notebookId: "another-notebook",
      },
      20,
      environment,
    );
    expect(toolData(batchMoveRejected.body!).results[0].error.code).toBe("NOTE_IN_TRASH");
    const unchanged = toolData(
      (await callTool("get_note", { noteId: note.id }, 21, environment)).body!,
    ).note;
    expect(unchanged).toMatchObject({
      isDeleted: true,
      version: trashedNote.version,
      isFavorite: true,
      tags: [],
    });
    const restored = toolData(
      (
        await callTool(
          "manage_notes",
          { notes: [{ noteId: note.id, expectedVersion: trashedNote.version }], deleted: false },
          22,
          environment,
        )
      ).body!,
    ).results[0].note;
    expect(restored.isDeleted).toBe(false);
  });

  test("batch reads full notes with a bounded result count and reports missing IDs", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const first = toolData(
      (
        await callTool(
          "save_note",
          { title: "批量读取甲", contentMarkdown: "甲正文\n完整内容" },
          1,
          environment,
        )
      ).body!,
    ).note;
    const second = toolData(
      (
        await callTool(
          "save_note",
          { title: "批量读取乙", contentMarkdown: "乙正文完整内容" },
          2,
          environment,
        )
      ).body!,
    ).note;
    const third = toolData(
      (
        await callTool(
          "save_note",
          { title: "批量读取丙", contentMarkdown: "丙正文完整内容" },
          3,
          environment,
        )
      ).body!,
    ).note;
    const small = toolData(
      (await callTool("save_note", { title: "短正文笔记", contentMarkdown: "小" }, 4, environment))
        .body!,
    ).note;

    const limited = await callTool(
      "get_notes_batch",
      { noteIds: [first.id, second.id, third.id], limit: 2 },
      4,
      environment,
    );
    const limitedData = toolData(limited.body!);
    expect(limitedData.notes).toHaveLength(2);
    expect(limitedData.notes[0].contentMarkdown).toBe("甲正文\n完整内容");
    expect(limitedData.notes[1].contentMarkdown).toBe("乙正文完整内容");
    expect(limitedData.notes[0].preview).toBeUndefined();
    expect(limitedData.totalContentCharacters).toBe(
      Array.from("甲正文\n完整内容乙正文完整内容").length,
    );
    expect(limitedData).toMatchObject({
      checkedCount: 2,
      uncheckedCount: 1,
      skippedForCharacterLimit: false,
    });
    expect(limitedData).not.toHaveProperty("stoppedForCharacterLimit");
    expect(limitedData.notes[0].updatedAtISO).toBe(
      new Date(limitedData.notes[0].updatedAt * 1000).toISOString(),
    );
    expect(limitedData.remainingIds).toEqual([third.id]);

    const notYetChecked = await callTool(
      "get_notes_batch",
      { noteIds: [first.id, "missing-but-not-checked"], limit: 1 },
      7,
      environment,
    );
    expect(toolData(notYetChecked.body!).remainingIds).toEqual(["missing-but-not-checked"]);
    expect(toolData(notYetChecked.body!).notFoundIds).toEqual([]);
    expect(toolData(notYetChecked.body!)).toMatchObject({ checkedCount: 1, uncheckedCount: 1 });

    const filledPastMissing = await callTool(
      "get_notes_batch",
      {
        noteIds: ["missing-before-result", first.id, second.id],
        limit: 1,
      },
      71,
      environment,
    );
    expect(toolData(filledPastMissing.body!)).toMatchObject({
      returnedCount: 1,
      checkedCount: 2,
      uncheckedCount: 1,
      notFoundIds: ["missing-before-result"],
      remainingIds: [second.id],
    });
    expect(toolData(filledPastMissing.body!).notes[0].id).toBe(first.id);

    const characterLimited = await callTool(
      "get_notes_batch",
      {
        noteIds: [first.id, second.id, small.id],
        limit: 3,
        maxTotalCharacters: Array.from("甲正文\n完整内容小").length,
      },
      8,
      environment,
    );
    const characterLimitedData = toolData(characterLimited.body!);
    expect(characterLimitedData.notes.map((note: { id: string }) => note.id)).toEqual([
      first.id,
      small.id,
    ]);
    expect(characterLimitedData.totalContentCharacters).toBe(
      Array.from("甲正文\n完整内容小").length,
    );
    expect(characterLimitedData.remainingIds).toEqual([second.id]);
    expect(characterLimitedData.oversizedIds).toEqual([second.id]);
    expect(characterLimitedData).toMatchObject({
      checkedCount: 3,
      uncheckedCount: 0,
      skippedForCharacterLimit: true,
    });
    expect(characterLimitedData).not.toHaveProperty("stoppedForCharacterLimit");

    const firstExceedsBudget = await callTool(
      "get_notes_batch",
      {
        noteIds: [first.id, small.id],
        maxTotalCharacters: 1,
      },
      9,
      environment,
    );
    const firstExceedsBudgetData = toolData(firstExceedsBudget.body!);
    expect(firstExceedsBudgetData.notes.map((note: { id: string }) => note.id)).toEqual([small.id]);
    expect(firstExceedsBudgetData.oversizedIds).toEqual([first.id]);
    expect(firstExceedsBudgetData.remainingIds).toEqual([first.id]);
    expect(firstExceedsBudgetData).toMatchObject({
      returnedCount: 1,
      checkedCount: 2,
      uncheckedCount: 0,
      totalContentCharacters: 1,
    });

    const remainder = await callTool(
      "get_notes_batch",
      { noteIds: [third.id, "missing-note-id"], limit: 2 },
      10,
      environment,
    );
    expect(toolData(remainder.body!).notes[0].contentMarkdown).toBe("丙正文完整内容");
    expect(toolData(remainder.body!).notFoundIds).toEqual(["missing-note-id"]);
    expect(toolData(remainder.body!)).toMatchObject({ checkedCount: 2, uncheckedCount: 0 });
  });

  test("appends before trailing tags to preserve the tag footer", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = await callTool(
      "save_note",
      {
        title: "标签行末尾追加",
        contentMarkdown: "第一行\n第二行",
        tags: ["乙标签"],
        includeContent: true,
      },
      1,
      environment,
    );
    const note = toolData(created.body!).note;
    expect(note.contentMarkdown).toBe("第一行\n第二行\n#乙标签");

    const appended = await callTool(
      "append_to_note",
      {
        noteId: note.id,
        expectedVersion: note.version,
        contentMarkdown: "第三行（追加）",
        includeContent: true,
      },
      2,
      environment,
    );
    const updated = toolData(appended.body!).note;
    expect(updated.contentMarkdown).toBe("第一行\n第二行\n第三行（追加）\n#乙标签");
    expect(updated.tags).toEqual(["乙标签"]);
  });

  test("removes tags without replacing the body and preserves remaining tags", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = await callTool(
      "save_note",
      {
        title: "标签清理与代码示例",
        contentMarkdown: "正文 #保留 #移除\n示例 `#代码标签` 和 #移除\n#单独一行标签\n后续内容",
      },
      1,
      environment,
    );
    const note = toolData(created.body!).note;
    expect(note.tags).toEqual(["保留", "移除", "单独一行标签"]);

    const removed = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: note.id, expectedVersion: note.version }],
        replaceTags: ["保留"],
      },
      2,
      environment,
    );
    expect(toolData(removed.body!).results[0].note.tags).toEqual(["保留"]);
    const read = toolData(
      (await callTool("get_note", { noteId: note.id }, 3, environment)).body!,
    ).note;
    expect(read.contentMarkdown).toBe("正文\n示例 `#代码标签` 和\n后续内容\n#保留");
    expect(read.tags).toEqual(["保留"]);
  });

  test("reads a unique title match and reports ambiguous title matches", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const exact = await callTool(
      "save_note",
      { title: "季度复盘", contentMarkdown: "exact" },
      1,
      environment,
    );
    await callTool(
      "save_note",
      { title: "季度计划草稿", contentMarkdown: "first" },
      2,
      environment,
    );
    await callTool(
      "save_note",
      { title: "季度计划定稿", contentMarkdown: "second" },
      3,
      environment,
    );

    const byTitle = await callTool("get_note", { title: "季度复盘" }, 4, environment);
    expect(toolData(byTitle.body!).note.id).toBe(toolData(exact.body!).note.id);
    const ambiguous = await callTool("get_note", { title: "季度计划" }, 5, environment);
    expect(resultOf(ambiguous.body!).isError).toBeUndefined();
    expect(toolData(ambiguous.body!).error.code).toBe("NOT_FOUND");
    expect(toolData(ambiguous.body!).error.target).toBe("note");
    const fuzzy = toolData(
      (await callTool("search_notes", { query: "季度计划" }, 51, environment)).body!,
    );
    expect(fuzzy.notes).toHaveLength(2);

    await callTool(
      "save_note",
      { title: "重复标题消歧", contentMarkdown: "候选正文甲，有独特信息" },
      6,
      environment,
    );
    await callTool(
      "save_note",
      {
        title: "重复标题消歧",
        contentMarkdown: "候选正文乙，另一段信息",
        allowDuplicateTitle: true,
      },
      7,
      environment,
    );
    const duplicateTitle = toolData(
      (await callTool("get_note", { title: "重复标题消歧" }, 8, environment)).body!,
    ).error;
    expect(duplicateTitle.truncated).toBe(false);
    expect(duplicateTitle.matches).toHaveLength(2);
    expect(duplicateTitle.matches.map((match: { preview: string }) => match.preview)).toContain(
      "候选正文甲，有独特信息",
    );
    expect(duplicateTitle.matches.map((match: { preview: string }) => match.preview)).toContain(
      "候选正文乙，另一段信息",
    );
    expect(typeof duplicateTitle.matches[0].updatedAtISO).toBe("string");
    expect(typeof duplicateTitle.matches[0].createdAtISO).toBe("string");
    for (let index = 0; index < 4; index += 1) {
      await callTool(
        "save_note",
        {
          title: "重复标题消歧",
          contentMarkdown: `后续候选正文${index}`,
          allowDuplicateTitle: true,
        },
        9 + index,
        environment,
      );
    }
    const truncatedTitle = toolData(
      (await callTool("get_note", { title: "重复标题消歧" }, 13, environment)).body!,
    ).error;
    expect(truncatedTitle).toMatchObject({ matchCount: 6, truncated: true });
    expect(truncatedTitle.matches).toHaveLength(5);
  });

  test("matches trimmed titles case-insensitively without a bounded fuzzy-search fallback", async () => {
    const exact = toolData(
      (
        await callTool("save_note", {
          title: "Case Sensitive Report",
          contentMarkdown: "精确结果",
        })
      ).body!,
    ).note;
    const fetched = toolData(
      (await callTool("get_note", { title: "  case sensitive report  " })).body!,
    ).note;
    expect(fetched.id).toBe(exact.id);
    await callTool("save_note", {
      title: "Case Sensitive Report Extra",
      contentMarkdown: "不应命中",
    });
    expect(
      toolData((await callTool("get_note", { title: "case sensitive report" })).body!).note.id,
    ).toBe(exact.id);
    await callTool("list_notebooks", {});
    const user = database
      .query("SELECT id FROM users WHERE username = ?")
      .get(credentials.XIANGYING_USERNAME) as { id: string };
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    for (let index = 0; index < 110; index += 1)
      createNote(database, user.id, inbox.id, `Case Sensitive Report extra ${index}`, "正文");
    expect(
      toolData((await callTool("get_note", { title: "case sensitive report" })).body!).note.id,
    ).toBe(exact.id);
  });

  test("cannot distinguish titles differing only by ASCII case using title or query whitespace", async () => {
    const first = toolData((await callTool("save_note", { title: "README" })).body!).note;
    const second = toolData(
      (await callTool("save_note", { title: "readme", allowDuplicateTitle: true })).body!,
    ).note;
    for (const title of ["README", "readme", "  ReadMe  "]) {
      const result = toolData((await callTool("get_note", { title })).body!);
      expect(result.error).toMatchObject({ code: "AMBIGUOUS_MATCH", matchCount: 2 });
      expect(result.error.matches.map((match: { id: string }) => match.id).sort()).toEqual(
        [first.id, second.id].sort(),
      );
    }
  });

  test("batch-updates notebooks and tags, and bounds search results", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const notebook = toolData(
      (await callTool("ensure_notebook", { name: "批量资料" }, 1, environment)).body!,
    ).notebook;
    const first = toolData(
      (
        await callTool(
          "save_note",
          { title: "批量样本甲", contentMarkdown: "searchable marker long preview text" },
          2,
          environment,
        )
      ).body!,
    ).note;
    const second = toolData(
      (
        await callTool(
          "save_note",
          { title: "批量样本乙", contentMarkdown: "searchable marker long preview text" },
          3,
          environment,
        )
      ).body!,
    ).note;

    const batch = await callTool(
      "manage_notes",
      {
        notes: [
          { noteId: first.id, expectedVersion: first.version },
          { noteId: second.id, expectedVersion: second.version },
        ],
        notebookId: notebook.id,
        tags: ["batch-tag"],
      },
      4,
      environment,
    );
    const batchData = toolData(batch.body!);
    expect(batchData.updatedCount).toBe(2);
    expect(batchData.failedCount).toBe(0);

    const search = await callTool(
      "search_notes",
      { query: "searchable marker", tags: ["batch-tag"], limit: 1, previewLength: 6 },
      5,
      environment,
    );
    const searchData = toolData(search.body!);
    expect(searchData.notes).toHaveLength(1);
    expect(Array.from(searchData.notes[0].preview).length).toBeLessThanOrEqual(6);
    expect(typeof searchData.nextCursor).toBe("string");
    expect(searchData.total).toBe(2);

    const removal = await callTool(
      "manage_notes",
      {
        notes: batchData.results.map((entry: { noteId: string; note: { version: number } }) => ({
          noteId: entry.noteId,
          expectedVersion: entry.note.version,
        })),
        removeTags: ["batch-tag"],
      },
      6,
      environment,
    );
    expect(toolData(removal.body!).updatedCount).toBe(2);
    const removedSearch = await callTool("search_notes", { tags: ["batch-tag"] }, 7, environment);
    expect(toolData(removedSearch.body!).notes).toHaveLength(0);

    const currentNotes = toolData(removal.body!).results.map(
      (entry: { noteId: string; note: { version: number } }) => ({
        noteId: entry.noteId,
        expectedVersion: entry.note.version,
      }),
    );
    const replacedTags = await callTool(
      "manage_notes",
      { notes: currentNotes, replaceTags: ["统一标签", "迁移标签"] },
      8,
      environment,
    );
    expect(toolData(replacedTags.body!).updatedCount).toBe(2);
    const replacementResults = toolData(replacedTags.body!).results;
    expect(
      replacementResults.every(
        (entry: { note: { tags: string[] } }) =>
          JSON.stringify(entry.note.tags) === JSON.stringify(["统一标签", "迁移标签"]),
      ),
    ).toBe(true);
    const incompatible = await callTool(
      "manage_notes",
      {
        notes: replacementResults.map((entry: { noteId: string; note: { version: number } }) => ({
          noteId: entry.noteId,
          expectedVersion: entry.note.version,
        })),
        replaceTags: ["替换"],
        tags: ["追加"],
      },
      9,
      environment,
    );
    expect(toolData(incompatible.body!).error.code).toBe("INCOMPATIBLE_TAG_OPERATIONS");
    const cleared = await callTool(
      "manage_notes",
      {
        notes: replacementResults.map((entry: { noteId: string; note: { version: number } }) => ({
          noteId: entry.noteId,
          expectedVersion: entry.note.version,
        })),
        replaceTags: [],
      },
      10,
      environment,
    );
    expect(toolData(cleared.body!).updatedCount).toBe(2);
    expect(
      toolData(cleared.body!).results.every(
        (entry: { note: { tags: string[] } }) => entry.note.tags.length === 0,
      ),
    ).toBe(true);
  });

  test("update_note reads the current version when the caller omits it", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "自动版本更新", contentMarkdown: "正文保持完整" },
          1,
          environment,
        )
      ).body!,
    ).note;
    const updated = await callTool(
      "update_note",
      { noteId: created.id, title: "自动版本更新完成" },
      2,
      environment,
    );
    expect(toolData(updated.body!).note).toMatchObject({
      id: created.id,
      title: "自动版本更新完成",
      version: created.version + 1,
    });
    expect(
      toolData((await callTool("get_note", { noteId: created.id }, 3, environment)).body!).note
        .contentMarkdown,
    ).toBe("正文保持完整");
  });

  test("get_note reads trashed notes by ID without includeDeleted", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "按 ID 读取回收站", contentMarkdown: "回收站正文" },
          1,
          environment,
        )
      ).body!,
    ).note;
    const trashed = toolData(
      (
        await callTool(
          "manage_notes",
          { notes: [{ noteId: created.id, expectedVersion: created.version }], deleted: true },
          2,
          environment,
        )
      ).body!,
    ).results[0].note;
    const byId = toolData(
      (await callTool("get_note", { noteId: created.id, includeContent: false }, 3, environment))
        .body!,
    ).note;
    expect(byId).toMatchObject({
      id: created.id,
      version: trashed.version,
      isDeleted: true,
      deletedAt: expect.any(Number),
    });
  });

  test("keeps per-item batch version conflicts bounded while preserving recovery metadata", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "批量冲突回执", contentMarkdown: "旧正文" },
          1,
          environment,
        )
      ).body!,
    ).note;
    await callTool(
      "update_note",
      { noteId: created.id, expectedVersion: created.version, contentMarkdown: "新正文" },
      2,
      environment,
    );

    const conflict = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: created.id, expectedVersion: created.version }],
        isFavorite: true,
      },
      3,
      environment,
    );
    const data = toolData(conflict.body!);
    expect(data.failedCount).toBe(1);
    expect(data.results[0].error.code).toBe("VERSION_CONFLICT");
    expect(data.results[0].error.current).not.toHaveProperty("contentMarkdown");
    expect(data.results[0].error.current).toMatchObject({
      version: 2,
      textCharacterCount: 3,
      wordCount: 3,
      preview: "新正文",
    });
  });

  test("treats escaped hashtag text as literal content while keeping real tags searchable", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = await callTool(
      "save_note",
      {
        title: "井号字面量和标签",
        contentMarkdown: "C\\#Sharp 与话题 \\#技术；实际标签 #可检索",
      },
      1,
      environment,
    );
    const note = toolData(created.body!).note;
    expect(note.tags).toEqual(["可检索"]);

    expect(
      toolData((await callTool("search_notes", { tags: ["CSharp"] }, 2, environment)).body!).notes,
    ).toHaveLength(0);
    expect(
      toolData((await callTool("search_notes", { tags: ["技术"] }, 3, environment)).body!).notes,
    ).toHaveLength(0);
    expect(
      toolData(
        (await callTool("search_notes", { tags: ["可检索"] }, 4, environment)).body!,
      ).notes.map((entry: { id: string }) => entry.id),
    ).toEqual([note.id]);
  });

  test("replaces one exact text span without returning or resending the full body", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const originalBody = "报告中的占位符：待修正；其余正文保持原样";
    const created = await callTool(
      "save_note",
      { title: "局部替换", contentMarkdown: originalBody },
      1,
      environment,
    );
    const note = toolData(created.body!).note;
    expect(note.contentMarkdown).toBeUndefined();
    expect(note).toMatchObject({ textCharacterCount: 20, wordCount: 18 });

    const replaced = await callTool(
      "replace_in_note",
      {
        noteId: note.id,
        oldText: "待修正",
        newText: "已修正",
      },
      2,
      environment,
    );
    const replacedNote = toolData(replaced.body!).note;
    expect(replacedNote.version).toBe(2);
    expect(replacedNote.contentMarkdown).toBeUndefined();
    expect(replacedNote).toMatchObject({ textCharacterCount: 20, wordCount: 18 });
    expect(
      toolData((await callTool("get_note", { noteId: note.id }, 3, environment)).body!).note
        .contentMarkdown,
    ).toBe("报告中的占位符：已修正；其余正文保持原样");

    const stale = await callTool(
      "replace_in_note",
      {
        noteId: note.id,
        expectedVersion: note.version,
        oldText: "已修正",
        newText: "再次修正",
      },
      4,
      environment,
    );
    expect(toolData(stale.body!).error.code).toBe("VERSION_CONFLICT");
    expect(toolData(stale.body!).error.current.contentMarkdown).toBeUndefined();
    expect(toolData(stale.body!).error.current.preview).toContain("已修正");

    const appliedToLatest = await callTool(
      "replace_in_note",
      {
        noteId: note.id,
        expectedVersion: note.version,
        applyToLatest: true,
        oldText: "已修正",
        newText: "最终修正",
      },
      5,
      environment,
    );
    expect(toolData(appliedToLatest.body!).note.version).toBe(3);
    expect(
      toolData((await callTool("get_note", { noteId: note.id }, 6, environment)).body!).note
        .contentMarkdown,
    ).toBe("报告中的占位符：最终修正；其余正文保持原样");
  });

  test("replace_in_note can replace every non-overlapping match in one call", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const originalBody = "复X、复X、复X";
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "全局术语替换", contentMarkdown: originalBody },
          1,
          environment,
        )
      ).body!,
    ).note;
    const replaced = await callTool(
      "replace_in_note",
      { noteId: created.id, oldText: "复X", newText: "统一术语", replaceAll: true },
      2,
      environment,
    );
    expect(toolData(replaced.body!)).toMatchObject({
      replacedCount: 3,
      note: { version: created.version + 1 },
    });
    expect(
      toolData((await callTool("get_note", { noteId: created.id }, 3, environment)).body!).note
        .contentMarkdown,
    ).toBe("统一术语、统一术语、统一术语");

    const invalid = await callTool(
      "replace_in_note",
      {
        noteId: created.id,
        oldText: "统一术语",
        newText: "不应写入",
        replaceAll: true,
        occurrence: 1,
      },
      4,
      environment,
    );
    expect(toolData(invalid.body!).error.code).toBe("INVALID_REPLACEMENT_SELECTOR");
    expect(
      toolData((await callTool("get_note", { noteId: created.id }, 5, environment)).body!).note
        .contentMarkdown,
    ).toBe("统一术语、统一术语、统一术语");

    const short = toolData(
      (
        await callTool(
          "save_note",
          { title: "替换扩容上限", contentMarkdown: "xx" },
          6,
          environment,
        )
      ).body!,
    ).note;
    const tooLarge = await callTool(
      "replace_in_note",
      { noteId: short.id, oldText: "x", newText: "y".repeat(600_000), replaceAll: true },
      7,
      environment,
    );
    expect(toolData(tooLarge.body!).error.code).toBe("NOTE_TOO_LARGE");
    expect(
      toolData((await callTool("get_note", { noteId: short.id }, 8, environment)).body!).note
        .contentMarkdown,
    ).toBe("xx");
  });

  test("replace_in_note preserves literal dollar replacement sequences", async () => {
    const newText = "$& $$ $` $' $1 $<name>";
    const created = toolData(
      (
        await callTool("save_note", {
          title: "字面替换",
          contentMarkdown: "before old middle old after",
        })
      ).body!,
    ).note;
    const replaced = toolData(
      (
        await callTool("replace_in_note", {
          noteId: created.id,
          oldText: "old",
          newText,
          replaceAll: true,
          includeContent: true,
        })
      ).body!,
    );
    expect(replaced.replacedCount).toBe(2);
    expect(replaced.note.version).toBe(created.version + 1);
    const expected = `before ${newText} middle ${newText} after`;
    expect(replaced.note.contentMarkdown).toBe(expected);
    expect(
      toolData((await callTool("get_note", { noteId: created.id })).body!).note.contentMarkdown,
    ).toBe(expected);
  });

  test("reports bounded match contexts and replaces a requested occurrence", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const body = "前文 目标 后文\n再前 目标 再后";
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "重复片段消歧", contentMarkdown: body },
          1,
          environment,
        )
      ).body!,
    ).note;

    const ambiguous = await callTool(
      "replace_in_note",
      {
        noteId: created.id,
        oldText: "目标",
        newText: "替换",
      },
      2,
      environment,
    );
    const ambiguousError = toolData(ambiguous.body!).error;
    expect(ambiguousError.code).toBe("AMBIGUOUS_MATCH");
    expect(ambiguousError.target).toBe("text");
    expect(ambiguousError.matchCount).toBe(2);
    expect(ambiguousError.matches).toHaveLength(2);
    expect(ambiguousError.matches[0].before).toContain("前文");
    expect(ambiguousError.matches[1].after).toContain("再后");
    expect(ambiguousError.truncated).toBe(false);

    const replaced = await callTool(
      "replace_in_note",
      {
        noteId: created.id,
        occurrence: 2,
        oldText: "目标",
        newText: "替换",
        includeContent: true,
      },
      3,
      environment,
    );
    expect(toolData(replaced.body!).note.contentMarkdown).toBe("前文 目标 后文\n再前 替换 再后");
    expect(toolData(replaced.body!).note).toMatchObject({
      textCharacterCount: 12,
      wordCount: 12,
    });

    const missingOccurrence = await callTool(
      "replace_in_note",
      {
        noteId: created.id,
        occurrence: 3,
        oldText: "目标",
        newText: "不应写入",
      },
      4,
      environment,
    );
    expect(toolData(missingOccurrence.body!).error.code).toBe("NOT_FOUND");
    expect(toolData(missingOccurrence.body!).error.target).toBe("occurrence");
    expect(toolData(missingOccurrence.body!).error.suggestedAction).toContain("get_note");
    expect(toolData(missingOccurrence.body!).error.matchCount).toBe(1);

    const missingText = await callTool(
      "replace_in_note",
      {
        noteId: created.id,
        oldText: "正文中不存在的片段",
        newText: "不应写入",
      },
      5,
      environment,
    );
    expect(toolData(missingText.body!).error.code).toBe("NOT_FOUND");
    expect(toolData(missingText.body!).error.target).toBe("text");
    expect(toolData(missingText.body!).error.suggestedAction).toContain("get_note");
  });

  test("supports official chunked writing with a length receipt and returned versions", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = await callTool("save_note", { title: "分段长文骨架" }, 1, environment);
    let note = toolData(created.body!).note;
    expect(note).toMatchObject({ textCharacterCount: 0, wordCount: 0 });

    const chunks = ["第一段长文内容", "第二段长文内容\n末尾"];
    for (const [index, contentMarkdown] of chunks.entries()) {
      const appended = await callTool(
        "append_to_note",
        {
          noteId: note.id,
          expectedVersion: note.version,
          contentMarkdown,
        },
        index + 2,
        environment,
      );
      note = toolData(appended.body!).note;
      const joined = chunks.slice(0, index + 1).join("");
      expect(note).toMatchObject({
        textCharacterCount: joined.replace(/\s+/gu, "").length,
        wordCount: joined.replace(/\s+/gu, "").length,
      });
    }
    expect(
      toolData((await callTool("get_note", { noteId: note.id }, 4, environment)).body!).note
        .contentMarkdown,
    ).toBe(chunks.join(""));
  });

  test("normalizes unescaped control characters and rejects truncated nested JSON", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const valid = modernMcpRequest(
      "tools/call",
      1,
      {
        name: "save_note",
        arguments: { title: "原始换行", contentMarkdown: "第一行\n第二行" },
      },
      "save_note",
    );
    const validText = await valid.clone().text();
    const rawNewline = validText.replace("第一行\\n第二行", "第一行\n第二行");
    expect(rawNewline).not.toBe(validText);
    const created = await callMcp(requestWithBody(valid, rawNewline), environment);
    const createdNote = toolData(created.body!).note;
    expect(
      toolData((await callTool("get_note", { noteId: createdNote.id }, 2, environment)).body!).note
        .contentMarkdown,
    ).toBe("第一行\n第二行");

    const encodedArguments = modernMcpRequest(
      "tools/call",
      3,
      {
        name: "save_note",
        arguments: JSON.stringify({ title: "序列化参数兼容", contentMarkdown: "内部换行\n保留" }),
      },
      "save_note",
    );
    const encodedResult = await callMcp(encodedArguments, environment);
    const encodedNote = toolData(encodedResult.body!).note;
    expect(
      toolData((await callTool("get_note", { noteId: encodedNote.id }, 4, environment)).body!).note
        .contentMarkdown,
    ).toBe("内部换行\n保留");

    const truncatedArguments = `{"title":"不完整 JSON","contentMarkdown":"第一行\n第二行"`;
    const malformed = modernMcpRequest(
      "tools/call",
      5,
      { name: "save_note", arguments: truncatedArguments },
      "save_note",
    );
    const malformedText = await malformed.clone().text();
    const rawControl = malformedText.replace("第一行\\n第二行", "第一行\n第二行");
    const rejected = await callMcp(requestWithBody(malformed, rawControl), environment);
    expect(rejected.response.status).toBe(400);
    expect(rejected.body?.error.message).toContain("字符串中存在未转义的控制字符");
    expect(rejected.body?.error.message).toContain("完整 JSON 对象");

    const oversized = await callMcp(
      modernMcpRequest(
        "tools/call",
        6,
        {
          name: "save_note",
          arguments: { title: "超长正文", contentMarkdown: "a".repeat(1_000_001) },
        },
        "save_note",
      ),
      environment,
    );
    expect(oversized.response.status).toBe(400);
    expect(oversized.body?.error.message).toContain(
      "超过单次字段 1,000,000 个 UTF-16 code units 上限",
    );
    expect(oversized.body?.error.message).toContain("分段追加仍受单篇笔记正文总长度上限约束");

    const oversizedEncodedBody = await callMcp(
      modernMcpRequest(
        "tools/call",
        7,
        {
          name: "save_note",
          arguments: { title: "JSON 转义后请求体超限", contentMarkdown: "\u0000".repeat(750_000) },
        },
        "save_note",
      ),
      environment,
    );
    expect(oversizedEncodedBody.response.status).toBe(400);
    expect(oversizedEncodedBody.body?.error.message).toContain("请求体超过 4.5 MB 传输上限");
  });

  test("accepts streamed MCP JSON with UTF-8 characters split across chunks", async () => {
    const contentMarkdown = "正常流式正文\n保留中文与 emoji 🌲";
    const template = modernMcpRequest(
      "tools/call",
      1,
      {
        name: "save_note",
        arguments: { title: "流式请求", contentMarkdown },
      },
      "save_note",
    );
    const bytes = new TextEncoder().encode(await template.clone().text());
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 7)
          controller.enqueue(bytes.subarray(offset, offset + 7));
        controller.close();
      },
    });
    const created = await callMcp(
      new Request(template.url, { method: "POST", headers: template.headers, body }),
    );
    expect(created.response.status).toBe(200);
    const note = toolData(created.body!).note;
    expect(
      toolData((await callTool("get_note", { noteId: note.id })).body!).note.contentMarkdown,
    ).toBe(contentMarkdown);
  });

  test("does not execute an MCP write if its upload is interrupted", async () => {
    const title = "Interrupted MCP upload";
    const template = modernMcpRequest(
      "tools/call",
      1,
      { name: "save_note", arguments: { title, contentMarkdown: "Uncommitted" } },
      "save_note",
    );
    const bytes = new TextEncoder().encode(await template.text());
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, bytes.length - 5));
      },
      pull(controller) {
        controller.error(new DOMException("The connection was closed.", "AbortError"));
      },
    });
    const result = await callMcp(
      new Request(template.url, { method: "POST", headers: template.headers, body }),
    );
    expect(result.response.status).toBe(408);
    expect(result.body?.error.code).toBe("MCP_UPLOAD_INTERRUPTED");
    expect(database.query("SELECT 1 FROM notes WHERE title = ?").get(title)).toBeNull();
  });

  test("rejects an open oversized MCP stream without waiting for source cancellation", async () => {
    let sourceCancelled = false;
    let finishCancellation!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      finishCancellation = resolve;
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(NOTE_BODY_MAX_BYTES + 1));
        // Keep the upload open; a size-limit response must not wait for its EOF.
      },
      cancel() {
        sourceCancelled = true;
        return cancellation;
      },
    });
    const template = modernMcpRequest(
      "tools/call",
      1,
      { name: "save_note", arguments: {} },
      "save_note",
    );
    const requestValue = new Request(template.url, {
      method: "POST",
      headers: template.headers,
      body,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const rejected = await Promise.race([
        callMcp(requestValue),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("oversized stream response stalled")), 1_000);
        }),
      ]);
      expect(rejected.response.status).toBe(400);
      expect(rejected.body?.error.message).toContain("请求体超过 4.5 MB 传输上限");
      expect(sourceCancelled).toBe(true);
    } finally {
      clearTimeout(timer);
      finishCancellation();
    }
  });

  test("lists notebooks, creates, searches, reads, and updates notes with version checks", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const notebooks = await callTool("list_notebooks", {}, 1, environment);
    expect(notebooks.response.status).toBe(200);
    const inbox = toolData(notebooks.body!).notebooks[0];
    expect(inbox.name).toBe("收件箱");

    const created = await callTool(
      "save_note",
      {
        title: "MCP 测试记录",
        contentMarkdown: "这里是 MCP 可搜索正文 #mcp-test",
        tags: ["mcp-explicit-tag"],
        includeContent: true,
      },
      2,
      environment,
    );
    const createdNote = toolData(created.body!).note;
    expect(createdNote.title).toBe("MCP 测试记录");
    expect(createdNote.notebookId).toBe(inbox.id);
    expect(createdNote.version).toBe(1);
    expect(createdNote.contentMarkdown).toContain("#mcp-explicit-tag");
    expect(createdNote.tags).toContain("mcp-explicit-tag");
    expect(createdNote.textCharacterCount).toBeGreaterThan(0);
    expect(createdNote.wordCount).toBeGreaterThan(0);

    const search = await callTool("search_notes", { query: "mcp-test" }, 3, environment);
    expect(toolData(search.body!).notes.map((note: { id: string }) => note.id)).toContain(
      createdNote.id,
    );
    const tagSearch = await callTool(
      "search_notes",
      { tags: ["mcp-explicit-tag"] },
      4,
      environment,
    );
    expect(toolData(tagSearch.body!).notes.map((note: { id: string }) => note.id)).toContain(
      createdNote.id,
    );

    const fetched = await callTool("get_note", { noteId: createdNote.id }, 5, environment);
    const fetchedNote = toolData(fetched.body!).note;
    expect(fetchedNote.contentMarkdown).toContain("可搜索正文");
    expect(fetchedNote.version).toBe(1);

    const updated = await callTool(
      "update_note",
      {
        noteId: createdNote.id,
        expectedVersion: fetchedNote.version,
        title: "MCP 更新记录",
        contentMarkdown: "更新后的正文",
      },
      6,
      environment,
    );
    const updatedNote = toolData(updated.body!).note;
    expect(updatedNote.title).toBe("MCP 更新记录");
    expect(updatedNote.version).toBe(2);
    expect(updatedNote.contentMarkdown).toBeUndefined();
    expect(updatedNote.tags).toEqual([]);

    const staleUpdate = await callTool(
      "update_note",
      {
        noteId: createdNote.id,
        expectedVersion: fetchedNote.version,
        contentMarkdown: "这次不应覆盖当前正文",
      },
      7,
      environment,
    );
    const staleResult = resultOf(staleUpdate.body!);
    expect(staleResult.isError).toBeUndefined();
    expect(toolData(staleUpdate.body!).error.code).toBe("VERSION_CONFLICT");
    expect(toolData(staleUpdate.body!).error.current.version).toBe(2);

    const reread = await callTool("get_note", { noteId: createdNote.id }, 8, environment);
    expect(toolData(reread.body!).note.contentMarkdown).toContain("更新后的正文");
  });

  test("keeps Markdown image references without exposing thumbnails or image bytes", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    await callTool("list_notebooks", {}, 1, environment);
    const user = database
      .query("SELECT id FROM users WHERE username = ?")
      .get(credentials.XIANGYING_USERNAME) as { id: string };
    const assetId = crypto.randomUUID();
    const assetUrl = `/api/assets/${assetId}`;
    database
      .query(
        "INSERT INTO image_assets (id, user_id, storage_path, original_name, mime_type, byte_size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        assetId,
        user.id,
        `${user.id}/${assetId}.png`,
        "图片.png",
        "image/png",
        42,
        1,
        1,
        Math.floor(Date.now() / 1000),
      );

    const markdown = `正文\n\n![图片](${assetUrl})`;
    const created = await callTool(
      "save_note",
      { title: "图片引用笔记", contentMarkdown: markdown, includeContent: true },
      2,
      environment,
    );
    const createdNote = toolData(created.body!).note;
    expect(createdNote.contentMarkdown).toBe(markdown);
    expect(createdNote.thumbnail).toBeUndefined();

    const searched = await callTool("search_notes", { query: "图片引用笔记" }, 3, environment);
    const summary = toolData(searched.body!).notes.find(
      (note: { id: string }) => note.id === createdNote.id,
    );
    expect(summary?.thumbnail).toBeUndefined();

    const fetched = await callTool("get_note", { noteId: createdNote.id }, 4, environment);
    expect(toolData(fetched.body!).note.contentMarkdown).toBe(markdown);
    expect(toolData(fetched.body!).note.thumbnail).toBeUndefined();

    const imageRequest = await request(
      assetUrl,
      { headers: { Authorization: `Bearer ${token}` } },
      environment,
    );
    expect(imageRequest.response.status).toBe(401);

    const updated = await callTool(
      "update_note",
      {
        noteId: createdNote.id,
        expectedVersion: createdNote.version,
        contentMarkdown: `${markdown}\n补充`,
        includeContent: true,
      },
      5,
      environment,
    );
    expect(toolData(updated.body!).note.contentMarkdown).toContain(assetUrl);
    expect(toolData(updated.body!).note.thumbnail).toBeUndefined();

    const conflict = await callTool(
      "update_note",
      { noteId: createdNote.id, expectedVersion: createdNote.version, title: "过期标题" },
      6,
      environment,
    );
    expect(toolData(conflict.body!).error.current.thumbnail).toBeUndefined();
  });

  test("keyword searches with no matches return an empty result", async () => {
    await callTool("save_note", { title: "会议记录", contentMarkdown: "正文关键词" });

    const hit = await callTool("search_notes", { query: "关键词" }, 2);
    expect(toolData(hit.body!)).toMatchObject({
      total: 1,
      notes: [{ match: { field: "content", snippet: "正文关键词" } }],
    });

    for (const [index, query] of ["未命中", "无"].entries()) {
      const miss = await callTool("search_notes", { query }, index + 3);
      expect(resultOf(miss.body!).isError).toBeUndefined();
      expect(toolData(miss.body!)).toMatchObject({ ok: true, notes: [], total: 0 });
    }
  });

  test("search returns a cursor and loads a non-overlapping next page", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    await callTool("list_notebooks", {}, 1, environment);
    const user = database
      .query("SELECT id FROM users WHERE username = ?")
      .get(credentials.XIANGYING_USERNAME) as { id: string };
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    for (let index = 0; index < 101; index += 1) {
      createNote(database, user.id, inbox.id, `MCP pagination ${index}`, "pagination marker");
    }

    const defaultPage = await callTool("search_notes", { query: "pagination" }, 1, environment);
    const defaultPageData = toolData(defaultPage.body!);
    expect(defaultPageData.notes).toHaveLength(20);
    expect(Array.from(defaultPageData.notes[0].preview).length).toBeLessThanOrEqual(120);
    expect(defaultPageData.notes[0].updatedAtISO).toBe(
      new Date(defaultPageData.notes[0].updatedAt * 1000).toISOString(),
    );

    const firstPage = await callTool(
      "search_notes",
      { query: "pagination", limit: 100 },
      2,
      environment,
    );
    const firstPageData = toolData(firstPage.body!);
    expect(firstPageData.notes).toHaveLength(100);
    expect(typeof firstPageData.nextCursor).toBe("string");
    expect(typeof firstPageData.total).toBe("number");

    const secondPage = await callTool(
      "search_notes",
      { query: "pagination", cursor: firstPageData.nextCursor, limit: 100 },
      3,
      environment,
    );
    const secondPageData = toolData(secondPage.body!);
    expect(secondPageData.notes.length).toBeGreaterThan(0);
    // 翻页请求不再重复统计总数，靠 nextCursor 表达“还有更多”。
    expect(secondPageData).not.toHaveProperty("total");
    const firstIds = new Set(firstPageData.notes.map((note: { id: string }) => note.id));
    expect(secondPageData.notes.every((note: { id: string }) => !firstIds.has(note.id))).toBe(true);
  });

  test("distinguishes invalid empty updates from recoverable missing notes", async () => {
    const emptyUpdate = await callTool("update_note", { noteId: "missing", expectedVersion: 1 });
    expect(resultOf(emptyUpdate.body!).isError).toBe(true);
    expect(toolData(emptyUpdate.body!).error.code).toBe("EMPTY_UPDATE");

    const missingNote = await callTool("get_note", { noteId: "missing" }, 2);
    expect(resultOf(missingNote.body!).isError).toBeUndefined();
    expect(toolData(missingNote.body!).error).toMatchObject({ code: "NOT_FOUND", target: "note" });
  });

  test("searches the trash by query through the unified search_notes tool", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const kept = toolData(
      (
        await callTool(
          "save_note",
          { title: "留存笔记", contentMarkdown: "正文关键词" },
          1,
          environment,
        )
      ).body!,
    ).note;
    const trashed = toolData(
      (
        await callTool(
          "save_note",
          { title: "待恢复的会议记录", contentMarkdown: "关键词在回收站" },
          2,
          environment,
        )
      ).body!,
    ).note;
    await callTool(
      "manage_notes",
      { notes: [{ noteId: trashed.id, expectedVersion: trashed.version }], deleted: true },
      3,
      environment,
    );

    const trashQuery = toolData(
      (await callTool("search_notes", { view: "trash", query: "会议记录" }, 4, environment)).body!,
    ).notes;
    expect(trashQuery.map((note: { id: string }) => note.id)).toEqual([trashed.id]);

    const trashSearch = toolData(
      (await callTool("search_notes", { query: "关键词", view: "trash" }, 5, environment)).body!,
    ).notes;
    expect(trashSearch.map((note: { id: string }) => note.id)).toEqual([trashed.id]);

    const allSearch = toolData(
      (await callTool("search_notes", { query: "关键词" }, 6, environment)).body!,
    ).notes;
    expect(allSearch.map((note: { id: string }) => note.id)).toEqual([kept.id]);

    const restoredByTitle = toolData(
      (
        await callTool(
          "get_note",
          { title: "待恢复的会议记录", includeDeleted: true },
          7,
          environment,
        )
      ).body!,
    ).note;
    expect(restoredByTitle.id).toBe(trashed.id);
    expect(restoredByTitle.isDeleted).toBe(true);

    const hiddenByDefault = await callTool(
      "get_note",
      { title: "待恢复的会议记录" },
      8,
      environment,
    );
    expect(resultOf(hiddenByDefault.body!).isError).toBeUndefined();
    expect(toolData(hiddenByDefault.body!).error.code).toBe("NOT_FOUND");
  });

  test("keeps existing tags when manage_notes uses tags, removeTags, or replaceTags", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "标签语义", contentMarkdown: "正文", tags: ["甲"] },
          1,
          environment,
        )
      ).body!,
    ).note;

    const added = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: created.id, expectedVersion: created.version }],
        tags: ["乙"],
      },
      2,
      environment,
    );
    expect(toolData(added.body!).updatedCount).toBe(1);
    const afterAdd = toolData(
      (await callTool("get_note", { noteId: created.id }, 3, environment)).body!,
    ).note;
    expect(afterAdd.tags).toEqual(["甲", "乙"]);

    const removed = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: afterAdd.id, expectedVersion: afterAdd.version }],
        removeTags: ["甲"],
      },
      4,
      environment,
    );
    const afterRemove = toolData(
      (await callTool("get_note", { noteId: created.id }, 5, environment)).body!,
    ).note;
    expect(afterRemove.tags).toEqual(["乙"]);
    expect(removed.response.status).toBe(200);

    const incompatible = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: created.id, expectedVersion: afterRemove.version }],
        tags: ["丙"],
        replaceTags: ["丙"],
      },
      6,
      environment,
    );
    expect(toolData(incompatible.body!).error.code).toBe("INCOMPATIBLE_TAG_OPERATIONS");
    const replaced = await callTool(
      "manage_notes",
      {
        notes: [{ noteId: created.id, expectedVersion: afterRemove.version }],
        replaceTags: ["丙"],
      },
      7,
      environment,
    );
    expect(toolData(replaced.body!).updatedCount).toBe(1);
    const afterReplace = toolData(
      (await callTool("get_note", { noteId: created.id }, 8, environment)).body!,
    ).note;
    expect(afterReplace.tags).toEqual(["丙"]);
  });

  test("omits note content on request and exposes ISO timestamps", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const created = toolData(
      (
        await callTool(
          "save_note",
          { title: "精简读取", contentMarkdown: "很长的一段正文" },
          1,
          environment,
        )
      ).body!,
    ).note;

    const summary = await callTool(
      "get_note",
      { noteId: created.id, includeContent: false },
      2,
      environment,
    );
    const summaryNote = toolData(summary.body!).note;
    expect(summaryNote.contentMarkdown).toBeUndefined();
    expect(summaryNote.version).toBe(created.version);
    expect(summaryNote.createdAtISO).toBe(new Date(summaryNote.createdAt * 1000).toISOString());

    const full = toolData(
      (await callTool("get_note", { noteId: created.id }, 3, environment)).body!,
    ).note;
    expect(full.contentMarkdown).toBe("很长的一段正文");
  });

  test("reports partial batch failures without failing the whole call", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    const first = toolData(
      (await callTool("save_note", { title: "批量一" }, 1, environment)).body!,
    ).note;
    const second = toolData(
      (await callTool("save_note", { title: "批量二" }, 2, environment)).body!,
    ).note;

    const partial = await callTool(
      "manage_notes",
      {
        notes: [
          { noteId: first.id, expectedVersion: first.version },
          { noteId: second.id, expectedVersion: 99 },
        ],
        isFavorite: true,
      },
      3,
      environment,
    );
    const partialData = toolData(partial.body!);
    expect(resultOf(partial.body!).isError).toBeUndefined();
    expect(partialData).toMatchObject({ updatedCount: 1, failedCount: 1, partial: true });
    expect(partialData.results[0].ok).toBe(true);
    expect(partialData.results[1].error.code).toBe("VERSION_CONFLICT");
    const allFailed = await callTool("manage_notes", {
      notes: [
        { noteId: first.id, expectedVersion: 99 },
        { noteId: second.id, expectedVersion: 99 },
      ],
      isFavorite: true,
    });
    expect(resultOf(allFailed.body!).isError).toBeUndefined();
    expect(toolData(allFailed.body!)).toMatchObject({ updatedCount: 0, failedCount: 2 });
    expect(toolData(allFailed.body!).partial).toBe(false);
    const success = toolData(
      (
        await callTool("manage_notes", {
          notes: [{ noteId: second.id, expectedVersion: second.version }],
          isFavorite: true,
        })
      ).body!,
    );
    expect(success).toMatchObject({ updatedCount: 1, failedCount: 0 });
    expect(success.partial).toBe(false);
  });

  test("rate-limits repeated invalid MCP token attempts without blocking valid tokens", async () => {
    const environment = { ...credentials, XIANGYING_MCP_TOKEN: token };
    for (let attempt = 0; attempt < MCP_AUTH_FAILURE_MAX_REQUESTS; attempt += 1) {
      const response = await handleRequest(
        new Request("http://localhost/mcp/wrong-token", { method: "POST" }),
        { database, environment, assetRoot, clientAddress: "198.51.100.10" },
      );
      expect(response.status).toBe(401);
    }

    const blocked = await handleRequest(
      new Request("http://localhost/mcp/wrong-token", { method: "POST" }),
      { database, environment, assetRoot, clientAddress: "198.51.100.10" },
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();

    const valid = await handleRequest(
      new Request(`http://localhost/mcp/${token}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      { database, environment, assetRoot, clientAddress: "198.51.100.10" },
    );
    expect(valid.status).not.toBe(429);
    expect(valid.status).not.toBe(401);
  });
});
