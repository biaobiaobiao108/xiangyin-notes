import { extractTags, normalizeTag } from "../shared/tags";
import type { Note, NoteSummary } from "../shared/types";
import { formatPreview, NOTE_PREVIEW_SCAN_LIMIT } from "./note-preview";
import { thumbnailFromNoteRow } from "./note-assets";
import type { NoteRow } from "./core";
import { all, escapeLikePattern, first } from "./sql";
import type { SqliteDatabase } from "./db";

export const NOTE_SELECT = `
  n.id, n.title, n.content_markdown, n.notebook_id, b.name AS notebook_name,
  b.color AS notebook_color, n.is_favorite, n.deleted_at, n.version, n.created_at, n.updated_at,
  a.id AS thumbnail_asset_id, a.storage_path AS thumbnail_storage_path,
  a.original_name AS thumbnail_original_name, a.mime_type AS thumbnail_mime_type,
  a.byte_size AS thumbnail_byte_size, a.width AS thumbnail_width,
  a.height AS thumbnail_height, a.created_at AS thumbnail_created_at
`;

export const NOTE_LIST_SELECT = `
  n.id, n.title, substr(n.content_markdown, 1, ${NOTE_PREVIEW_SCAN_LIMIT}) AS content_markdown, n.notebook_id, b.name AS notebook_name,
  b.color AS notebook_color, n.is_favorite, n.deleted_at, n.version, n.created_at, n.updated_at,
  COALESCE((SELECT json_group_array(tag) FROM (SELECT tag FROM note_tags WHERE note_id = n.id ORDER BY position)), '[]') AS tags_json,
  a.id AS thumbnail_asset_id, a.storage_path AS thumbnail_storage_path,
  a.original_name AS thumbnail_original_name, a.mime_type AS thumbnail_mime_type,
  a.byte_size AS thumbnail_byte_size, a.width AS thumbnail_width,
  a.height AS thumbnail_height, a.created_at AS thumbnail_created_at
`;

export const NOTE_DETAIL_JOINS = `
  JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
  LEFT JOIN image_assets a ON a.note_id = n.id AND a.user_id = n.user_id AND a.document_order = 0
`;

export const NOTE_FROM = `notes n ${NOTE_DETAIL_JOINS}`;

export function toNote(row: NoteRow, explicitTags?: string[]): NoteSummary {
  return {
    id: row.id,
    notebookId: row.notebook_id,
    notebookName: row.notebook_name,
    title: row.title,
    preview: formatPreview(row.content_markdown),
    tags: explicitTags ?? extractTags(row.content_markdown),
    thumbnail: thumbnailFromNoteRow(row),
    isFavorite: Boolean(row.is_favorite),
    deletedAt: row.deleted_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toFullNote(row: NoteRow): Note {
  return { ...toNote(row), contentMarkdown: row.content_markdown };
}

export function parseIndexedTags(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

export function syncNoteTags(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  contentMarkdown: string,
) {
  const seen = new Set<string>();
  const tags: Array<{ normalized: string; tag: string }> = [];
  for (const tag of extractTags(contentMarkdown)) {
    const normalized = normalizeTag(tag);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push({ normalized, tag });
  }
  const existing = database
    .query(
      "SELECT tag_normalized, tag, position FROM note_tags WHERE note_id = ? AND user_id = ? ORDER BY position",
    )
    .all(noteId, userId) as Array<{ tag_normalized: string; tag: string; position: number }>;
  if (
    existing.length === tags.length &&
    tags.every(
      (tag, index) =>
        existing[index].tag_normalized === tag.normalized &&
        existing[index].tag === tag.tag &&
        existing[index].position === index,
    )
  )
    return;
  database.query("DELETE FROM note_tags WHERE note_id = ? AND user_id = ?").run(noteId, userId);
  const insert = database.query(
    "INSERT INTO note_tags (note_id, user_id, tag_normalized, tag, position) VALUES (?, ?, ?, ?, ?)",
  );
  tags.forEach((tag, position) => insert.run(noteId, userId, tag.normalized, tag.tag, position));
}

export function getNote(database: SqliteDatabase, userId: string, noteId: string) {
  return first<NoteRow>(
    database,
    `
    SELECT ${NOTE_SELECT}
    FROM ${NOTE_FROM}
    WHERE n.id = ? AND n.user_id = ?
  `,
    noteId,
    userId,
  );
}

export type TitleMatchRow = {
  id: string;
  title: string;
  version: number;
  notebook_name: string;
  content_markdown: string;
  created_at: number;
  updated_at: number;
};

// Shared title lookup so the REST and MCP layers cannot drift apart.
export function findNotesByTitlePattern(
  database: SqliteDatabase,
  userId: string,
  title: string,
  includeDeleted = false,
) {
  return all<TitleMatchRow>(
    database,
    `
    SELECT n.id, n.title, n.version, b.name AS notebook_name,
      substr(n.content_markdown, 1, ${NOTE_PREVIEW_SCAN_LIMIT}) AS content_markdown,
      n.created_at, n.updated_at
    FROM notes n JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
    WHERE n.user_id = ? ${includeDeleted ? "" : "AND n.deleted_at IS NULL "}AND n.title LIKE ? ESCAPE '!'
    ORDER BY CASE WHEN n.title = ? COLLATE NOCASE THEN 0 ELSE 1 END, n.updated_at DESC, n.id DESC
    LIMIT 6
  `,
    userId,
    `%${escapeLikePattern(title)}%`,
    title,
  );
}
