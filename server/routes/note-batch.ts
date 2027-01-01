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
import { extractMarkdownTasks, type MarkdownTask } from "../../shared/tasks";
import { clearTasksForNotes, syncParsedTasks } from "./note-mutations";
import { maybeReclaimDatabaseSpace } from "../db";
import { syncNoteContentShortSearchTerms, syncNoteTitleShortSearchTerms } from "../note-search";

const NOTE_BATCH_BODY_MAX_BYTES = 2 * 1024 * 1024;

type BatchNoteEntry = {
  id: string;
  version: number;
};

type BatchNoteState = {
  word_count: number | null;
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
    `SELECT id, deleted_at, version, notebook_id, created_at, word_count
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

// Streaming revision+count over trashed notes: iterate() avoids materialising
// tens of thousands of rows just to hash [id, version] pairs for the
// optimistic-concurrency revision the client echoes back on DELETE.
function trashSnapshot(database: SqliteDatabase, userId: string) {
  const hash = new Bun.CryptoHasher("sha256");
  let total = 0;
  const rows = database
    .query<{ id: string; version: number }, [string]>(
      "SELECT id, version FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY id",
    )
    .iterate(userId);
  for (const row of rows) {
    total += 1;
    hash.update(row.id);
    hash.update("\0");
    hash.update(String(row.version));
    hash.update("\0");
  }
  return { total, revision: hash.digest("hex") };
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
    const { total, revision } = trashSnapshot(database, user.id);
    return json({ total, revision }, 200, { "Cache-Control": "no-store" });
  }
  if (isTrash && method === "DELETE") {
    const expected = request.headers.get("X-Trash-Revision");
    if (!expected) return jsonError(400, "MISSING_TRASH_REVISION", "请重新确认清空回收站");
    const emptyTrash = database.transaction(() => {
      const { total: deletedCount, revision } = trashSnapshot(database, user.id);
      if (revision !== expected) return null;
      const assetPaths = assetPathsForTrash(database, user.id);
      clearTasksForNotes(database, user.id, null);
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
    const restore = payload?.deleted === false;
    const ids = entries.map((entry) => entry.id);
    try {
      const tasks = new Map<string, MarkdownTask[]>();
      if (restore) {
        // 解析阶段不持写锁。限制预解析总量，事务内重新校验整批版本。
        const read = database.query<{ body: string }, [string, string, number]>(
          "SELECT content_markdown body FROM notes WHERE id=? AND user_id=? AND version=? AND deleted_at IS NOT NULL",
        );
        let remaining = 8 * 1024 * 1024,
          start = performance.now();
        for (const entry of entries) {
          const row = read.get(entry.id, user.id, entry.version);
          if (!row) break;
          remaining -= row.body.length;
          if (remaining < 0) break;
          tasks.set(entry.id, extractMarkdownTasks(row.body));
          if (performance.now() - start >= 8) {
            await new Promise<void>((resolve) => setImmediate(resolve));
            start = performance.now();
          }
        }
      }
      database
        .transaction(() => {
          const rows = getBatchNoteStates(database, user.id, entries);
          assertBatchNoteStates(rows, entries, restore ? "restore" : "trash");
          const words = rows.reduce(
            (sum, row) => sum + (row.word_count ?? existingCount(database, row.id)),
            0,
          );
          recordDelta(database, user.id, restore ? words : -words);
          const result = database
            .query(
              "UPDATE notes SET deleted_at=?, version=version+1 WHERE user_id=? AND (id,version) IN (SELECT value->>'id', value->>'version' FROM json_each(?))",
            )
            .run(restore ? null : now(), user.id, JSON.stringify(entries));
          if (result.changes !== entries.length) throw new BatchNoteConflictError(ids);
          const read = database.query<
            { title: string; text: string; body: string },
            [number, string, string]
          >(
            "SELECT title, COALESCE(search_text,content_markdown) text, CASE WHEN ? THEN content_markdown ELSE '' END body FROM notes WHERE user_id=? AND id=?",
          );
          for (const note of rows) {
            if (!restore) {
              syncParsedTasks(database, user.id, note.id, note.notebook_id, note.created_at, []);
              continue;
            }
            const prepared = tasks.get(note.id);
            const restored = read.get(prepared ? 0 : 1, user.id, note.id)!;
            syncParsedTasks(
              database,
              user.id,
              note.id,
              note.notebook_id,
              note.created_at,
              prepared ?? extractMarkdownTasks(restored.body),
            );
            syncNoteContentShortSearchTerms(database, user.id, note.id, restored.text);
            syncNoteTitleShortSearchTerms(database, user.id, note.id, restored.title);
          }
        })
        .immediate();
    } catch (error) {
      if (error instanceof BatchNoteConflictError) return batchConflictResponse(error);
      throw error;
    }
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    return json(restore ? { ok: true, restoredIds: ids } : { ok: true, deletedIds: ids });
  }

  let deleted: { deletedIds: string[]; assetPaths: string[] };
  try {
    deleted = database
      .transaction(() => {
        const rows = getBatchNoteStates(database, user.id, entries);
        assertBatchNoteStates(rows, entries, "permanent");
        const deletedIds = entries.map((entry) => entry.id);
        const assetPaths = assetPathsForNotes(database, user.id, deletedIds);
        clearTasksForNotes(database, user.id, deletedIds);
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
