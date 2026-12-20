import { existingCount, recordDelta } from "../word-count";
import { NOTE_BATCH_LIMIT } from "../../shared/types";
import {
  all,
  json,
  jsonError,
  now,
  readJsonResult,
  type RouteContext,
  type SqliteDatabase,
  type UserRow,
} from "../core";
import { publishWorkspaceChange } from "../realtime";
import { assetPathsForNotes, assetPathsForTrash, removeAssetFiles } from "./assets";
import { syncNoteTasks } from "./note-mutations";
import { maybeReclaimDatabaseSpace } from "../db";
import { syncNoteContentShortSearchTerms, syncNoteTitleShortSearchTerms } from "../note-search";

const NOTE_BATCH_BODY_MAX_BYTES = 2 * 1024 * 1024;

type BatchNoteEntry = {
  id: string;
  version: number;
};

type BatchNoteState = {
  id: string;
  deleted_at: number | null;
  version: number;
  notebook_id: string;
  created_at: number;
};

class BatchNoteConflictError extends Error {
  constructor(readonly conflictIds: string[]) {
    super("batch-note-conflict");
    this.name = "BatchNoteConflictError";
  }
}

function parseBatchNoteEntries(payload: unknown): BatchNoteEntry[] | null {
  if (
    !payload ||
    typeof payload !== "object" ||
    !Array.isArray((payload as { notes?: unknown }).notes)
  )
    return null;
  const rawNotes = (payload as { notes: unknown[] }).notes;
  if (rawNotes.length === 0 || rawNotes.length > NOTE_BATCH_LIMIT) return null;

  const entries: BatchNoteEntry[] = [];
  const seen = new Set<string>();
  for (const rawNote of rawNotes) {
    if (!rawNote || typeof rawNote !== "object") return null;
    const id = (rawNote as { id?: unknown }).id;
    const version = (rawNote as { version?: unknown }).version;
    if (
      typeof id !== "string" ||
      !id ||
      seen.has(id) ||
      !Number.isSafeInteger(version) ||
      (version as number) < 1
    )
      return null;
    seen.add(id);
    entries.push({ id, version: version as number });
  }
  return entries;
}

function getBatchNoteStates(database: SqliteDatabase, userId: string, entries: BatchNoteEntry[]) {
  return all<BatchNoteState>(
    database,
    `SELECT id, deleted_at, version, notebook_id, created_at
     FROM notes WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
    userId,
    JSON.stringify(entries.map((entry) => entry.id)),
  );
}

function assertBatchNoteStates(
  rows: BatchNoteState[],
  entries: BatchNoteEntry[],
  mode: "trash" | "restore" | "permanent",
) {
  const states = new Map(rows.map((row) => [row.id, row]));
  const conflictIds = entries
    .filter((entry) => {
      const row = states.get(entry.id);
      return (
        !row ||
        row.version !== entry.version ||
        (mode === "trash" ? row.deleted_at !== null : row.deleted_at === null)
      );
    })
    .map((entry) => entry.id);
  if (conflictIds.length) throw new BatchNoteConflictError(conflictIds);
}

function batchConflictResponse(error: BatchNoteConflictError) {
  // Keep version conflicts on the shared 409 VERSION_CONFLICT contract.
  return json(
    {
      error: {
        code: "VERSION_CONFLICT",
        message: "选中的笔记已发生变化，请重新选择后重试",
        conflictIds: error.conflictIds,
      },
    },
    409,
  );
}

function trashSnapshot(database: SqliteDatabase, userId: string) {
  const rows = all<BatchNoteState>(
    database,
    "SELECT id, version, notebook_id, created_at, deleted_at FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY id",
    userId,
  );
  const hash = new Bun.CryptoHasher("sha256");
  for (const row of rows) hash.update(JSON.stringify([row.id, row.version]));
  return { rows, revision: hash.digest("hex") };
}

export async function handleNoteBatchRoute(
  ctx: RouteContext,
  user: UserRow,
  assetRoot: string,
): Promise<Response | null> {
  const { request, url, method, segments, options } = ctx;
  const { database } = options;
  const resource = segments[0] ?? "";
  const id = segments[1] ?? "";

  const isTrash =
    url.pathname === "/api/trash" ||
    (resource === "notes" && id === "trash" && segments.length === 2);
  if (isTrash && method === "GET") {
    const { rows, revision } = trashSnapshot(database, user.id);
    return json({ total: rows.length, revision }, 200, { "Cache-Control": "no-store" });
  }
  if (isTrash && method === "DELETE") {
    const expected = request.headers.get("X-Trash-Revision");
    if (!expected) return jsonError(400, "MISSING_TRASH_REVISION", "请重新确认清空回收站");
    const emptyTrash = database.transaction(() => {
      const { rows: trashedNotes, revision } = trashSnapshot(database, user.id);
      if (revision !== expected) return null;
      const assetPaths = assetPathsForTrash(database, user.id);
      for (const note of trashedNotes)
        syncNoteTasks(database, user.id, note.id, note.notebook_id, note.created_at, "");
      const deletedCount = trashedNotes.length;
      database.query("DELETE FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL").run(user.id);
      return { deletedCount, assetPaths };
    });
    const emptiedTrash = emptyTrash.immediate();
    if (!emptiedTrash) return jsonError(409, "VERSION_CONFLICT", "回收站内容已变化，请重新确认");
    if (emptiedTrash.deletedCount > 0)
      publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    if (emptiedTrash.deletedCount > 0) maybeReclaimDatabaseSpace(database);
    await removeAssetFiles(assetRoot, emptiedTrash.assetPaths);
    return json({ ok: true, deletedCount: emptiedTrash.deletedCount });
  }

  // Batch move to trash or permanent deletion. Both operations validate every
  // selected note in one transaction so a stale selection cannot partially apply.
  if (resource !== "notes" || id !== "batch" || (method !== "PATCH" && method !== "DELETE")) {
    return null;
  }

  const bodyResult = await readJsonResult<{ notes?: unknown; deleted?: unknown }>(
    request,
    NOTE_BATCH_BODY_MAX_BYTES,
  );
  if (!bodyResult.ok && bodyResult.reason === "too-large")
    return jsonError(413, "PAYLOAD_TOO_LARGE", "批量操作请求体超过大小限制");
  const payload = bodyResult.ok ? bodyResult.value : null;
  if (
    method === "PATCH" &&
    payload?.deleted !== undefined &&
    typeof payload.deleted !== "boolean"
  ) {
    return jsonError(400, "INVALID_BATCH_NOTES", "批量回收站状态无效");
  }
  if (Array.isArray(payload?.notes) && payload.notes.length > NOTE_BATCH_LIMIT)
    return jsonError(413, "TOO_MANY_BATCH_NOTES", `一次最多处理 ${NOTE_BATCH_LIMIT} 篇笔记`);
  const entries = parseBatchNoteEntries(payload);
  if (!entries) return jsonError(400, "INVALID_BATCH_NOTES", "批量操作的笔记参数无效");

  if (method === "PATCH") {
    if (payload?.deleted === false) {
      let restored: { restoredIds: string[] };
      try {
        restored = database
          .transaction(() => {
            const rows = getBatchNoteStates(database, user.id, entries);
            assertBatchNoteStates(rows, entries, "restore");
            const update = database.query(
              "UPDATE notes SET deleted_at = NULL, version = version + 1 WHERE id = ? AND user_id = ? AND version = ? AND deleted_at IS NOT NULL",
            );
            const readBody = database.query<{ content_markdown: string }, [string, string]>(
              "SELECT content_markdown FROM notes WHERE id = ? AND user_id = ?",
            );
            const readSearch = database.query<{ title: string; text: string }, [string, string]>(
              "SELECT title, COALESCE(search_text, content_markdown) AS text FROM notes WHERE id = ? AND user_id = ?",
            );
            const rowsById = new Map(rows.map((row) => [row.id, row]));
            for (const entry of entries) {
              recordDelta(database, user.id, existingCount(database, entry.id));
              const note = rowsById.get(entry.id)!;
              syncNoteTasks(
                database,
                user.id,
                note.id,
                note.notebook_id,
                note.created_at,
                readBody.get(note.id, user.id)!.content_markdown,
              );
              if (!update.run(entry.id, user.id, entry.version).changes)
                throw new BatchNoteConflictError([entry.id]);
              const restored = readSearch.get(note.id, user.id)!;
              syncNoteContentShortSearchTerms(database, user.id, note.id, restored.text);
              syncNoteTitleShortSearchTerms(database, user.id, note.id, restored.title);
            }
            return { restoredIds: entries.map((entry) => entry.id) };
          })
          .immediate();
      } catch (error) {
        if (error instanceof BatchNoteConflictError) return batchConflictResponse(error);
        throw error;
      }
      publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
      return json({ ok: true, restoredIds: restored.restoredIds });
    }

    let moved: { deletedIds: string[] };
    try {
      moved = database
        .transaction(() => {
          const rows = getBatchNoteStates(database, user.id, entries);
          assertBatchNoteStates(rows, entries, "trash");
          const deletedAt = now();
          const update = database.query(
            "UPDATE notes SET deleted_at = ?, version = version + 1 WHERE id = ? AND user_id = ? AND version = ? AND deleted_at IS NULL",
          );
          const rowsById = new Map(rows.map((row) => [row.id, row]));
          for (const entry of entries) {
            recordDelta(database, user.id, -existingCount(database, entry.id));
            const note = rowsById.get(entry.id)!;
            syncNoteTasks(database, user.id, note.id, note.notebook_id, note.created_at, "");
            if (!update.run(deletedAt, entry.id, user.id, entry.version).changes)
              throw new BatchNoteConflictError([entry.id]);
          }
          return { deletedIds: entries.map((entry) => entry.id) };
        })
        .immediate();
    } catch (error) {
      if (error instanceof BatchNoteConflictError) return batchConflictResponse(error);
      throw error;
    }
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    return json({ ok: true, deletedIds: moved.deletedIds });
  }

  let deleted: { deletedIds: string[]; assetPaths: string[] };
  try {
    deleted = database
      .transaction(() => {
        const rows = getBatchNoteStates(database, user.id, entries);
        assertBatchNoteStates(rows, entries, "permanent");
        const deletedIds = entries.map((entry) => entry.id);
        const assetPaths = assetPathsForNotes(database, user.id, deletedIds);
        for (const note of rows)
          syncNoteTasks(database, user.id, note.id, note.notebook_id, note.created_at, "");
        const deleteNote = database.query(
          "DELETE FROM notes WHERE id = ? AND user_id = ? AND version = ? AND deleted_at IS NOT NULL",
        );
        for (const entry of entries) {
          if (!deleteNote.run(entry.id, user.id, entry.version).changes)
            throw new BatchNoteConflictError([entry.id]);
        }
        return { deletedIds, assetPaths };
      })
      .immediate();
  } catch (error) {
    if (error instanceof BatchNoteConflictError) return batchConflictResponse(error);
    throw error;
  }
  publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
  await removeAssetFiles(assetRoot, deleted.assetPaths);
  maybeReclaimDatabaseSpace(database);
  return json({ ok: true, deletedIds: deleted.deletedIds });
}
