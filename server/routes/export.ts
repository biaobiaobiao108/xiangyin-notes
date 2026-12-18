import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { extname } from "node:path";
import { normalizeNoteId } from "../../shared/note-id";
import { createZipReadableStream, type ZipStreamEntry } from "../../shared/zip";
import {
  all,
  first,
  jsonError,
  rewriteMarkdownAssetDestinations,
  type RouteContext,
  type UserRow,
} from "../core";
import { referencedAssetIds } from "../note-assets";
import { assetFilePath, assetRootFromEnv, retainExportAssets } from "./assets";
import { handleLibraryExport, truncateExportName } from "./library-export";

type ExportNoteRow = {
  title: string;
  content_markdown: string;
};

type ExportAssetRow = {
  id: string;
  storage_path: string;
  byte_size: number;
};

const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_BYTES = 0xffffffff;

function safeMarkdownFilename(title: string) {
  const safeTitle = truncateExportName(
    Array.from(
      title
        .trim()
        .replace(/[\\/:*?"<>|\0\r\n]/g, "_")
        .replace(/\.md$/iu, ""),
    ).slice(0, 100),
  ).replace(/[. ]+$/u, "");
  const baseName = safeTitle || "未命名笔记";
  const windowsReservedName = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(baseName);
  return `${windowsReservedName ? `_${baseName}` : baseName}.md`;
}

function encodeFilename(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

async function handleExportNoteZip(
  ctx: RouteContext,
  user: UserRow,
  note: ExportNoteRow,
): Promise<Response> {
  const { options } = ctx;
  const database = options.database;
  const referenced = referencedAssetIds([{ content_markdown: note.content_markdown }]);
  const assets = referenced.size
    ? all<ExportAssetRow>(
        database,
        `SELECT id, storage_path, byte_size FROM image_assets
         WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        user.id,
        JSON.stringify([...referenced]),
      )
    : [];
  const found = new Set(assets.map((asset) => asset.id.toLowerCase()));
  let missingAssets = [...referenced].filter((id) => !found.has(id)).length;

  const root = ctx.options.assetRoot ?? assetRootFromEnv(options.environment);
  const releaseAssets = retainExportAssets(
    root,
    assets.map((asset) => asset.storage_path),
  );
  let handedOff = false;
  try {
    const files: Array<{ name: string; path: string; size: number }> = [];
    const assetNames = new Map<string, string>();
    for (const asset of assets) {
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
        missingAssets++;
      }
    }

    const markdown = assetNames.size
      ? rewriteMarkdownAssetDestinations(note.content_markdown, (id) => {
          const name = assetNames.get(id);
          return name ? `附件/${name}` : undefined;
        })
      : note.content_markdown;
    const markdownName = safeMarkdownFilename(note.title);
    const encoder = new TextEncoder();
    const markdownBytes = encoder.encode(markdown).length;
    const entryNames = [markdownName, ...files.map((file) => `附件/${file.name}`)];
    const overhead = entryNames.reduce(
      (total, name) => total + 30 + encoder.encode(name).length * 2 + 16 + 46,
      22,
    );
    const exportSize = markdownBytes + files.reduce((sum, file) => sum + file.size, 0) + overhead;
    if (entryNames.length >= ZIP32_MAX_ENTRIES || exportSize >= ZIP32_MAX_BYTES) {
      return jsonError(413, "EXPORT_TOO_LARGE", "笔记附件过大，无法导出为 ZIP");
    }

    async function* entries(): AsyncGenerator<ZipStreamEntry> {
      yield {
        name: markdownName,
        stream: async function* () {
          yield encoder.encode(markdown);
        },
      };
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
              releaseAssets();
              controller.close();
            } else controller.enqueue(chunk.value);
          } catch (error) {
            releaseAssets();
            controller.error(error);
          }
        },
        async cancel(reason) {
          try {
            await reader.cancel(reason);
          } finally {
            releaseAssets();
          }
        },
      },
      { highWaterMark: 0 },
    );
    const zipName = `${markdownName.slice(0, -3)}.zip`;
    handedOff = true;
    return new Response(body, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="note.zip"; filename*=UTF-8''${encodeFilename(zipName)}`,
        "Cache-Control": "no-store",
        "X-Xiangyin-Missing-Assets": String(missingAssets),
      },
    });
  } finally {
    if (!handedOff) releaseAssets();
  }
}

export function handleExportRoute(
  ctx: RouteContext,
  user: UserRow,
): Response | null | Promise<Response> {
  const { url, method, segments, options } = ctx;
  if (url.pathname === "/api/export/library") {
    if (method === "GET" || method === "HEAD") return handleLibraryExport(ctx, user);
    return jsonError(405, "METHOD_NOT_ALLOWED", "整库导出只支持 GET 或 HEAD", {
      Allow: "GET, HEAD",
    });
  }
  if (
    method !== "GET" ||
    url.pathname.endsWith("/") ||
    segments.length !== 3 ||
    segments[0] !== "notes" ||
    segments[2] !== "export"
  )
    return null;

  const noteId = normalizeNoteId(segments[1]);
  const note = first<ExportNoteRow>(
    options.database,
    "SELECT title, content_markdown FROM notes WHERE id = ? AND user_id = ?",
    noteId,
    user.id,
  );
  if (!note) return jsonError(404, "NOTE_NOT_FOUND", "笔记不存在");
  const format = url.searchParams.get("format");
  if (format !== null && format !== "zip")
    return jsonError(400, "INVALID_ARGUMENT", "导出格式无效");
  if (format === "zip") return handleExportNoteZip(ctx, user, note);

  const filename = safeMarkdownFilename(note.title);
  const headers = new Headers({
    "Content-Type": "text/markdown; charset=utf-8",
    "Content-Disposition": `attachment; filename="note.md"; filename*=UTF-8''${encodeFilename(filename)}`,
    "Cache-Control": "no-store",
  });
  return new Response(note.content_markdown, { headers });
}
