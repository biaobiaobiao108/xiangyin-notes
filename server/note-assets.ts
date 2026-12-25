import {
  extractMarkdownDestinationReferences,
  type MarkdownTokens,
} from "../shared/markdown-lexer";
import { isAllowedLinkDestination } from "../shared/link-destination";
import type { ImageAssetSummary } from "../shared/types";
import type { ImageAssetRow, NoteRow, SqliteDatabase } from "./core";

export function assetUrl(id: string) {
  return `/api/assets/${encodeURIComponent(id)}`;
}

export function toImageAsset(
  row: Pick<
    ImageAssetRow,
    "id" | "original_name" | "mime_type" | "byte_size" | "width" | "height" | "created_at"
  >,
): ImageAssetSummary {
  return {
    id: row.id,
    url: assetUrl(row.id),
    originalName: row.original_name,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    width: Number(row.width),
    height: Number(row.height),
    createdAt: Number(row.created_at),
  };
}

export function thumbnailFromNoteRow(row: NoteRow): ImageAssetSummary | null {
  if (
    !row.thumbnail_asset_id ||
    !row.thumbnail_original_name ||
    !row.thumbnail_mime_type ||
    row.thumbnail_byte_size === null ||
    row.thumbnail_width === null ||
    row.thumbnail_height === null ||
    row.thumbnail_created_at === null
  )
    return null;
  return toImageAsset({
    id: row.thumbnail_asset_id,
    original_name: row.thumbnail_original_name,
    mime_type: row.thumbnail_mime_type,
    byte_size: row.thumbnail_byte_size,
    width: row.thumbnail_width,
    height: row.thumbnail_height,
    created_at: row.thumbnail_created_at,
  });
}

export class InvalidNoteAssetsError extends Error {
  constructor() {
    super("invalid-note-assets");
  }
}

export const ASSET_REFERENCE_PATTERN =
  /^\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?=[?#]|$)/iu;
export const PRIVATE_ASSET_SOURCE_PATTERN =
  /^\/api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?=[?#]|$)/iu;

export function rewriteMarkdownAssetDestinations(
  markdown: string,
  replacement: (assetId: string) => string | undefined,
) {
  const candidates = /\\?\/api\\?\/assets\\?\/([0-9a-f-]{36})(?![0-9a-z-])/giu;
  const edits = new Map<string, { start: number; end: number; value: string }>();
  const prefix = crypto.randomUUID().slice(0, 24);
  const markedSource = markdown.replace(candidates, (raw, id: string, start: number) => {
    const value = replacement(id.toLowerCase());
    if (value === undefined) return raw;
    // Keep the Markdown syntax and vary just the UUID so the lexer identifies
    // the exact occurrence used as a destination, even when the same URL is prose.
    const marker = prefix + edits.size.toString(16).padStart(12, "0");
    // 图片 URL 后的 ?w=&h= 是应用内显示尺寸，导出为本地相对路径后必须去掉，
    // 否则解压出的文件路径对不上。查询串以空白或 Markdown 分隔符结尾。
    let end = start + raw.length;
    if (markdown[end] === "?" || markdown[end] === "#") {
      while (end < markdown.length && !/[\s)\">]/.test(markdown[end]!)) end++;
    }
    edits.set(marker, { start, end, value });
    return raw.slice(0, -36) + marker;
  });
  if (!edits.size) return markdown;

  const destinations = new Set<string>();
  for (const { destination } of extractMarkdownDestinationReferences(markedSource, true)) {
    const id = ASSET_REFERENCE_PATTERN.exec(destination)?.[1]?.toLowerCase();
    if (id && edits.has(id)) destinations.add(id);
  }
  if (!destinations.size) return markdown;

  const parts: string[] = [];
  let offset = 0;
  for (const [marker, { start, end, value }] of edits) {
    if (!destinations.has(marker)) continue;
    parts.push(markdown.slice(offset, start), value);
    offset = end;
  }
  return parts.join("") + markdown.slice(offset);
}

export function extractNoteAssetReferences(markdown: string, parsedTokens?: MarkdownTokens) {
  const imageSources: string[] = [];
  const linkDestinations: string[] = [];
  const assetIds = new Set<string>();
  const imageAssetIds = new Set<string>();

  for (const reference of extractMarkdownDestinationReferences(markdown, false, parsedTokens)) {
    if (reference.type === "image") imageSources.push(reference.destination);
    else linkDestinations.push(reference.destination);
    const id = ASSET_REFERENCE_PATTERN.exec(reference.destination)?.[1]?.toLowerCase();
    if (id) {
      assetIds.add(id);
      if (reference.type === "image") imageAssetIds.add(id);
    }
  }

  return {
    imageSources,
    linkDestinations,
    assetIds: [...assetIds],
    imageAssetIds: [...imageAssetIds],
  };
}

export type NoteAssetReferences = ReturnType<typeof extractNoteAssetReferences>;

export function noteImageSources(markdown: string) {
  return extractNoteAssetReferences(markdown).imageSources;
}

export function noteAssetIds(markdown: string) {
  if (!/\/api\\?\/assets\\?\//iu.test(markdown)) return [];
  return extractNoteAssetReferences(markdown).assetIds;
}

export function referencedAssetIds(rows: Iterable<{ content_markdown: string }>) {
  const ids = new Set<string>();
  for (const { content_markdown } of rows) {
    for (const id of noteAssetIds(content_markdown)) ids.add(id);
  }
  return ids;
}

export async function unreferencedAssetIds(
  database: SqliteDatabase,
  userId: string,
  cutoff: number,
) {
  const candidates = database
    .query<{ id: string }, [string, number]>(
      "SELECT id FROM image_assets WHERE user_id=? AND note_id IS NULL AND COALESCE(orphaned_at,created_at)<=?",
    )
    .all(userId, cutoff);
  const pending = new Map(candidates.map(({ id }) => [id.toLowerCase(), id]));
  // 旧库可能只有正文引用。逐页读取，且不跨 await 持有 SQLite 游标或写锁。
  const page = database.query<{ id: string; content_markdown: string }, [string, string]>(
    "SELECT id,content_markdown FROM notes INDEXED BY sqlite_autoindex_notes_1 WHERE user_id=? AND id>? ORDER BY id LIMIT 16",
  );
  let cursor = "",
    start = performance.now();
  while (pending.size) {
    const rows = page.all(userId, cursor);
    if (!rows.length) break;
    for (const row of rows) {
      for (const id of noteAssetIds(row.content_markdown)) pending.delete(id);
      cursor = row.id;
      if (performance.now() - start >= 8) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        start = performance.now();
      }
    }
  }
  return pending.values();
}

export function validNoteImageSource(source: string) {
  if (PRIVATE_ASSET_SOURCE_PATTERN.test(source)) return true;
  try {
    const url = new URL(source);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function validNoteLinkDestination(destination: string) {
  return isAllowedLinkDestination(destination);
}

export type NoteContentIssue = "unsupported-image" | "unsupported-link" | "missing-asset";

export function noteContentIssue(
  database: SqliteDatabase,
  userId: string,
  noteId: string | null,
  references: NoteAssetReferences,
): NoteContentIssue | null {
  if (references.imageSources.some((source) => !validNoteImageSource(source)))
    return "unsupported-image";
  if (references.linkDestinations.some((destination) => !validNoteLinkDestination(destination)))
    return "unsupported-link";
  const ids = references.assetIds;
  if (!ids.length) return null;
  const assets = database
    .query(
      `SELECT id, note_id FROM image_assets WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
    )
    .all(userId, ...ids) as Array<Pick<ImageAssetRow, "id" | "note_id">>;
  const assetsById = new Map(assets.map((asset) => [asset.id.toLowerCase(), asset]));
  if (
    assets.length !== ids.length ||
    !ids.every((id) => {
      const asset = assetsById.get(id);
      return Boolean(asset) && (asset?.note_id === null || asset?.note_id === noteId);
    })
  )
    return "missing-asset";
  return null;
}

export function syncNoteAssetReferences(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  references: NoteAssetReferences,
) {
  const ids = references.assetIds;
  const imageDocumentOrder = new Map(references.imageAssetIds.map((id, index) => [id, index]));
  const referenced = new Set(ids);
  const currentAssets = database
    .query(
      "SELECT id, document_order FROM image_assets INDEXED BY idx_image_assets_note_order WHERE note_id = ? AND user_id = ?",
    )
    .all(noteId, userId) as Array<{ id: string; document_order: number | null }>;
  if (
    currentAssets.length === ids.length &&
    currentAssets.every(
      (asset) =>
        referenced.has(asset.id.toLowerCase()) &&
        asset.document_order === (imageDocumentOrder.get(asset.id.toLowerCase()) ?? null),
    )
  )
    return true;
  const detachedAssetCondition = ids.length
    ? `id NOT IN (${ids.map(() => "?").join(",")})`
    : "1 = 1";
  database
    .query(
      `
    UPDATE image_assets INDEXED BY idx_image_assets_note_order
    SET note_id = NULL, document_order = NULL, orphaned_at = ?
    WHERE note_id = ?
      AND user_id = ?
      AND ${detachedAssetCondition}
  `,
    )
    .run(Math.floor(Date.now() / 1000), noteId, userId, ...ids);
  const assets = ids.length
    ? (database
        .query(
          `SELECT id, user_id, note_id, storage_path, original_name, mime_type, byte_size, width, height, document_order, created_at FROM image_assets WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(userId, ...ids) as ImageAssetRow[])
    : [];
  const assetsById = new Map(assets.map((asset) => [asset.id.toLowerCase(), asset]));
  if (
    assets.length !== ids.length ||
    ids.some((id) => {
      const asset = assetsById.get(id);
      return !asset || (asset.note_id !== null && asset.note_id !== noteId);
    })
  ) {
    return false;
  }

  database
    .query(
      "UPDATE image_assets INDEXED BY idx_image_assets_note_order SET document_order = NULL WHERE note_id = ? AND user_id = ?",
    )
    .run(noteId, userId);
  for (const id of ids) {
    database
      .query(
        "UPDATE image_assets SET note_id = ?, document_order = ?, orphaned_at = NULL WHERE id = ? AND user_id = ?",
      )
      .run(noteId, imageDocumentOrder.get(id) ?? null, id, userId);
  }
  return true;
}
