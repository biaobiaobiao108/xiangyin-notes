import type { McpRequestContext } from "@modelcontextprotocol/server";
import {
  first,
  all,
  formatPreview,
  type ServerOptions,
  type SqliteDatabase,
  type UserRow,
  toNote,
  toFullNote,
  NOTE_BODY_MAX_BYTES,
  NOTEBOOK_BODY_MAX_BYTES,
  type NoteRow,
} from "./core";
import {
  createNotebook,
  getNotebook,
  toNotebook,
  updateNotebook,
  type NotebookInput,
} from "./notebooks";
import { readNote } from "./note-query";
import { createNoteEntry, patchNote, type NewNoteInput } from "./note-write";
import { operationError } from "./operation-error";
import { publishWorkspaceChange } from "./realtime";
import { extractTags, findTrailingTagFooterStart, removeTagsFromMarkdown } from "../shared/tags";
import { countMarkdownStats } from "../shared/markdown-stats";
import { appendMarkdownTags, normalizeMcpError } from "./mcp-response";

// Serialize MCP saves that check for an existing title before creating a note.
const saveLocks = new WeakMap<SqliteDatabase, Promise<void>>();
export async function withSaveLock<T>(database: SqliteDatabase, operation: () => T): Promise<T> {
  const previous = saveLocks.get(database) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  saveLocks.set(database, current);
  await previous;
  try {
    return operation();
  } finally {
    release();
    if (saveLocks.get(database) === current) saveLocks.delete(database);
  }
}

function asUser(value: unknown): UserRow | null {
  if (!value || typeof value !== "object") return null;
  const user = value as Partial<UserRow>;
  return typeof user.id === "string" && typeof user.username === "string"
    ? { id: user.id, username: user.username }
    : null;
}

function mcpNote(note: NoteRow, includeContent: boolean, includeStats = true) {
  if (includeContent) return toFullNote(note);
  const summary = toNote(note);
  return includeStats ? { ...summary, ...countMarkdownStats(note.content_markdown) } : summary;
}

export function readMcpNote(options: ServerOptions, user: UserRow, noteId: string) {
  const result = readNote(options.database, user.id, noteId);
  return "error" in result ? result : { note: toFullNote(result.note) };
}

export function readMcpNoteSummary(options: ServerOptions, user: UserRow, noteId: string) {
  const result = readNote(options.database, user.id, noteId);
  return "error" in result ? result : { note: mcpNote(result.note, false) };
}

function notePayloadTooLarge(payload: object) {
  // Keep the byte limit on the final note after tools have composed or retagged it.
  return Buffer.byteLength(JSON.stringify(payload)) > NOTE_BODY_MAX_BYTES;
}

export function createMcpNote(
  options: ServerOptions,
  user: UserRow,
  payload: NewNoteInput,
  includeContent: boolean,
) {
  if (notePayloadTooLarge(payload)) return operationError("NOTE_TOO_LARGE", "笔记正文超过大小限制");
  const result = createNoteEntry(options.database, user.id, payload);
  if ("error" in result) return result;
  publishWorkspaceChange(options, user.id, { resource: "notebooks" });
  return { ...result, note: result.note ? mcpNote(result.note, includeContent) : null };
}

export function saveMcpNotebook(
  options: ServerOptions,
  user: UserRow,
  payload: NotebookInput,
  notebookId?: string,
) {
  // An unbounded color argument can exceed the notebook metadata limit.
  if (Buffer.byteLength(JSON.stringify(payload)) > NOTEBOOK_BODY_MAX_BYTES)
    return operationError("PAYLOAD_TOO_LARGE", "请求体超过大小限制");
  const result = notebookId
    ? updateNotebook(options.database, user.id, notebookId, payload)
    : createNotebook(options.database, user.id, payload);
  if (!("error" in result)) publishWorkspaceChange(options, user.id, { resource: "notebooks" });
  return result;
}

export function appendToMarkdown(markdown: string, addition: string) {
  const footerStart = findTrailingTagFooterStart(markdown);
  if (footerStart === null) return `${markdown}${addition}`;

  const prefix = markdown.slice(0, footerStart);
  const footer = markdown.slice(footerStart);
  const inserted = `${prefix}${addition}`;
  if (/(?:\r\n|\n|\r)$/u.test(inserted)) return `${inserted}${footer}`;

  const lineBreak = markdown.match(/\r\n|\n|\r/u)?.[0] ?? "\n";
  return `${inserted}${lineBreak}${footer}`;
}

export type NoteUpdateInput = {
  noteId: string;
  version?: number;
  currentNote?: Pick<NoteRow, "version" | "content_markdown">;
  title?: string;
  contentMarkdown?: string;
  notebookId?: string;
  isFavorite?: boolean;
  deleted?: boolean;
  tags?: string[];
  removeTags?: string[];
  replaceTags?: string[];
  includeContent?: boolean;
  includeStats?: boolean;
};

export function updateMcpNote(
  options: ServerOptions,
  user: UserRow,
  input: NoteUpdateInput,
): { note: ReturnType<typeof mcpNote> | null } | { error: Record<string, unknown> } {
  let contentMarkdown = input.contentMarkdown;
  let version = input.version;
  const changesTags =
    input.replaceTags !== undefined || input.tags?.length || input.removeTags?.length;
  if (version === undefined || changesTags) {
    let current = input.currentNote;
    if (!current) {
      const result = readNote(options.database, user.id, input.noteId);
      if ("error" in result) return result;
      current = result.note;
    }
    version ??= current.version;
    if (changesTags) {
      contentMarkdown ??= current.content_markdown;
      const tagsToRemove =
        input.replaceTags === undefined
          ? (input.removeTags ?? [])
          : [...extractTags(contentMarkdown), ...(input.removeTags ?? [])];
      contentMarkdown = removeTagsFromMarkdown(contentMarkdown, tagsToRemove);
      contentMarkdown = appendMarkdownTags(contentMarkdown, input.replaceTags ?? input.tags ?? []);
    }
  }
  const payload = {
    version,
    title: input.title,
    contentMarkdown,
    notebookId: input.notebookId,
    isFavorite: input.isFavorite,
    deleted: input.deleted,
  };
  if (notePayloadTooLarge(payload)) return operationError("NOTE_TOO_LARGE", "笔记正文超过大小限制");
  const result = patchNote(options.database, user.id, input.noteId, payload);
  if ("error" in result) {
    const error = result.error;
    if (error.code === "VERSION_CONFLICT")
      return operationError(error.code, error.message, {
        current: error.current ? toFullNote(error.current) : null,
      });
    return { error };
  }
  if (result.kind === "updated") publishWorkspaceChange(options, user.id, result.change);
  return {
    note: result.note
      ? mcpNote(result.note, input.includeContent ?? false, input.includeStats)
      : null,
  };
}

export function noteByTitle(
  options: ServerOptions,
  user: UserRow,
  requestedTitle: string,
  includeDeleted = false,
  notebookId?: string,
) {
  const matches = all<{
    id: string;
    title: string;
    version: number;
    notebook_name: string;
    notebook_id: string;
    content_markdown: string;
    created_at: number;
    updated_at: number;
  }>(
    options.database,
    `
    SELECT n.id, n.title, n.version, b.name AS notebook_name, n.notebook_id, substr(n.content_markdown, 1, 4000) AS content_markdown, n.created_at, n.updated_at
    FROM notes n JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
    WHERE n.user_id = ? AND n.title = ? COLLATE NOCASE
      ${includeDeleted ? "" : "AND n.deleted_at IS NULL"}
      ${notebookId === undefined ? "" : "AND n.notebook_id = ?"}
    ORDER BY n.id LIMIT 6
  `,
    user.id,
    requestedTitle.trim(),
    ...(notebookId === undefined ? [] : [notebookId]),
  );
  if (!matches.length)
    return {
      error: {
        code: "NOT_FOUND",
        target: "note",
        message: "找不到精确标题匹配的笔记，请用 search_notes 模糊搜索",
      },
    };
  const candidates = matches.slice(0, 5).map((note) => ({
    id: note.id,
    title: note.title,
    version: note.version,
    notebookId: note.notebook_id,
    notebookName: note.notebook_name,
    preview: formatPreview(note.content_markdown),
    createdAt: note.created_at,
    updatedAt: note.updated_at,
  }));
  if (matches.length !== 1)
    return {
      error: {
        code: "AMBIGUOUS_MATCH",
        target: "title",
        message: "标题匹配到多篇笔记，请使用 noteId 指定目标",
        matchCount: matches.length,
        matches: candidates,
        truncated: matches.length > 5,
      },
    };
  return { noteId: matches[0].id, matches: candidates };
}

// Resolve within the authenticated user's library. Never fall back from a bad ID to a name.
export function resolveNotebook(
  options: ServerOptions,
  user: UserRow,
  selector: { notebookId?: string; notebookName?: string; createIfMissing?: boolean },
) {
  if (selector.notebookId !== undefined) {
    const row = getNotebook(options.database, user.id, selector.notebookId);
    return row
      ? { notebook: toNotebook(row), created: false }
      : { error: { code: "NOT_FOUND", target: "notebook", message: "笔记本不存在" } };
  }
  if (selector.notebookName === undefined) return {};
  const find = () => {
    const row = first<{ id: string }>(
      options.database,
      "SELECT id FROM notebooks WHERE user_id = ? AND name = ?",
      user.id,
      selector.notebookName!.trim(),
    );
    return row ? getNotebook(options.database, user.id, row.id) : null;
  };
  const row = find();
  if (row) return { notebook: toNotebook(row), created: false };
  if (selector.createIfMissing) {
    const result = saveMcpNotebook(options, user, { name: selector.notebookName });
    if (!("error" in result)) return { notebook: result.notebook, created: true };
    if (result.error.code === "NOTEBOOK_EXISTS") {
      const existing = find();
      if (existing) return { notebook: toNotebook(existing), created: false };
    }
    return { error: normalizeMcpError(result.error) };
  }
  return { error: { code: "NOT_FOUND", target: "notebook", message: "笔记本不存在" } };
}

export function mcpUser(context: McpRequestContext) {
  return asUser(context.authInfo?.extra?.user);
}
