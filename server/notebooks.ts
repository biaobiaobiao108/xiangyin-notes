import type { Notebook } from "../shared/types";
import { SQLiteError } from "bun:sqlite";
import { all, first, now, type SqliteDatabase, validText } from "./core";
import { operationError } from "./operation-error";
import { syncNoteTasks } from "./routes/note-mutations";

type NotebookRowWithCount = {
  id: string;
  user_id: string;
  name: string;
  color: string;
  icon: string;
  is_system: number;
  updated_at: number;
  count: number;
  total_count: number;
};

export const VALID_NOTEBOOK_ICONS = [
  "folder",
  "book",
  "bookmark",
  "file-text",
  "tag",
  "star",
  "heart",
  "sparkles",
  "lightbulb",
  "compass",
  "code",
  "terminal",
  "briefcase",
  "graduation-cap",
  "palette",
  "smile",
] as const;

export function validNotebookIcon(value: unknown): value is string {
  return typeof value === "string" && (VALID_NOTEBOOK_ICONS as readonly string[]).includes(value);
}

export function validColor(value: unknown) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function isNotebookNameConflict(error: unknown): error is SQLiteError {
  return error instanceof SQLiteError && error.code === "SQLITE_CONSTRAINT_UNIQUE";
}

export function toNotebook(row: NotebookRowWithCount): Notebook {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    icon: row.icon,
    isSystem: Boolean(row.is_system),
    count: Number(row.count),
    totalCount: Number(row.total_count),
    updatedAt: row.updated_at,
  };
}

export function getNotebook(database: SqliteDatabase, userId: string, notebookId: string) {
  return first<NotebookRowWithCount>(
    database,
    `
    SELECT b.id, b.name, b.color, b.icon, b.is_system, b.updated_at,
      (SELECT COUNT(*) FROM notes n WHERE n.notebook_id = b.id AND n.user_id = b.user_id AND n.deleted_at IS NULL) AS count,
      (SELECT COUNT(*) FROM notes n WHERE n.notebook_id = b.id AND n.user_id = b.user_id) AS total_count
    FROM notebooks b WHERE b.id = ? AND b.user_id = ?
  `,
    notebookId,
    userId,
  );
}

export type NotebookInput = {
  name?: unknown;
  color?: unknown;
  icon?: unknown;
  expectedUpdatedAt?: unknown;
};

export type NotebookDeleteInput = {
  expectedNoteCount?: unknown;
  trackedNoteIds?: unknown;
};

export function listNotebooks(database: SqliteDatabase, userId: string) {
  const rows = all<NotebookRowWithCount>(
    database,
    `
      SELECT b.id, b.name, b.color, b.icon, b.is_system, b.updated_at,
        (SELECT COUNT(*) FROM notes n WHERE n.notebook_id = b.id AND n.user_id = b.user_id AND n.deleted_at IS NULL) AS count,
        (SELECT COUNT(*) FROM notes n WHERE n.notebook_id = b.id AND n.user_id = b.user_id) AS total_count
      FROM notebooks b WHERE b.user_id = ? ORDER BY b.is_system DESC, b.sort_order, b.name, b.id
    `,
    userId,
  );
  return { notebooks: rows.map(toNotebook) };
}

export function createNotebook(
  database: SqliteDatabase,
  userId: string,
  payload: NotebookInput | null,
) {
  if (!payload || !validText(payload.name, 40) || !(payload.name as string).trim()) {
    return operationError("INVALID_ARGUMENT", "字段 name 必须是非空笔记本名称，最多 40 个字符", {
      field: "name",
    });
  }
  const notebookId = crypto.randomUUID();
  const createdAt = now();
  const color = payload.color === undefined ? "#718077" : payload.color;
  if (!validColor(color))
    return operationError("INVALID_ARGUMENT", "请输入有效的六位十六进制颜色", { field: "color" });
  const icon = payload.icon === undefined ? "folder" : payload.icon;
  if (!validNotebookIcon(icon))
    return operationError("INVALID_ARGUMENT", "请输入有效的笔记本图标", { field: "icon" });
  try {
    database
      .query(
        "INSERT INTO notebooks (id, user_id, name, color, icon, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, COALESCE((SELECT MAX(sort_order) + 10 FROM notebooks WHERE user_id = ? AND is_system = 0), 10), ?, ?)",
      )
      .run(
        notebookId,
        userId,
        (payload.name as string).trim(),
        color as string,
        icon as string,
        userId,
        createdAt,
        createdAt,
      );
  } catch (error) {
    if (isNotebookNameConflict(error)) return operationError("NOTEBOOK_EXISTS", "已经有同名笔记本");
    throw error;
  }
  const created = getNotebook(database, userId, notebookId);
  return { notebook: created ? toNotebook(created) : null };
}

export function updateNotebook(
  database: SqliteDatabase,
  userId: string,
  id: string,
  payload: NotebookInput | null,
) {
  const expected = payload?.expectedUpdatedAt;
  if (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0) {
    return operationError("INVALID_NOTEBOOK_VERSION", "expectedUpdatedAt 必填且必须是非负整数");
  }
  const current = getNotebook(database, userId, id);
  if (!current) return operationError("NOTEBOOK_NOT_FOUND", "笔记本不存在");
  const name = payload?.name === undefined ? current.name : payload.name;
  const color = payload?.color === undefined ? current.color : payload.color;
  const icon = payload?.icon === undefined ? current.icon || "folder" : payload.icon;
  if (!validText(name, 40) || !(name as string).trim()) {
    return operationError("INVALID_ARGUMENT", "字段 name 必须是非空笔记本名称，最多 40 个字符", {
      field: "name",
    });
  }
  if (!validColor(color))
    return operationError("INVALID_ARGUMENT", "请输入有效的六位十六进制颜色", { field: "color" });
  if (!validNotebookIcon(icon))
    return operationError("INVALID_ARGUMENT", "请输入有效的笔记本图标", { field: "icon" });
  try {
    const update = database.query(
      "UPDATE notebooks SET name = ?, color = ?, icon = ?, updated_at = ? WHERE id = ? AND user_id = ? AND updated_at = ?",
    );
    const updated = update.run(
      (name as string).trim(),
      color as string,
      icon as string,
      Math.max(now(), expected + 1),
      current.id,
      userId,
      expected,
    );
    if (!updated.changes)
      return operationError("NOTEBOOK_CHANGED", "笔记本已在其他设备更新，请刷新后重试");
  } catch (error) {
    if (isNotebookNameConflict(error)) return operationError("NOTEBOOK_EXISTS", "已经有同名笔记本");
    throw error;
  }
  const updated = getNotebook(database, userId, current.id);
  return { notebook: updated ? toNotebook(updated) : null };
}

export function notebookDeletionTarget(database: SqliteDatabase, userId: string, id: string) {
  const current = first<{ id: string; is_system: number }>(
    database,
    "SELECT id, is_system FROM notebooks WHERE id = ? AND user_id = ?",
    id,
    userId,
  );
  if (!current) return operationError("NOTEBOOK_NOT_FOUND", "笔记本不存在");
  if (current.is_system) return operationError("SYSTEM_NOTEBOOK", "收件箱不能删除");
  const inbox = first<{ id: string }>(
    database,
    "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1 LIMIT 1",
    userId,
  );
  if (!inbox) return operationError("NO_INBOX", "找不到收件箱");
  return { notebookId: current.id, inboxId: inbox.id };
}

export function deleteNotebook(
  database: SqliteDatabase,
  userId: string,
  target: { notebookId: string; inboxId: string },
  payload: NotebookDeleteInput | null,
) {
  const expectedNoteCount = payload?.expectedNoteCount;
  if (
    expectedNoteCount !== undefined &&
    (!Number.isInteger(expectedNoteCount) || (expectedNoteCount as number) < 0)
  ) {
    return operationError("INVALID_NOTEBOOK_COUNT", "预期笔记数量无效");
  }
  const trackedNoteIds = payload?.trackedNoteIds;
  if (
    trackedNoteIds !== undefined &&
    (!Array.isArray(trackedNoteIds) ||
      trackedNoteIds.length > 2 ||
      trackedNoteIds.some((noteId) => typeof noteId !== "string" || noteId.length > 64))
  )
    return operationError("INVALID_NOTEBOOK_DELETE_BODY", "跟踪的笔记无效");
  const transaction = database.transaction(() => {
    const actualCount = Number(
      first<{ count: number }>(
        database,
        "SELECT COUNT(*) AS count FROM notes WHERE notebook_id = ? AND user_id = ?",
        target.notebookId,
        userId,
      )?.count ?? 0,
    );
    if (expectedNoteCount !== undefined && actualCount !== expectedNoteCount) {
      return { movedCount: 0, actualCount, expectedNoteCount, mismatch: true as const };
    }
    const updateNote = database.query(
      "UPDATE notes SET notebook_id = ?, version = version + 1 WHERE id = ? AND user_id = ?",
    );
    const movedNotesForClient: Array<{ id: string; previousVersion: number; version: number }> = [];
    const trackedIds = new Set(trackedNoteIds as string[] | undefined);
    let movedCount = 0;
    while (true) {
      const movedNotes = all<{
        id: string;
        content_markdown: string;
        created_at: number;
        version: number;
        deleted_at: number | null;
      }>(
        database,
        "SELECT id, content_markdown, created_at, deleted_at, version FROM notes WHERE notebook_id = ? AND user_id = ? LIMIT 100",
        target.notebookId,
        userId,
      );
      if (!movedNotes.length) break;
      for (const note of movedNotes) {
        syncNoteTasks(
          database,
          userId,
          note.id,
          target.inboxId,
          note.created_at,
          note.deleted_at === null ? note.content_markdown : "",
        );
        updateNote.run(target.inboxId, note.id, userId);
        if (trackedIds.has(note.id))
          movedNotesForClient.push({
            id: note.id,
            previousVersion: note.version,
            version: note.version + 1,
          });
      }
      movedCount += movedNotes.length;
    }
    database
      .query("DELETE FROM notebooks WHERE id = ? AND user_id = ?")
      .run(target.notebookId, userId);
    return { movedCount, movedNotesForClient, mismatch: false as const };
  });
  const outcome = transaction.immediate();
  if (outcome.mismatch) {
    return operationError(
      "NOTEBOOK_COUNT_MISMATCH",
      `笔记本当前有 ${outcome.actualCount} 篇笔记，与 expectedNoteCount=${String(outcome.expectedNoteCount)} 不一致，已取消删除`,
      { actualCount: outcome.actualCount, expectedNoteCount: outcome.expectedNoteCount },
    );
  }
  return {
    ok: true,
    movedCount: outcome.movedCount,
    versionsInvalidated: outcome.movedCount > 0,
    ...(trackedNoteIds ? { movedNotes: outcome.movedNotesForClient } : {}),
  };
}
