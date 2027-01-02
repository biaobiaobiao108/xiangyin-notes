import { SQLiteError } from "bun:sqlite";
import { NOTE_ID_PATTERN, normalizeNoteId } from "../shared/note-id";
import {
  first,
  getNote,
  InvalidNoteAssetsError,
  NOTE_CONTENT_MAX_LENGTH,
  normalizeNoteTitle,
  now,
  validText,
  type NoteRow,
  type SqliteDatabase,
} from "./core";
import { insertKanbanCard, isValidKanbanStatus } from "./kanban";
import { extractNoteAssetReferences, noteContentIssue } from "./note-assets";
import { operationError } from "./operation-error";
import { createNote, prepareNoteContent, updateNoteInTransaction } from "./routes/note-mutations";
import { lexXiangyingMarkdown } from "../shared/markdown-lexer";

export type NewNoteInput = {
  id?: unknown;
  title?: unknown;
  contentMarkdown?: unknown;
  notebookId?: unknown;
  kanbanStatus?: unknown;
};

export type NotePatch = {
  version?: unknown;
  title?: unknown;
  contentMarkdown?: unknown;
  notebookId?: unknown;
  isFavorite?: unknown;
  deleted?: unknown;
};

function isPrimaryKeyConflict(error: unknown) {
  return error instanceof SQLiteError && error.code === "SQLITE_CONSTRAINT_PRIMARYKEY";
}

function isForeignKeyConflict(error: unknown) {
  return error instanceof SQLiteError && error.code === "SQLITE_CONSTRAINT_FOREIGNKEY";
}

function versionConflict(current: NoteRow | null) {
  return operationError("VERSION_CONFLICT", "这篇笔记已在别处更新", { current });
}

export function createNoteEntry(database: SqliteDatabase, userId: string, payload: NewNoteInput) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return operationError("INVALID_NOTE", "笔记创建参数无效");
  if (payload.notebookId !== undefined && typeof payload.notebookId !== "string")
    return operationError("INVALID_NOTE", "笔记本 ID 格式无效");
  const rawTitle = payload.title === undefined ? "未命名笔记" : payload.title;
  const contentMarkdown = payload.contentMarkdown === undefined ? "" : payload.contentMarkdown;
  if (typeof rawTitle !== "string" || typeof contentMarkdown !== "string")
    return operationError("INVALID_NOTE", "笔记标题或正文格式无效");
  if (!validText(rawTitle, 200) || !validText(contentMarkdown, NOTE_CONTENT_MAX_LENGTH))
    return operationError("NOTE_TOO_LARGE", "笔记标题或正文超出长度限制");
  const title = normalizeNoteTitle(rawTitle);
  const kanbanStatus = payload.kanbanStatus;
  if (kanbanStatus !== undefined && !isValidKanbanStatus(kanbanStatus))
    return operationError("INVALID_ARGUMENT", "看板状态无效");
  const notebookId =
    payload.notebookId !== undefined
      ? payload.notebookId
      : first<{ id: string }>(
          database,
          "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1 LIMIT 1",
          userId,
        )?.id;
  if (!notebookId) return operationError("NO_NOTEBOOK", "没有可用的收件箱");
  if (!first(database, "SELECT id FROM notebooks WHERE id = ? AND user_id = ?", notebookId, userId))
    return operationError("NOTEBOOK_NOT_FOUND", "笔记本不存在");
  const contentTokens = lexXiangyingMarkdown(contentMarkdown);
  const assetReferences = extractNoteAssetReferences(contentMarkdown, contentTokens);
  if (noteContentIssue(database, userId, null, assetReferences))
    return operationError("INVALID_ASSET", "图片引用无效、不受支持或附件当前不可用");
  const requestedId = typeof payload.id === "string" ? normalizeNoteId(payload.id) : payload.id;
  if (requestedId !== undefined) {
    if (typeof requestedId !== "string" || !NOTE_ID_PATTERN.test(requestedId)) {
      return operationError("INVALID_NOTE", "笔记 ID 必须是 UUID");
    }
    if (first(database, "SELECT 1 FROM notes WHERE id = ?", requestedId)) {
      return operationError("NOTE_EXISTS", "指定 ID 的笔记已存在");
    }
  }
  try {
    return database
      .transaction(() => {
        const noteId = createNote(
          database,
          userId,
          notebookId,
          title,
          contentMarkdown,
          requestedId,
          assetReferences,
          contentTokens,
        );
        const card =
          kanbanStatus === undefined
            ? undefined
            : insertKanbanCard(database, userId, noteId, kanbanStatus);
        if (card === null) throw new Error("New note already has a Kanban card");
        return {
          note: getNote(database, userId, noteId) ?? null,
          ...(card === undefined ? {} : { card }),
        };
      })
      .immediate();
  } catch (error) {
    if (requestedId && error instanceof SQLiteError && error.message === "retired-note-id")
      return operationError("NOTE_EXISTS", "指定 ID 的笔记已永久删除，请使用新 ID");
    if (requestedId && isPrimaryKeyConflict(error))
      return operationError("NOTE_EXISTS", "指定 ID 的笔记已存在");
    if (isForeignKeyConflict(error)) return operationError("NOTEBOOK_NOT_FOUND", "笔记本不存在");
    throw error;
  }
}

export function patchNote(
  database: SqliteDatabase,
  userId: string,
  id: string,
  payload: NotePatch,
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return operationError("INVALID_NOTE", "笔记更新参数无效");
  const current = getNote(database, userId, normalizeNoteId(id));
  if (!current) return operationError("NOTE_NOT_FOUND", "笔记不存在");
  if (
    typeof payload.version !== "number" ||
    !Number.isSafeInteger(payload.version) ||
    payload.version < 1
  )
    return operationError("VERSION_REQUIRED", "保存笔记必须携带版本号");
  if (payload.version !== current.version) return versionConflict(current);
  if (current.deleted_at !== null) {
    const hasOtherChanges =
      payload.title !== undefined ||
      payload.contentMarkdown !== undefined ||
      payload.notebookId !== undefined ||
      payload.isFavorite !== undefined;
    const isRestoreOnly = payload.deleted === false && !hasOtherChanges;
    const isRepeatedDeleteOnly = payload.deleted === true && !hasOtherChanges;
    if (!isRestoreOnly && !isRepeatedDeleteOnly) {
      return operationError("NOTE_IN_TRASH", "回收站中的笔记只读，请先恢复笔记后再修改");
    }
  }
  const rawTitle = payload.title === undefined ? current.title : payload.title;
  const contentMarkdown =
    payload.contentMarkdown === undefined ? current.content_markdown : payload.contentMarkdown;
  const notebookId = payload.notebookId === undefined ? current.notebook_id : payload.notebookId;
  if (payload.isFavorite !== undefined && typeof payload.isFavorite !== "boolean")
    return operationError("INVALID_NOTE", "收藏状态无效");
  if (payload.deleted !== undefined && typeof payload.deleted !== "boolean")
    return operationError("INVALID_NOTE", "回收站状态无效");
  const isFavorite =
    payload.isFavorite === undefined ? current.is_favorite : payload.isFavorite ? 1 : 0;
  const isDeleted = current.deleted_at !== null;
  const deletedAt =
    payload.deleted === undefined || payload.deleted === isDeleted
      ? current.deleted_at
      : payload.deleted
        ? now()
        : null;
  if (
    typeof rawTitle !== "string" ||
    typeof contentMarkdown !== "string" ||
    typeof notebookId !== "string"
  )
    return operationError("INVALID_NOTE", "笔记标题、正文或笔记本格式无效");
  if (!validText(rawTitle, 200) || !validText(contentMarkdown, NOTE_CONTENT_MAX_LENGTH))
    return operationError("NOTE_TOO_LARGE", "笔记标题或正文超出长度限制");
  const title = normalizeNoteTitle(rawTitle);
  if (!first(database, "SELECT id FROM notebooks WHERE id = ? AND user_id = ?", notebookId, userId))
    return operationError("NOTEBOOK_NOT_FOUND", "笔记本不存在");
  const contentChanged = current.content_markdown !== contentMarkdown;
  const prepared = contentChanged ? prepareNoteContent(contentMarkdown) : undefined;
  const assetReferences = prepared?.assets;
  if (assetReferences && noteContentIssue(database, userId, current.id, assetReferences))
    return operationError("INVALID_ASSET", "图片引用无效、不受支持或附件当前不可用");
  const notebookCountsChanged =
    current.notebook_id !== notebookId || current.deleted_at !== deletedAt;
  const refreshList =
    notebookCountsChanged || current.is_favorite !== isFavorite || current.title !== title;
  if (!refreshList && !contentChanged) return { kind: "unchanged" as const, note: current };
  try {
    const result = database
      .transaction(() => {
        if (
          !updateNoteInTransaction(
            database,
            current,
            userId,
            title,
            contentMarkdown,
            notebookId,
            isFavorite,
            deletedAt,
            prepared,
          )
        )
          return versionConflict(getNote(database, userId, current.id) ?? null);
        return {
          kind: "updated" as const,
          note: getNote(database, userId, current.id) ?? null,
          change: {
            resource: notebookCountsChanged ? ("notebooks" as const) : ("notes" as const),
            ...(refreshList ? {} : { noteId: current.id }),
          },
        };
      })
      .immediate();
    return result;
  } catch (error) {
    if (error instanceof InvalidNoteAssetsError)
      return operationError("INVALID_ASSET", "图片引用无效、不受支持或附件当前不可用");
    if (isForeignKeyConflict(error)) return operationError("NOTEBOOK_NOT_FOUND", "笔记本不存在");
    throw error;
  }
}
