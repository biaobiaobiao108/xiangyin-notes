import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { openDatabase } from "../server/db";
import { ensureEnvironmentUser } from "../server/routes/auth";
import { handleExportRoute } from "../server/routes/export";
import { createNote } from "../server/routes/notes";

function readZipEntries(archive: Uint8Array) {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let end = -1;
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new Error("ZIP end not found");
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const entries = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i += 1) {
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(archive.slice(cursor + 46, cursor + 46 + nameLength));
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = archive.slice(dataOffset, dataOffset + compressedSize);
    entries.set(name, method === 0 ? compressed : new Uint8Array(inflateRawSync(compressed)));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test("exports one note without changing its Markdown links", async () => {
  const database = await openDatabase(":memory:");
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    const markdown = [
      "/api/assets/first-asset",
      "https://notes.example/api/assets/second-asset",
      "https://notes.example:8443/base/api/assets/third-asset",
      "https://notes.example/api/assets/fourth-asset?download=1#image",
      "https://images.example/photo.png",
    ]
      .map((source, index) => `![image${index}](${source})`)
      .join("\n\n");
    const noteId = createNote(database, user.id, inbox.id, "Markdown export", markdown);
    const request = new Request(`http://xiangying.test/api/notes/${noteId}/export`);
    const response = await handleExportRoute(
      {
        request,
        url: new URL(request.url),
        method: "GET",
        segments: ["notes", noteId, "export"],
        options: { database },
      },
      user,
    );

    if (!response) throw new Error("Export route did not respond");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(markdown);
  } finally {
    database.close();
  }
});

test("exports one note as ZIP with relative attachment links offline-readable", async () => {
  const root = await mkdtemp(join(tmpdir(), "xiangyin-single-export-"));
  const database = await openDatabase(":memory:");
  try {
    const user = await ensureEnvironmentUser(database, {
      username: "owner",
      password: "test-password",
    });
    const inbox = database
      .query("SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1")
      .get(user.id) as { id: string };
    const assetId = crypto.randomUUID();
    const storagePath = `${user.id}/${assetId}.png`;
    await mkdir(join(root, user.id));
    await Bun.write(join(root, storagePath), "image bytes");
    database
      .query(
        "INSERT INTO image_assets (id,user_id,storage_path,original_name,mime_type,byte_size,width,height,created_at) VALUES (?,?,?,?,'image/png',11,1,1,1)",
      )
      .run(assetId, user.id, storagePath, "image.png");
    const noteId = createNote(database, user.id, inbox.id, "带图笔记", "");
    database
      .query("UPDATE notes SET content_markdown = ? WHERE id = ?")
      .run(`![图片](/api/assets/${assetId}?w=320&h=240)`, noteId);
    const request = new Request(`http://xiangying.test/api/notes/${noteId}/export?format=zip`);
    const response = await handleExportRoute(
      {
        request,
        url: new URL(request.url),
        method: "GET",
        segments: ["notes", noteId, "export"],
        options: { database, assetRoot: root },
      },
      user,
    );
    if (!response) throw new Error("Export route did not respond");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/zip");
    const entries = readZipEntries(new Uint8Array(await response.arrayBuffer()));
    expect([...entries.keys()].sort()).toEqual([`附件/${assetId}.png`, "带图笔记.md"].sort());
    const markdown = new TextDecoder().decode(entries.get("带图笔记.md"));
    expect(markdown).toBe(`![图片](附件/${assetId}.png)`);
    expect(new TextDecoder().decode(entries.get(`附件/${assetId}.png`))).toBe("image bytes");

    const invalid = new Request(`http://xiangying.test/api/notes/${noteId}/export?format=pdf`);
    const invalidResponse = await handleExportRoute(
      {
        request: invalid,
        url: new URL(invalid.url),
        method: "GET",
        segments: ["notes", noteId, "export"],
        options: { database, assetRoot: root },
      },
      user,
    );
    expect(invalidResponse?.status).toBe(400);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
