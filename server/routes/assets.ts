import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  all,
  first,
  type ImageAssetRow,
  json,
  jsonError,
  now,
  readBodyBytes,
  type RouteContext,
  type SqliteDatabase,
  toImageAsset,
  type UserRow,
} from "../core";
import { databasePathFromEnv, NOTE_SEARCH_REVISION_KEY } from "../db";
import {
  IMAGE_ALLOWED_MIME_TYPES,
  IMAGE_MAX_BYTES,
  extensionForMimeType,
  inspectImage,
} from "../images";

import { unreferencedAssetIds } from "../note-assets";
import { checkAssetUploadRateLimit, consumeAssetUploadBytes } from "../asset-upload-limits";
import { removeAssetFiles, retryPendingAssetDeletions } from "../asset-deletion";

export { removeAssetFiles, retryPendingAssetDeletions } from "../asset-deletion";

type RuntimeEnvironment = Record<string, string | undefined>;

export const ORPHAN_ASSET_TTL_SECONDS = 24 * 60 * 60;
export const ORPHAN_ASSET_CLEANUP_INTERVAL_SECONDS = 60 * 60;
export const IMAGE_UPLOAD_MAX_BODY_BYTES = IMAGE_MAX_BYTES + 256 * 1024;
export {
  ASSET_UPLOAD_HOURLY_MAX_BYTES,
  ASSET_UPLOAD_MAX_REQUESTS,
  ASSET_UPLOAD_WINDOW_SECONDS,
} from "../asset-upload-limits";
const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ASSET_OWNER_DIRECTORY = new RegExp(`^${UUID_PATTERN}$`, "u");
const ASSET_FILE_NAME = new RegExp(`^${UUID_PATTERN}\\.(?:jpg|png|webp|gif)$`, "u");
const TEMPORARY_ASSET_FILE_NAME = new RegExp(
  `^(${UUID_PATTERN}\\.(?:jpg|png|webp|gif))\\.uploading-${UUID_PATTERN}$`,
  "u",
);
// Per-database throttle: a module-level timestamp would let one database's sweep
// suppress another's (tests and any multi-database process would share it).
const nextOrphanAssetCleanupAt = new WeakMap<SqliteDatabase, number>();
const activeOrphanAssetCleanup = new WeakMap<SqliteDatabase, Promise<void>>();
export const exportedAssets = new Map<string, number>();

export function retainExportAssets(assetRoot: string, storagePaths: string[]) {
  const paths = [
    ...new Set(
      storagePaths
        .map((path) => assetFilePath(assetRoot, path))
        .filter((path): path is string => path !== null),
    ),
  ];
  for (const path of paths) exportedAssets.set(path, (exportedAssets.get(path) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const path of paths) {
      const count = exportedAssets.get(path) ?? 0;
      if (count <= 1) exportedAssets.delete(path);
      else exportedAssets.set(path, count - 1);
    }
    void retryPendingAssetDeletions(assetRoot).catch((error) =>
      console.warn("[assets] failed to retry deferred export deletions", error),
    );
  };
}

export function assetRootFromEnv(environment: RuntimeEnvironment = Bun.env) {
  const configured = environment.ASSETS_PATH?.trim();
  if (configured) return resolve(configured);
  const databasePath = databasePathFromEnv(environment);
  return databasePath === ":memory:"
    ? resolve("./data/attachments")
    : join(dirname(resolve(databasePath)), "attachments");
}

export function assetFilePath(assetRoot: string, storagePath: string) {
  const root = resolve(assetRoot);
  const requested = resolve(root, storagePath);
  const pathFromRoot = relative(root, requested);
  if (
    isAbsolute(pathFromRoot) ||
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${sep}`) ||
    pathFromRoot.startsWith(sep)
  )
    return null;
  return requested;
}

export function safeOriginalName(value: string) {
  const normalized = value.replace(/[\\/\0]/g, "_").trim();
  return (normalized || "image").slice(0, 200);
}

export function assetPathsForNotes(database: SqliteDatabase, userId: string, noteIds: string[]) {
  if (!noteIds.length) return [] as string[];
  return all<{ storage_path: string }>(
    database,
    "SELECT storage_path FROM image_assets WHERE user_id = ? AND note_id IN (SELECT value FROM json_each(?))",
    userId,
    JSON.stringify(noteIds),
  ).map((asset) => asset.storage_path);
}

export function assetPathsForTrash(database: SqliteDatabase, userId: string) {
  return all<{ storage_path: string }>(
    database,
    `
    SELECT storage_path
    FROM image_assets
    WHERE user_id = ? AND note_id IN (
      SELECT id FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL
    )
  `,
    userId,
    userId,
  ).map((asset) => asset.storage_path);
}

/** Sweep old filesystem-only uploads and recover interrupted uploads with a committed database row. */
export async function cleanupOrphanAssetFiles(
  database: SqliteDatabase,
  assetRoot: string,
  timestamp = now(),
) {
  let owners: Dirent[];
  try {
    owners = await readdir(resolve(assetRoot), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return;
  }

  const staleBefore = (timestamp - ORPHAN_ASSET_TTL_SECONDS) * 1000;
  const hasAsset = database.query(
    "SELECT 1 AS found FROM image_assets WHERE storage_path = ? LIMIT 1",
  );
  for (const owner of owners) {
    if (!owner.isDirectory() || !ASSET_OWNER_DIRECTORY.test(owner.name)) continue;
    const ownerPath = join(resolve(assetRoot), owner.name);
    let files: Dirent[];
    try {
      files = await readdir(ownerPath, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }

    for (const file of files) {
      if (!file.isFile()) continue;
      const temporaryMatch = TEMPORARY_ASSET_FILE_NAME.exec(file.name);
      if (!temporaryMatch && !ASSET_FILE_NAME.test(file.name)) continue;
      const filePath = join(ownerPath, file.name);
      if (exportedAssets.has(filePath)) continue;
      let details: Awaited<ReturnType<typeof lstat>>;
      try {
        details = await lstat(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (!details.isFile() || details.mtimeMs > staleBefore) continue;

      const storagePath = `${owner.name}/${temporaryMatch?.[1] ?? file.name}`;
      const registered = Boolean(hasAsset.get(storagePath));
      if (temporaryMatch && registered) {
        const finalPath = join(ownerPath, temporaryMatch[1]);
        if (await Bun.file(finalPath).exists()) {
          await unlink(filePath).catch((error) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          });
        } else {
          await rename(filePath, finalPath).catch((error) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          });
        }
      } else if (!registered) {
        await unlink(filePath).catch((error) => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        });
      }
    }
  }
}

export function cleanupOrphanAssets(
  database: SqliteDatabase,
  assetRoot: string,
  timestamp = now(),
) {
  const active = activeOrphanAssetCleanup.get(database);
  if (active) return active;
  if (timestamp < (nextOrphanAssetCleanupAt.get(database) ?? 0)) return Promise.resolve();
  nextOrphanAssetCleanupAt.set(database, timestamp + ORPHAN_ASSET_CLEANUP_INTERVAL_SECONDS);
  const cleanup = runOrphanAssetCleanup(database, assetRoot, timestamp).finally(() => {
    if (activeOrphanAssetCleanup.get(database) === cleanup)
      activeOrphanAssetCleanup.delete(database);
  });
  activeOrphanAssetCleanup.set(database, cleanup);
  return cleanup;
}

export async function waitForOrphanAssetCleanup(database: SqliteDatabase) {
  await activeOrphanAssetCleanup.get(database);
}

async function runOrphanAssetCleanup(
  database: SqliteDatabase,
  assetRoot: string,
  timestamp: number,
) {
  // Pending markers represent file deletes that outlived their database rows.
  // Retry them even when this sweep finds no stale rows to delete.
  await retryPendingAssetDeletions(assetRoot);
  const cutoff = timestamp - ORPHAN_ASSET_TTL_SECONDS;
  const revision = () =>
    database
      .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key=?")
      .get(NOTE_SEARCH_REVISION_KEY)!.value;
  const startRevision = revision();
  const stale: string[] = [];
  const owners = database
    .query<{ user_id: string }, [number]>(
      "SELECT DISTINCT user_id FROM image_assets WHERE note_id IS NULL AND COALESCE(orphaned_at,created_at)<=?",
    )
    .all(cutoff);
  for (const { user_id } of owners) {
    const unused = await unreferencedAssetIds(database, user_id, cutoff);
    for (const id of unused) {
      stale.push(id);
      if (stale.length === 100) break;
    }
    if (stale.length === 100) break;
  }
  if (stale.length) {
    const paths = database
      .transaction(() => {
        // 扫描期间有笔记变化时留到下次清理，重新挂载的附件也不能删除。
        if (startRevision !== revision()) return [];
        return database
          .query<{ storage_path: string }, [number, string]>(
            "DELETE FROM image_assets WHERE note_id IS NULL AND COALESCE(orphaned_at,created_at)<=? AND id IN (SELECT value FROM json_each(?)) RETURNING storage_path",
          )
          .all(cutoff, JSON.stringify(stale))
          .map((row) => row.storage_path);
      })
      .immediate();
    await removeAssetFiles(assetRoot, paths);
  }
  await cleanupOrphanAssetFiles(database, assetRoot, timestamp);
}

export async function uploadImageAsset(
  request: Request,
  database: SqliteDatabase,
  user: UserRow,
  assetRoot: string,
) {
  const uploadedFile = await readImageUploadFile(request);
  if (!uploadedFile.ok) return uploadedFile.response;
  const { file: entry } = uploadedFile;

  const bytes = new Uint8Array(await entry.arrayBuffer());
  const inspection = inspectImage(bytes);
  if (!inspection || !IMAGE_ALLOWED_MIME_TYPES.has(inspection.mimeType))
    return jsonError(415, "UNSUPPORTED_IMAGE", "只支持 JPEG、PNG、WebP 和 GIF 图片");
  const overBytes = consumeAssetUploadBytes(database, user.id, bytes.byteLength);
  if (overBytes)
    return jsonError(429, "TOO_MANY_ASSET_UPLOADS", "图片上传体积超过每小时上限，请稍后再试", {
      "Retry-After": String(overBytes.retryAfter),
    });

  const id = crypto.randomUUID();
  const storagePath = `${user.id}/${id}${extensionForMimeType(inspection.mimeType)}`;
  const filePath = assetFilePath(assetRoot, storagePath);
  if (!filePath) return jsonError(500, "ASSET_STORAGE_ERROR", "图片存储路径无效");
  await mkdir(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.uploading-${crypto.randomUUID()}`;
  try {
    await Bun.write(temporaryPath, bytes);
    await rename(temporaryPath, filePath);
    database
      .query(
        "INSERT INTO image_assets (id, user_id, storage_path, original_name, mime_type, byte_size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        user.id,
        storagePath,
        safeOriginalName(entry.name),
        inspection.mimeType,
        bytes.byteLength,
        inspection.width,
        inspection.height,
        now(),
      );
  } catch (error) {
    await Bun.file(temporaryPath)
      .unlink()
      .catch(() => undefined);
    await Bun.file(filePath)
      .unlink()
      .catch(() => undefined);
    throw error;
  }

  const asset = first<ImageAssetRow>(
    database,
    "SELECT id, user_id, note_id, storage_path, original_name, mime_type, byte_size, width, height, document_order, created_at FROM image_assets WHERE id = ? AND user_id = ?",
    id,
    user.id,
  );
  return asset
    ? json({ asset: toImageAsset(asset) }, 201)
    : jsonError(500, "ASSET_STORAGE_ERROR", "图片保存失败");
}

async function readImageUploadFile(
  request: Request,
): Promise<{ ok: true; file: File } | { ok: false; response: Response }> {
  const body = await readBodyBytes(request, IMAGE_UPLOAD_MAX_BODY_BYTES);
  if (!body.ok) {
    return {
      ok: false,
      response:
        body.reason === "too-large"
          ? jsonError(413, "IMAGE_TOO_LARGE", "图片超过 25 MiB 大小限制")
          : jsonError(400, "INVALID_IMAGE_UPLOAD", "图片上传数据无效"),
    };
  }

  let formData: FormData;
  try {
    const formHeaders = new Headers();
    const contentType = request.headers.get("Content-Type");
    if (contentType) formHeaders.set("Content-Type", contentType);
    formData = await new Request(request.url, {
      method: request.method,
      headers: formHeaders,
      body: body.bytes.buffer as ArrayBuffer,
    }).formData();
  } catch {
    return { ok: false, response: jsonError(400, "INVALID_IMAGE_UPLOAD", "图片上传数据无效") };
  }

  const entry = formData.get("file");
  if (!(entry instanceof File))
    return { ok: false, response: jsonError(400, "INVALID_IMAGE_UPLOAD", "请选择图片文件") };
  if (entry.size <= 0 || entry.size > IMAGE_MAX_BYTES)
    return { ok: false, response: jsonError(413, "IMAGE_TOO_LARGE", "图片超过 25 MiB 大小限制") };
  return { ok: true, file: entry };
}

export async function serveImageAsset(
  request: Request,
  database: SqliteDatabase,
  userId: string,
  assetId: string,
  assetRoot: string,
) {
  const asset = first<ImageAssetRow>(
    database,
    "SELECT id, user_id, note_id, storage_path, original_name, mime_type, byte_size, width, height, document_order, created_at FROM image_assets WHERE id = ? AND user_id = ?",
    assetId.toLowerCase(),
    userId,
  );
  if (!asset) return jsonError(404, "ASSET_NOT_FOUND", "图片不存在");
  const filePath = assetFilePath(assetRoot, asset.storage_path);
  if (!filePath) return jsonError(404, "ASSET_NOT_FOUND", "图片不存在");
  const file = Bun.file(filePath);
  if (!(await file.exists())) return jsonError(404, "ASSET_NOT_FOUND", "图片不存在");
  const headers = new Headers({
    "Content-Type": asset.mime_type,
    // Use the real file size so a truncated or externally modified file cannot hang the response.
    "Content-Length": String(file.size),
    "Content-Disposition": "inline",
    // The URL is stable across sessions, so a browser cache could otherwise
    // serve an image from the previous account after the user switches accounts.
    "Cache-Control": "private, no-store",
  });
  return new Response(request.method === "HEAD" ? null : file, { headers });
}

export async function handleAssetsRoute(
  ctx: RouteContext,
  user: UserRow,
  assetRoot: string,
): Promise<Response | null> {
  const { request, method, segments, options } = ctx;
  const { database } = options;
  const resource = segments[0] ?? "";
  const id = segments[1] ?? "";
  const subresource = segments[2] ?? "";

  if (resource !== "assets") return null;

  if (!id && method === "POST") {
    const limited = checkAssetUploadRateLimit(database, user);
    if (limited) return limited;
    return await uploadImageAsset(request, database, user, assetRoot);
  }

  if (id && !subresource && (method === "GET" || method === "HEAD")) {
    return await serveImageAsset(request, database, user.id, id, assetRoot);
  }

  return null;
}
