import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { extname } from "node:path";
import { Database } from "bun:sqlite";
import { createZipReadableStream, type ZipStreamEntry } from "../../shared/zip";
import {
  all,
  jsonError,
  rewriteMarkdownAssetDestinations,
  type RouteContext,
  type SqliteDatabase,
  type UserRow,
} from "../core";
import { referencedAssetIds } from "../note-assets";
import { assetFilePath, assetRootFromEnv, retainExportAssets } from "./assets";

export const LIBRARY_EXPORT_MAX_ACTIVE_PER_USER = 2;
const activeLibraryExports = new Map<string, number>();
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_BYTES = 0xffffffff;

type LibraryNote = {
  id: string;
  notebook_id: string;
  title: string;
  content_markdown: string;
  is_favorite: number;
  deleted_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
};
type LibraryMemo = {
  id: string;
  content_markdown: string;
  version: number;
  created_at: number;
  updated_at: number;
};
type LibraryAsset = {
  id: string;
  note_id: string | null;
  storage_path: string;
  original_name: string;
  mime_type: string;
  byte_size: number;
  created_at: number;
};

export function truncateExportName(characters: string[]) {
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const character of characters) {
    const size = encoder.encode(character).length;
    if (bytes + size > 180) break;
    result += character;
    bytes += size;
  }
  return result;
}

function safeName(name: string) {
  const characters = Array.from(name.trim().replace(/[\\/:*?"<>|\x00-\x1f]/gu, "_")).slice(0, 80);
  let result = truncateExportName(characters);
  result = result.replace(/[. ]+$/u, "");
  return result || "未命名笔记";
}

function notebookFolders(notebooks: Array<{ id: string; name: string }>) {
  const used = new Set<string>();
  return new Map(
    notebooks.map(({ id, name }) => {
      let base = safeName(name).replace(/[. ]+$/u, "") || "未命名笔记本";
      if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(base)) base = `_${base}`;
      let folder = base;
      let suffix = 2;
      while (used.has(folder.normalize("NFC").toLowerCase())) folder = `${base} (${suffix++})`;
      used.add(folder.normalize("NFC").toLowerCase());
      return [id, `笔记/${folder}`] as const;
    }),
  );
}

function portableMarkdown(markdown: string, assetNames: Map<string, string>, assetPrefix: string) {
  if (!assetNames.size) return markdown;
  return rewriteMarkdownAssetDestinations(markdown, (id) => {
    const name = assetNames.get(id);
    return name ? `${assetPrefix}/${name}` : undefined;
  });
}

function textEntry(name: string, content: string): ZipStreamEntry {
  return {
    name,
    stream: async function* () {
      yield new TextEncoder().encode(content);
    },
  };
}

function zipOverheadBytes(names: Iterable<string>, encoder: TextEncoder) {
  let total = 22;
  for (const name of names) {
    const nameBytes = encoder.encode(name.replaceAll("\\", "/")).length;
    total += 30 + nameBytes + 16 + 46 + nameBytes;
  }
  return total;
}

type LibraryExportEstimate = {
  notebooks: number;
  notes: number;
  memos: number;
  assets: number;
  noteBytes: number;
  memoBytes: number;
  assetBytes: number;
};

function estimateLibraryExport(database: SqliteDatabase, userId: string) {
  return database
    .query<LibraryExportEstimate, [string, string, string, string, string, string, string]>(
      `
      SELECT
        (SELECT count(*) FROM notebooks WHERE user_id = ?) AS notebooks,
        (SELECT count(*) FROM notes WHERE user_id = ?) AS notes,
        (SELECT count(*) FROM memos WHERE user_id = ?) AS memos,
        (SELECT count(*) FROM image_assets WHERE user_id = ?) AS assets,
        (SELECT coalesce(sum(length(cast(content_markdown AS blob))), 0)
          FROM notes WHERE user_id = ?) AS noteBytes,
        (SELECT coalesce(sum(length(cast(content_markdown AS blob))), 0)
          FROM memos WHERE user_id = ?) AS memoBytes,
        (SELECT coalesce(sum(byte_size), 0)
          FROM image_assets WHERE user_id = ?) AS assetBytes
    `,
    )
    .get(userId, userId, userId, userId, userId, userId, userId);
}

function checkLibraryExport(ctx: RouteContext, user: UserRow): Response {
  const active = activeLibraryExports.get(user.id) ?? 0;
  if (active >= LIBRARY_EXPORT_MAX_ACTIVE_PER_USER)
    return jsonError(429, "EXPORT_IN_PROGRESS", "已有整库导出正在进行，请稍后重试", {
      "Cache-Control": "no-store",
      "Retry-After": "5",
    });
  const estimate = estimateLibraryExport(ctx.options.database, user.id);
  if (!estimate) return jsonError(500, "EXPORT_ESTIMATE_FAILED", "无法检查整库导出大小");
  // Memos are grouped by month and attachments are filtered by actual note references,
  // so only notebooks, notes and the two fixed files form a reliable lower bound.
  const minimumEntries = estimate.notebooks + estimate.notes + 2;
  const estimatedBytes =
    estimate.noteBytes + estimate.memoBytes + estimate.assetBytes + minimumEntries * 256;
  if (minimumEntries >= ZIP32_MAX_ENTRIES)
    return jsonError(413, "EXPORT_TOO_LARGE", "整库内容超过 ZIP 导出大小限制，请使用数据库备份");
  return new Response(null, {
    headers: {
      "Cache-Control": "no-store",
      "X-Xiangyin-Export-Estimate": String(estimatedBytes),
    },
  });
}

function browserExportError(
  ctx: RouteContext,
  status: number,
  code: string,
  message: string,
  headers: HeadersInit = {},
) {
  if (ctx.url.searchParams.get("browser") !== "1") return jsonError(status, code, message, headers);
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "text/html; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  return new Response(
    `<!doctype html><html data-export-error="${code}" data-export-status="${status}"><meta charset="utf-8"><title>导出失败</title><body>导出失败</body></html>`,
    { status, headers: responseHeaders },
  );
}

export async function handleLibraryExport(ctx: RouteContext, user: UserRow): Promise<Response> {
  const timeZone = ctx.url.searchParams.get("timeZone") || "UTC";
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return browserExportError(ctx, 400, "INVALID_TIME_ZONE", "导出时区无效");
  }
  if (ctx.method === "HEAD") return checkLibraryExport(ctx, user);
  const originalDatabase = ctx.options.database;
  const stageContent = originalDatabase.filename !== ":memory:";
  const database = stageContent
    ? new Database(originalDatabase.filename, { readonly: true })
    : originalDatabase;
  const activeExports = activeLibraryExports.get(user.id) ?? 0;
  if (activeExports >= LIBRARY_EXPORT_MAX_ACTIVE_PER_USER) {
    if (stageContent) database.close();
    return browserExportError(ctx, 429, "EXPORT_IN_PROGRESS", "已有整库导出正在进行，请稍后重试", {
      "Cache-Control": "no-store",
      "Retry-After": "5",
    });
  }
  activeLibraryExports.set(user.id, activeExports + 1);
  let snapshotClosed = false;
  let releaseAssets: (() => void) | undefined;
  const closeSnapshot = () => {
    if (snapshotClosed) return;
    snapshotClosed = true;
    const count = activeLibraryExports.get(user.id) ?? 0;
    if (count <= 1) activeLibraryExports.delete(user.id);
    else activeLibraryExports.set(user.id, count - 1);
    releaseAssets?.();
    if (stageContent) database.close();
  };
  let handedOff = false;
  try {
    if (stageContent) {
      database.exec("PRAGMA busy_timeout = 5000");
      database.exec("PRAGMA temp_store = FILE");
    }
    // Read synchronously before the first await so each table describes the same database state.
    const readSnapshot = () => ({
      notebooks: all<{
        id: string;
        name: string;
        color: string;
        icon: string;
        is_system: number;
        sort_order: number;
        created_at: number;
        updated_at: number;
      }>(
        database,
        "SELECT id, name, color, icon, is_system, sort_order, created_at, updated_at FROM notebooks WHERE user_id = ? ORDER BY sort_order, id",
        user.id,
      ),
      notes: all<LibraryNote>(
        database,
        `SELECT id, notebook_id, title, ${stageContent ? "''" : "content_markdown"} AS content_markdown, is_favorite, deleted_at, version, created_at, updated_at FROM notes WHERE user_id = ? ORDER BY id`,
        user.id,
      ),
      memos: all<LibraryMemo>(
        database,
        `SELECT id, ${stageContent ? "''" : "content_markdown"} AS content_markdown, version, created_at, updated_at FROM memos WHERE user_id = ? ORDER BY created_at, id`,
        user.id,
      ),
      kanban: all<{
        note_id: string;
        status: string;
        sort_order: number;
        created_at: number;
        updated_at: number;
      }>(
        database,
        "SELECT note_id, status, sort_order, created_at, updated_at FROM kanban_cards WHERE user_id = ? AND status != 'archived' ORDER BY note_id",
        user.id,
      ),
    });
    const snapshot = database.transaction(() => {
      const snapshot = readSnapshot();
      const bodies = database
        .query<{ content_markdown: string }, [string]>(
          "SELECT content_markdown FROM notes WHERE user_id = ?",
        )
        .iterate(user.id);
      const references = referencedAssetIds(bodies);
      const assets = all<LibraryAsset>(
        database,
        `SELECT id, note_id, storage_path, original_name, mime_type, byte_size, created_at
         FROM image_assets WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        user.id,
        JSON.stringify([...references]),
      );
      for (const { id } of assets) references.delete(id.toLowerCase());
      if (stageContent) {
        // Copy only the exported bodies into SQLite's temporary storage. End
        // the live database read before streaming to a slow client.
        database.exec(`
          CREATE TEMP TABLE export_notes (id TEXT PRIMARY KEY, content_markdown TEXT) WITHOUT ROWID;
          CREATE TEMP TABLE export_memos (id TEXT PRIMARY KEY, content_markdown TEXT) WITHOUT ROWID;
        `);
        database
          .query(
            "INSERT INTO temp.export_notes SELECT id, content_markdown FROM main.notes WHERE user_id = ?",
          )
          .run(user.id);
        database
          .query(
            "INSERT INTO temp.export_memos SELECT id, content_markdown FROM main.memos WHERE user_id = ?",
          )
          .run(user.id);
      }
      return { ...snapshot, assets, missingAssetIds: references };
    })();
    const root = ctx.options.assetRoot ?? assetRootFromEnv(ctx.options.environment);
    releaseAssets = retainExportAssets(
      root,
      snapshot.assets.map((asset) => asset.storage_path),
    );
    const assetNames = new Map<string, string>();
    const missingAssets: Array<{ id: string; reason: "missing-record" | "unavailable-file" }> =
      Array.from(snapshot.missingAssetIds, (id) => ({ id, reason: "missing-record" }));
    const files: Array<{ name: string; path: string; size: number }> = [];
    for (const asset of snapshot.assets) {
      try {
        const path = assetFilePath(root, asset.storage_path);
        if (!path) throw new Error("Invalid attachment path");
        const extension = extname(asset.storage_path).toLowerCase();
        if (!/^\.(?:jpg|png|gif|webp)$/u.test(extension))
          throw new Error("Invalid attachment extension");
        const info = await stat(path);
        if (!info.isFile()) throw new Error("Attachment is not a file");
        await access(path, constants.R_OK);
        const name = `${asset.id}${extension}`;
        assetNames.set(asset.id.toLowerCase(), name);
        files.push({ name, path, size: info.size });
      } catch {
        missingAssets.push({ id: asset.id, reason: "unavailable-file" });
      }
    }
    const folders = notebookFolders(snapshot.notebooks);
    const notes = snapshot.notes;
    if (notes.some((note) => !folders.has(note.notebook_id)))
      return browserExportError(
        ctx,
        500,
        "EXPORT_NOTEBOOK_MISSING",
        "笔记所属笔记本不可用，无法完成整库导出",
      );
    const noteEntries = notes.map(({ content_markdown: _content, ...note }) => ({
      ...note,
      file: `${folders.get(note.notebook_id)}/${note.id} ${safeName(note.title)}.md`,
    }));
    const memoMonths = new Map<string, Array<{ id: string; time: string; content: string }>>();
    const memoMetadata = snapshot.memos.map(({ content_markdown, ...memo }) => {
      const parts = Object.fromEntries(
        formatter.formatToParts(memo.created_at).map(({ type, value }) => [type, value]),
      );
      const month = `${parts.year}-${parts.month}`;
      const time = `${month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
      const items = memoMonths.get(month) ?? [];
      items.push({ id: memo.id, time, content: content_markdown });
      memoMonths.set(month, items);
      return { ...memo, file: `随记/${month}.md`, index: items.length };
    });
    for (const memo of snapshot.memos) memo.content_markdown = "";
    const metadata = JSON.stringify(
      {
        format: "xiangyin-notes-library",
        version: 2,
        exportedAt: new Date().toISOString(),
        timeZone,
        notebooks: snapshot.notebooks.map((notebook) => ({
          ...notebook,
          folder: folders.get(notebook.id),
        })),
        kanban: snapshot.kanban,
        notes: noteEntries,
        memos: memoMetadata,
        missingAssets,
        assets: snapshot.assets.flatMap(({ storage_path: _storagePath, ...asset }) => {
          const name = assetNames.get(asset.id.toLowerCase());
          return name ? [{ ...asset, file: `附件/${name}` }] : [];
        }),
      },
      null,
      2,
    );
    const readme = `象映笔记整库导出\n\n笔记按笔记本分别存放，每篇为独立 Markdown 文件；回收站笔记也在所属笔记本目录中。随记按创建时间在 ${timeZone} 时区归入每月一个 Markdown 文件，同一文件中按时间排列。每条随记的原始时间和文件内顺序保存在 metadata.json。图片保存在附件目录。笔记本、看板、收藏、回收站状态及时间等信息保存在 metadata.json。正文中的本地图片路径已改为相对路径，代码中的原文保持不变。Wiki 链接和外部图片链接保持原样。\n\n此压缩包用于阅读与迁移，不是完整数据库备份，也不能直接导入象映笔记。未提交到服务的草稿不包含在内。\n`;
    const missingAssetNotice = missingAssets.length
      ? `\n有 ${missingAssets.length} 个附件缺失或无法读取。相关正文保留了原始链接，附件 ID 和原因见 metadata.json 的 missingAssets。\n`
      : "";
    const encoder = new TextEncoder();
    const entriesCount = folders.size + noteEntries.length + memoMonths.size + files.length + 2;
    const noteBody = stageContent
      ? database.query<{ content_markdown: string }, [string]>(
          "SELECT content_markdown FROM temp.export_notes WHERE id = ?",
        )
      : null;
    const memoBody = stageContent
      ? database.query<{ content_markdown: string }, [string]>(
          "SELECT content_markdown FROM temp.export_memos WHERE id = ?",
        )
      : null;
    // 只改导出快照，后续 ZIP 流直接读取预检过的正文，不再重复解析附件链接。
    const updateNotes = stageContent
      ? database.query("UPDATE temp.export_notes SET content_markdown=? WHERE id=?")
      : null;
    const updateMemos = stageContent
      ? database.query("UPDATE temp.export_memos SET content_markdown=? WHERE id=?")
      : null;
    let textBytes =
      encoder.encode(readme + missingAssetNotice).length + encoder.encode(metadata).length;
    let sliceStart = performance.now();
    for (const note of notes) {
      const body = noteBody ? noteBody.get(note.id)!.content_markdown : note.content_markdown;
      const content = portableMarkdown(body, assetNames, "../../附件");
      if (content !== body) {
        if (updateNotes) updateNotes.run(content, note.id);
        else note.content_markdown = content;
      }
      textBytes += Buffer.byteLength(content);
      if (performance.now() - sliceStart >= 8) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        sliceStart = performance.now();
      }
    }
    for (const [month, items] of memoMonths) {
      textBytes += Buffer.byteLength(`# ${month} 随记\n\n`);
      for (const [index, item] of items.entries()) {
        const body = memoBody ? memoBody.get(item.id)!.content_markdown : item.content;
        const content = portableMarkdown(body, assetNames, "../附件");
        if (content !== body) {
          if (updateMemos) updateMemos.run(content, item.id);
          else item.content = content;
        }
        textBytes += Buffer.byteLength(
          `${index ? "\n---\n\n" : ""}## ${item.time}\n\n${content}\n`,
        );
        if (performance.now() - sliceStart >= 8) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          sliceStart = performance.now();
        }
      }
    }
    const attachmentBytes = files.reduce((sum, file) => sum + file.size, 0);
    const exportSize =
      textBytes +
      attachmentBytes +
      zipOverheadBytes(
        [
          "说明.txt",
          "metadata.json",
          ...Array.from(folders.values(), (folder) => `${folder}/`),
          ...noteEntries.map((note) => note.file),
          ...Array.from(memoMonths.keys(), (month) => `随记/${month}.md`),
          ...files.map((file) => `附件/${file.name}`),
        ],
        encoder,
      );
    if (entriesCount >= ZIP32_MAX_ENTRIES || exportSize >= ZIP32_MAX_BYTES)
      return browserExportError(
        ctx,
        413,
        "EXPORT_TOO_LARGE",
        "整库内容超过 ZIP 导出大小限制，请使用数据库备份",
      );
    async function* entries(): AsyncGenerator<ZipStreamEntry> {
      yield textEntry("说明.txt", readme + missingAssetNotice);
      yield textEntry("metadata.json", metadata);
      for (const folder of folders.values()) yield textEntry(`${folder}/`, "");
      for (let index = 0; index < noteEntries.length; index++) {
        const note = notes[index]!;
        const body = noteBody ? noteBody.get(note.id)!.content_markdown : note.content_markdown;

        note.content_markdown = "";
        yield textEntry(noteEntries[index]!.file, body);
      }
      for (const [month, items] of memoMonths) {
        yield {
          name: `随记/${month}.md`,
          stream: async function* () {
            yield encoder.encode(`# ${month} 随记\n\n`);
            for (let index = 0; index < items.length; index++) {
              const item = items[index]!;
              const body = memoBody ? memoBody.get(item.id)!.content_markdown : item.content;
              yield encoder.encode(`${index ? "\n---\n\n" : ""}## ${item.time}\n\n${body}\n`);
              item.content = "";
            }
          },
        };
      }
      for (const file of files)
        yield { name: `附件/${file.name}`, stream: () => Bun.file(file.path).stream() };
    }
    const reader = createZipReadableStream(entries()).getReader();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              closeSnapshot();
              controller.close();
            } else controller.enqueue(chunk.value);
          } catch (error) {
            closeSnapshot();
            controller.error(error);
          }
        },
        async cancel(reason) {
          try {
            await reader.cancel(reason);
          } finally {
            closeSnapshot();
          }
        },
      },
      { highWaterMark: 0 },
    );
    const response = new Response(body, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="xiangyin-library-${new Date().toISOString().slice(0, 10)}.zip"`,
        "X-Xiangyin-Missing-Assets": String(missingAssets.length),
      },
    });
    handedOff = true;
    return response;
  } finally {
    if (!handedOff) closeSnapshot();
  }
}
