import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { inflateRawSync } from "node:zlib";
import { openDatabase } from "../server/db";
import { ensureEnvironmentUser } from "../server/routes/auth";
import { handleExportRoute } from "../server/routes/export";
import { createNote } from "../server/routes/notes";
import { removeAssetFiles, retryPendingAssetDeletions } from "../server/routes/assets";

function readZipEntries(archive: Uint8Array) {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let endOfCentralDirectory = -1;
  const earliestOffset = Math.max(0, archive.byteLength - 22 - 0xffff);
  for (let offset = archive.byteLength - 22; offset >= earliestOffset; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      endOfCentralDirectory = offset;
      break;
    }
  }
  if (endOfCentralDirectory < 0) throw new Error("ZIP end of central directory not found");

  const entryCount = view.getUint16(endOfCentralDirectory + 10, true);
  let cursor = view.getUint32(endOfCentralDirectory + 16, true);
  const entries = new Map<string, Uint8Array>();
  for (let index = 0; index < entryCount; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error("Invalid ZIP central directory entry");
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(archive.slice(cursor + 46, cursor + 46 + nameLength));

    if (view.getUint32(localOffset, true) !== 0x04034b50)
      throw new Error("Invalid ZIP local file header");
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = archive.slice(dataOffset, dataOffset + compressedSize);
    const contents =
      method === 0
        ? compressed
        : method === 8
          ? new Uint8Array(inflateRawSync(compressed))
          : (() => {
              throw new Error(`Unsupported ZIP compression method ${method}`);
            })();
    entries.set(name, contents);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test("export retains attachments until all active streams finish or cancel", async () => {
  const root = await mkdtemp(join(tmpdir(), "xiangyin-export-retain-"));
  const database = await openDatabase(join(root, "library.sqlite"));
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    const noteId = createNote(database, user.id, inbox.id, "测试", "");
    const assetId = crypto.randomUUID();
    const storagePath = `${user.id}/${assetId}.png`;
    await mkdir(join(root, user.id));
    await Bun.write(join(root, storagePath), "image bytes");
    database
      .query(
        "INSERT INTO image_assets (id,user_id,note_id,storage_path,original_name,mime_type,byte_size,width,height,created_at) VALUES (?,?,?,?,?,'image/png',11,1,1,1)",
      )
      .run(assetId, user.id, noteId, storagePath, "image.png");
    database
      .query("UPDATE notes SET content_markdown = ? WHERE id = ?")
      .run(`![图片](/api/assets/${assetId})`, noteId);
    const request = new Request("http://localhost/api/export/library");
    const ctx = {
      request,
      url: new URL(request.url),
      method: "GET",
      segments: ["export", "library"],
      options: { database, assetRoot: root },
    };
    const response = await handleExportRoute(ctx, user);
    const cancelled = await handleExportRoute(ctx, user);
    if (!response || !cancelled?.body) throw new Error("missing export stream");
    const reader = cancelled.body.getReader();
    expect((await reader.read()).done).toBe(false);
    const busy = await handleExportRoute({ ...ctx, method: "HEAD" }, user);
    expect(busy?.status).toBe(429);
    await removeAssetFiles(root, [storagePath]);
    expect(await Bun.file(join(root, storagePath)).exists()).toBe(true);
    const entries = readZipEntries(new Uint8Array(await response.arrayBuffer()));
    expect(new TextDecoder().decode(entries.get(`附件/${assetId}.png`))).toBe("image bytes");
    await retryPendingAssetDeletions(root);
    expect(await Bun.file(join(root, storagePath)).exists()).toBe(true);
    await reader.cancel();
    await retryPendingAssetDeletions(root);
    expect(await Bun.file(join(root, storagePath)).exists()).toBe(false);
    const head = await handleExportRoute({ ...ctx, method: "HEAD" }, user);
    expect(head?.status).toBe(200);
    expect(head?.headers.get("X-Xiangyin-Missing-Assets")).toBeNull();
    expect(head?.headers.get("X-Xiangyin-Export-Estimate")).toMatch(/^\d+$/);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("exports only saved references and reports both missing attachment files and missing rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "xiangyin-export-missing-"));
  const database = await openDatabase(join(root, "library.sqlite"));
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    const inbox = database
      .query<{ id: string }, [string]>(
        "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1",
      )
      .get(user.id)!;
    const id = crypto.randomUUID();
    database
      .query(
        "INSERT INTO image_assets (id,user_id,storage_path,original_name,mime_type,byte_size,width,height,created_at) VALUES (?,?,?,'pending.png','image/png',11,1,1,1)",
      )
      .run(id, user.id, `${user.id}/${id}.png`);
    const unpublishedId = crypto.randomUUID();
    const unpublishedPath = `${user.id}/${unpublishedId}.png`;
    await Bun.write(join(root, unpublishedPath), "image bytes");
    database
      .query(
        "INSERT INTO image_assets (id,user_id,storage_path,original_name,mime_type,byte_size,width,height,created_at) VALUES (?,?,?,'unpublished.png','image/png',11,1,1,1)",
      )
      .run(unpublishedId, user.id, unpublishedPath);
    const exportLibrary = (method: "GET" | "HEAD" = "GET") => {
      const url = new URL("http://localhost/api/export/library");
      const request = new Request(url, { method });
      return handleExportRoute(
        {
          request,
          url,
          method,
          segments: ["export", "library"],
          options: { database, assetRoot: root },
        },
        user,
      );
    };

    const exported = (await exportLibrary())!;
    expect(exported.status).toBe(200);
    const entries = readZipEntries(new Uint8Array(await exported.arrayBuffer()));
    const metadata = JSON.parse(new TextDecoder().decode(entries.get("metadata.json")));
    expect(metadata.assets).toEqual([]);
    expect(entries.has(`附件/${unpublishedId}.png`)).toBe(false);

    const noteId = createNote(database, user.id, inbox.id, "附件", "");
    const availableMarkdown = `![可用](/api/assets/${unpublishedId})`;
    const missingMarkdown = `![缺失](/api/assets/${id})`;
    database
      .query("UPDATE notes SET content_markdown = ? WHERE id = ?")
      .run(`${availableMarkdown}\n\n${missingMarkdown}`, noteId);
    const assertPartialExport = async (reason: string) => {
      const head = (await exportLibrary("HEAD"))!;
      expect(head.status).toBe(200);
      expect(head.headers.get("X-Xiangyin-Missing-Assets")).toBeNull();
      expect(head.headers.get("X-Xiangyin-Export-Estimate")).toMatch(/^\d+$/);
      const response = (await exportLibrary())!;
      expect(response.status).toBe(200);
      const archive = readZipEntries(new Uint8Array(await response.arrayBuffer()));
      const decoder = new TextDecoder();
      const metadata = JSON.parse(decoder.decode(archive.get("metadata.json")));
      expect(metadata.missingAssets).toEqual([{ id, reason }]);
      expect(decoder.decode(archive.get("说明.txt"))).toContain("有 1 个附件");
      expect(decoder.decode(archive.get(`附件/${unpublishedId}.png`))).toBe("image bytes");
      expect(archive.has(`附件/${id}.png`)).toBe(false);
      const note = metadata.notes.find((entry: { id: string }) => entry.id === noteId);
      expect(decoder.decode(archive.get(note.file))).toBe(
        `![可用](../../附件/${unpublishedId}.png)\n\n${missingMarkdown}`,
      );
    };
    await assertPartialExport("unavailable-file");
    database.query("DELETE FROM image_assets WHERE id = ?").run(id);
    await assertPartialExport("missing-record");

    const small = (await exportLibrary())!;
    const originalZipSize = (await small.arrayBuffer()).byteLength;
    const path = join(root, unpublishedPath);
    // A sparse file exercises the ZIP32 boundary without generating a multi-GiB archive.
    const fittingSize = 0xffffffff - originalZipSize + 11 - 256;
    await truncate(path, fittingSize);
    const fitting = (await exportLibrary())!;
    expect(fitting.status).toBe(200);
    await fitting.body?.cancel();

    await truncate(path, fittingSize + 256);
    expect((await exportLibrary("HEAD"))?.status).toBe(200);
    const oversized = (await exportLibrary())!;
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ error: { code: "EXPORT_TOO_LARGE" } });

    const browserUrl = new URL("http://localhost/api/export/library?browser=1");
    const browserResponse = (await handleExportRoute(
      {
        request: new Request(browserUrl, { method: "GET" }),
        url: browserUrl,
        method: "GET",
        segments: ["export", "library"],
        options: { database, assetRoot: root },
      },
      user,
    ))!;
    expect(browserResponse.status).toBe(413);
    expect(browserResponse.headers.get("Content-Type")).toContain("text/html");
    expect(await browserResponse.text()).toContain('data-export-error="EXPORT_TOO_LARGE"');
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("HEAD ignores grouped memos and unreferenced attachments", async () => {
  const root = await mkdtemp(join(tmpdir(), "xiangyin-export-head-"));
  const database = await openDatabase(join(root, "library.sqlite"));
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    database.transaction(() => {
      database
        .query(
          `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 65535)
           INSERT INTO image_assets (id,user_id,note_id,storage_path,original_name,mime_type,byte_size,width,height,created_at)
           SELECT 'bulk-asset-' || n, ?, NULL, 'bulk/' || n || '.png', 'bulk.png', 'image/png', 1, 1, 1, 1 FROM seq`,
        )
        .run(user.id);
      database
        .query(
          `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 65535)
           INSERT INTO memos (id,user_id,content_markdown,search_text,version,created_at,updated_at)
           SELECT 'bulk-memo-' || n, ?, 'x', 'x', 1, 1, 1 FROM seq`,
        )
        .run(user.id);
    })();

    const url = new URL("http://localhost/api/export/library");
    const response = await handleExportRoute(
      {
        request: new Request(url, { method: "HEAD" }),
        url,
        method: "HEAD",
        segments: ["export", "library"],
        options: { database, assetRoot: root },
      },
      user,
    );
    expect(response?.status).toBe(200);
    expect(response?.headers.get("X-Xiangyin-Export-Estimate")).toMatch(/^\d+$/);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("streams the versions and bodies captured by each GET despite concurrent edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "xiangyin-export-snapshot-"));
  const database = await openDatabase(join(root, "library.sqlite"));
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    const inbox = database
      .query<{ id: string }, [string]>(
        "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1",
      )
      .get(user.id)!;
    const noteId = createNote(database, user.id, inbox.id, "快照", "before");
    const exportLibrary = () => {
      const url = new URL("http://localhost/api/export/library");
      const request = new Request(url);
      return handleExportRoute(
        {
          request,
          url,
          method: "GET",
          segments: ["export", "library"],
          options: { database, assetRoot: root },
        },
        user,
      );
    };
    const response = (await exportLibrary())!;
    database
      .query("UPDATE notes SET content_markdown = 'after', version = version + 1 WHERE id = ?")
      .run(noteId);
    const fresh = (await exportLibrary())!;
    const entries = readZipEntries(new Uint8Array(await response.arrayBuffer()));
    const metadata = JSON.parse(new TextDecoder().decode(entries.get("metadata.json")));
    const before = metadata.notes.find((note: { id: string }) => note.id === noteId);
    expect(before.version).toBe(1);
    expect(new TextDecoder().decode(entries.get(before.file))).toBe("before");

    const freshEntries = readZipEntries(new Uint8Array(await fresh.arrayBuffer()));
    const freshMetadata = JSON.parse(new TextDecoder().decode(freshEntries.get("metadata.json")));
    const after = freshMetadata.notes.find((note: { id: string }) => note.id === noteId);
    expect(after.version).toBe(2);
    expect(new TextDecoder().decode(freshEntries.get(after.file))).toBe("after");
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("library export includes owned notes, trash, memos, attachments and metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "xiangyin-export-test-"));
  const database = await openDatabase(join(root, "library.sqlite"));
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    const otherUserId = crypto.randomUUID();
    const otherNotebookId = crypto.randomUUID();
    database
      .query(
        "INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES (?, 'other', 'hash', 'salt', 1)",
      )
      .run(otherUserId);
    database
      .query(
        "INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES (?, ?, '其他用户', 1, 1)",
      )
      .run(otherNotebookId, otherUserId);
    const otherNoteId = createNote(
      database,
      otherUserId,
      otherNotebookId,
      "私有笔记",
      "其他用户的正文",
    );
    const assetId = crypto.randomUUID();
    const source = `/api/assets/${assetId}`;
    const unchanged = `路径 ${source}\n\n[${source}](https://elsewhere.example/)\n\n\`${source}\`\n\n\`\`\`\n${source}\n\`\`\`\n\n![外部](https://elsewhere.example${source})`;
    const escapedSource = source.replaceAll("/", "\\/");
    const markdown = `![图片](${escapedSource}?w=100)\n\n${unchanged}\n\n[引用图片][图片引用]\n\n[图片引用]: <${source}>`;
    const noteId = createNote(database, user.id, inbox.id, "重复标题", "");
    const trashId = createNote(database, user.id, inbox.id, "重复标题", "回收站正文");
    database.query("UPDATE notes SET deleted_at = 123, is_favorite = 1 WHERE id = ?").run(trashId);
    const notebookA = crypto.randomUUID();
    const notebookB = crypto.randomUUID();
    const emptyNotebook = crypto.randomUUID();
    const longNotebook = crypto.randomUUID();
    const insertNotebook = database.query(
      "INSERT INTO notebooks (id, user_id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
    );
    insertNotebook.run(notebookA, user.id, "项目/甲", 1);
    insertNotebook.run(notebookB, user.id, "项目:甲", 2);
    insertNotebook.run(emptyNotebook, user.id, "CON", 3);
    insertNotebook.run(longNotebook, user.id, "😀".repeat(80), 4);
    const noteA = createNote(database, user.id, notebookA, "项目笔记", "甲项目正文");
    const noteB = createNote(database, user.id, notebookB, "项目笔记", "乙项目正文");
    const longNote = createNote(database, user.id, longNotebook, "😀".repeat(80), "长文件名正文");
    const memoId = crypto.randomUUID();
    const laterMemoId = crypto.randomUUID();
    const earlierMemoId = crypto.randomUUID();
    const insertMemo = database.query(
      "INSERT INTO memos (id,user_id,content_markdown,search_text,version,created_at,updated_at) VALUES (?,?,?,?,1,?,?)",
    );
    const boundary = Date.parse("2026-10-31T16:30:00Z");
    const later = Date.parse("2026-11-15T02:00:00Z");
    const earlier = Date.parse("2026-10-20T02:00:00Z");
    insertMemo.run(memoId, user.id, "随记正文", "随记正文", boundary, boundary);
    insertMemo.run(laterMemoId, user.id, "另一条随记", "另一条随记", later, later);
    insertMemo.run(earlierMemoId, user.id, "上个月", "上个月", earlier, earlier);
    await mkdir(join(root, user.id));
    const storagePath = `${user.id}/${assetId}.png`;
    await Bun.write(join(root, storagePath), new Uint8Array([1, 2, 3]));
    database
      .query(
        "INSERT INTO image_assets (id,user_id,note_id,storage_path,original_name,mime_type,byte_size,width,height,created_at) VALUES (?,?,?,?,?,'image/png',3,1,1,1)",
      )
      .run(assetId, user.id, noteId, storagePath, "原图.png");
    database.query("UPDATE notes SET content_markdown = ? WHERE id = ?").run(markdown, noteId);
    const request = new Request("http://localhost/api/export/library?timeZone=Asia%2FShanghai");
    const ctx = {
      request,
      url: new URL(request.url),
      method: "GET",
      segments: ["export", "library"],
      options: { database, assetRoot: root },
    };
    const response = await handleExportRoute(ctx, user);
    if (!response) throw new Error("missing export response");
    expect(response.status).toBe(200);
    database.query("UPDATE notes SET content_markdown = 'changed later' WHERE id = ?").run(noteId);
    database.query("UPDATE memos SET content_markdown = 'changed later' WHERE id = ?").run(memoId);
    const whileStreaming = database
      .query<{ log: number; checkpointed: number }, []>("PRAGMA wal_checkpoint(PASSIVE)")
      .get()!;
    expect(whileStreaming.log).toBeGreaterThan(0);
    expect(whileStreaming.checkpointed).toBe(whileStreaming.log);
    const zip = join(root, "library.zip");
    await Bun.write(zip, response);
    const entries = readZipEntries(new Uint8Array(await Bun.file(zip).arrayBuffer()));
    const read = async (name: string) => {
      const contents = entries.get(name);
      if (!contents) throw new Error(`Missing ZIP entry: ${name}`);
      return new TextDecoder().decode(contents);
    };
    const metadata = JSON.parse(await read("metadata.json"));
    expect(metadata.notes.some((note: { id: string }) => note.id === noteId)).toBe(true);
    expect(metadata.notes.some((note: { id: string }) => note.id === otherNoteId)).toBe(false);
    expect(
      metadata.notebooks.some((notebook: { id: string }) => notebook.id === otherNotebookId),
    ).toBe(false);
    expect(metadata.notes.find((note: { id: string }) => note.id === trashId).deleted_at).toBe(123);
    const folderFor = (id: string) =>
      metadata.notebooks.find((item: { id: string }) => item.id === id).folder;
    const noteFor = (id: string) => metadata.notes.find((item: { id: string }) => item.id === id);
    expect(folderFor(inbox.id)).toBe("笔记/收件箱");
    expect(noteFor(noteId).file.startsWith(`${folderFor(inbox.id)}/`)).toBe(true);
    expect(noteFor(trashId).file.startsWith(`${folderFor(inbox.id)}/`)).toBe(true);
    expect(folderFor(notebookA)).toBe("笔记/项目_甲");
    expect(folderFor(notebookB)).toBe("笔记/项目_甲 (2)");
    expect(folderFor(emptyNotebook)).toBe("笔记/_CON");
    expect(noteFor(noteA).file.startsWith(`${folderFor(notebookA)}/`)).toBe(true);
    expect(noteFor(noteB).file.startsWith(`${folderFor(notebookB)}/`)).toBe(true);
    expect(await read(noteFor(noteA).file)).toBe("甲项目正文");
    expect(await read(noteFor(noteB).file)).toBe("乙项目正文");
    expect(await read(noteFor(longNote).file)).toBe("长文件名正文");
    for (const component of noteFor(longNote).file.split("/"))
      expect(new TextEncoder().encode(component).length).toBeLessThanOrEqual(255);
    expect(
      [...entries.keys()].some((name) => name.startsWith(`${folderFor(emptyNotebook)}/`)),
    ).toBe(true);
    expect(metadata.timeZone).toBe("Asia/Shanghai");
    const first = metadata.memos.find((memo: { id: string }) => memo.id === memoId);
    const second = metadata.memos.find((memo: { id: string }) => memo.id === laterMemoId);
    const previous = metadata.memos.find((memo: { id: string }) => memo.id === earlierMemoId);
    expect(first.file).toBe("随记/2026-11.md");
    expect(second.file).toBe(first.file);
    expect([first.index, second.index]).toEqual([1, 2]);
    expect(previous.file).toBe("随记/2026-10.md");
    const file = metadata.notes.find((note: { id: string }) => note.id === noteId).file;
    expect(posix.normalize(posix.join(posix.dirname(file), `../../附件/${assetId}.png`))).toBe(
      metadata.assets[0].file,
    );
    expect(await read(file)).toBe(
      `![图片](../../附件/${assetId}.png?w=100)\n\n${unchanged}\n\n[引用图片][图片引用]\n\n[图片引用]: <../../附件/${assetId}.png>`,
    );
    expect(await read(first.file)).toBe(
      "# 2026-11 随记\n\n## 2026-11-01 00:30:00\n\n随记正文\n\n---\n\n## 2026-11-15 10:00:00\n\n另一条随记\n",
    );
    expect(await read(previous.file)).toContain("上个月");
    expect(await read(metadata.assets[0].file)).toBe("\u0001\u0002\u0003");
    const cancelled = await handleExportRoute(ctx, user);
    if (!cancelled?.body) throw new Error("missing export stream");
    database.query("UPDATE notes SET content_markdown = 'after snapshot' WHERE id = ?").run(noteId);
    const beforeCancel = database.query("PRAGMA wal_checkpoint(PASSIVE)").get() as {
      log: number;
      checkpointed: number;
    };
    expect(beforeCancel.checkpointed).toBe(beforeCancel.log);
    await cancelled.body.cancel();
    const afterCancel = database.query("PRAGMA wal_checkpoint(PASSIVE)").get() as {
      log: number;
      checkpointed: number;
    };
    expect(afterCancel.checkpointed).toBe(afterCancel.log);
    await rm(join(root, storagePath));
    const afterRemovingUnreferencedFile = await handleExportRoute(ctx, user);
    expect(afterRemovingUnreferencedFile?.status).toBe(200);
    await afterRemovingUnreferencedFile?.body?.cancel();
    const badUrl = new URL("http://localhost/api/export/library?timeZone=invalid");
    const badTimeZone = await handleExportRoute({ ...ctx, url: badUrl }, user);
    expect(badTimeZone?.status).toBe(400);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
