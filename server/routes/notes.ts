import { overview } from "../overview";
import { recentNotes, reviewNote } from "./workbench";
import { semanticSearch } from "../semantic-search";
import { checkSemanticSearchRateLimit } from "../semantic-rate-limit";
import { normalizeNoteId } from "../../shared/note-id";
import {
  getNote,
  json,
  jsonError,
  NOTE_BODY_MAX_BYTES,
  readJson,
  readJsonResult,
  type RouteContext,
  toFullNote,
  toNote,
  type UserRow,
} from "../core";
import { parseTimeZone, calendarDayFormatter } from "./memo-list";
import { creationRange, listNotes, readNote } from "../note-query";
import { createNoteEntry, patchNote, type NewNoteInput, type NotePatch } from "../note-write";
import { publishWorkspaceChange } from "../realtime";
import { assetPathsForNotes, removeAssetFiles } from "./assets";
import { handleNoteBacklinksRoute } from "./note-backlinks";
import { noteGraph } from "./note-graph";
import { handleNoteBatchRoute } from "./note-batch";
import { noteListInput, operationErrorResponse } from "./operation-response";
import { syncNoteTasks } from "./note-mutations";
import { maybeReclaimDatabaseSpace } from "../db";
export { createNote, updateNote, updateNoteInTransaction } from "./note-mutations";
import { handleTasksRoute } from "./tasks";

export async function handleNotesRoute(
  ctx: RouteContext,
  user: UserRow,
  assetRoot: string,
): Promise<Response | null> {
  const { request, url, method, segments, options } = ctx;
  const { database } = options;
  const resource = segments[0] ?? "";
  const id = normalizeNoteId(segments[1] ?? "");
  const subresource = segments[2] ?? "";

  if (resource === "tasks") return handleTasksRoute(ctx, user);
  if (
    resource === "notes" &&
    id &&
    subresource === "graph" &&
    segments.length === 3 &&
    (method === "GET" || method === "POST")
  )
    return noteGraph(ctx, user.id, id);

  if (resource === "notes" && segments[1] === "semantic-search" && method === "POST") {
    const input = await readJson<{ query?: unknown; view?: unknown; notebookId?: unknown }>(
      request,
      4096,
    );
    if (
      !input ||
      typeof input.query !== "string" ||
      (input.view !== undefined && typeof input.view !== "string") ||
      (input.notebookId !== undefined && typeof input.notebookId !== "string")
    )
      return jsonError(400, "INVALID_ARGUMENT", "语义搜索参数无效");
    const rateLimit = checkSemanticSearchRateLimit(database, user.id);
    if (rateLimit)
      return jsonError(429, "TOO_MANY_SEMANTIC_SEARCHES", "语义搜索请求过于频繁，请稍后再试", {
        "Retry-After": String(rateLimit.retryAfter),
      });
    const result = await semanticSearch(database, options.environment ?? {}, user.id, {
      query: input.query,
      view: input.view,
      notebookId: input.notebookId,
      signal: request.signal,
    });
    if ("error" in result && result.error)
      return jsonError(
        result.error.code.startsWith("SEMANTIC_") ? 503 : 400,
        result.error.code,
        result.error.message,
      );
    return json(result);
  }

  const backlinksResponse = await handleNoteBacklinksRoute(ctx, user);
  if (backlinksResponse) return backlinksResponse;

  const batchResponse = await handleNoteBatchRoute(ctx, user, assetRoot);
  if (batchResponse) return batchResponse;

  if (resource !== "notes") return null;
  if (segments.length === 2 && segments[1] === "summaries" && method === "POST")
    return recentNotes(ctx, user.id);
  if (segments.length === 2 && method === "GET") {
    if (id === "overview") {
      const zone = parseTimeZone(url.searchParams.get("timeZone"));
      return zone
        ? json(overview(database, user.id, zone))
        : jsonError(400, "INVALID_ARGUMENT", "时区无效");
    }
    if (id === "random") {
      const exclude = url.searchParams.get("exclude") ?? "";
      return json(
        database
          .query(
            "SELECT id FROM notes WHERE user_id=? AND deleted_at IS NULL AND (trim(title) NOT IN ('','未命名笔记') OR length(trim(content_markdown,char(9,10,13,32)))>0) ORDER BY id=?,random() LIMIT 1",
          )
          .get(user.id, exclude) ?? { id: null },
      );
    }
  }
  if (segments.length === 2 && segments[1] === "review" && method === "GET")
    return reviewNote(ctx, user.id);

  if (segments.length === 2 && segments[1] === "activity" && method === "GET") {
    const range = creationRange(url.searchParams.get("from"), url.searchParams.get("to"));
    const zone = parseTimeZone(url.searchParams.get("timeZone"));
    if (!range || !zone) return jsonError(400, "INVALID_ARGUMENT", "时间范围或时区无效");
    const day = calendarDayFormatter(zone);
    const counts = new Map<string, number>();
    const rows = database.query<{ created_at: number }, [string, number, number]>(
      "SELECT created_at FROM notes WHERE user_id=? AND deleted_at IS NULL AND created_at>=? AND created_at<? ORDER BY created_at",
    );
    for (const row of rows.iterate(user.id, range.from, range.to)) {
      const key = day(row.created_at * 1000);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return json({ days: Array.from(counts, ([date, count]) => ({ date, count })) });
  }
  if (!id && method === "GET") {
    const result = listNotes(database, user.id, noteListInput(url.searchParams));
    return "error" in result ? operationErrorResponse(result) : json(result);
  }

  const serializeNote = url.searchParams.get("response") === "summary" ? toNote : toFullNote;
  if (!id && method === "POST") {
    const bodyResult = await readJsonResult<NewNoteInput>(request, NOTE_BODY_MAX_BYTES);
    if (!bodyResult.ok && bodyResult.reason === "too-large")
      return jsonError(413, "NOTE_TOO_LARGE", "笔记正文超过大小限制");
    const payload = bodyResult.ok ? bodyResult.value : null;
    if (!payload) return jsonError(400, "INVALID_JSON", "请求体无效或超出大小限制");
    const result = createNoteEntry(database, user.id, payload);
    if ("error" in result) return operationErrorResponse(result);
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    return json({ note: result.note ? serializeNote(result.note) : null, card: result.card }, 201);
  }

  if (id && !subresource && method === "GET") {
    const result = readNote(database, user.id, id);
    return "error" in result
      ? operationErrorResponse(result)
      : json({ note: serializeNote(result.note) });
  }

  if (id && !subresource && method === "PATCH") {
    const bodyResult = await readJsonResult<NotePatch>(request, NOTE_BODY_MAX_BYTES);
    if (!bodyResult.ok) {
      if (bodyResult.reason === "too-large")
        return jsonError(413, "NOTE_TOO_LARGE", "笔记正文超过大小限制");
      return jsonError(400, "INVALID_JSON", "请求体不是有效的 JSON");
    }
    const result = patchNote(database, user.id, id, bodyResult.value);
    if ("error" in result) {
      const error = result.error;
      if (error.code === "VERSION_CONFLICT")
        return operationErrorResponse({
          error: { ...error, current: error.current ? toFullNote(error.current) : null },
        });
      return operationErrorResponse(result);
    }
    if (result.kind === "updated") publishWorkspaceChange(options, user.id, result.change, request);
    return json({ note: result.note ? serializeNote(result.note) : null });
  }

  if (id && !subresource && method === "DELETE") {
    const payload = await readJson<{ version?: unknown }>(request, 1024);
    if (!payload || !Number.isSafeInteger(payload.version) || (payload.version as number) < 1) {
      return jsonError(400, "VERSION_REQUIRED", "永久删除笔记必须携带版本号");
    }
    const result = database
      .transaction(() => {
        const note = getNote(database, user.id, id);
        if (!note) return { kind: "missing" as const };
        if (note.version !== payload.version) return { kind: "conflict" as const, note };
        if (note.deleted_at === null) return { kind: "not-trashed" as const };

        const assetPaths = assetPathsForNotes(database, user.id, [note.id]);
        syncNoteTasks(database, user.id, note.id, note.notebook_id, note.created_at, "");
        const deleted = database
          .query(
            "DELETE FROM notes WHERE id = ? AND user_id = ? AND version = ? AND deleted_at IS NOT NULL",
          )
          .run(note.id, user.id, payload.version as number);
        if (!deleted.changes) {
          return { kind: "conflict" as const, note: getNote(database, user.id, id) };
        }
        return { kind: "deleted" as const, noteId: note.id, assetPaths };
      })
      .immediate();
    if (result.kind === "missing") return jsonError(404, "NOTE_NOT_FOUND", "笔记不存在");
    if (result.kind === "not-trashed")
      return jsonError(400, "NOTE_NOT_TRASHED", "只能永久删除回收站中的笔记");
    if (result.kind === "conflict") {
      return json(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "这篇笔记已在别处更新，请刷新后重试",
            current: result.note ? toFullNote(result.note) : null,
          },
        },
        409,
      );
    }
    publishWorkspaceChange(
      options,
      user.id,
      { resource: "notebooks", noteId: result.noteId },
      request,
    );
    await removeAssetFiles(assetRoot, result.assetPaths);
    maybeReclaimDatabaseSpace(database);
    return json({ ok: true });
  }

  return null;
}
