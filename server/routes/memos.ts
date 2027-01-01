import { SQLiteError } from "bun:sqlite";
import {
  first,
  getNote,
  InvalidNoteAssetsError,
  json,
  jsonError,
  NOTE_BODY_MAX_BYTES,
  readJson,
  readJsonResult,
  type RouteContext,
  toFullNote,
  type UserRow,
} from "../core";
import {
  extractNoteAssetReferences,
  noteContentIssue,
  type NoteContentIssue,
} from "../note-assets";
import { createNote } from "./note-mutations";
import { publishWorkspaceChange } from "../realtime";
import { searchableTextFromMarkdown } from "../search-text";
import { syncMemoShortSearchTerms } from "../memo-search";
import { listMemos, memoFacets } from "./memo-list";
import {
  createMemo,
  getMemo,
  MEMO_ID_PATTERN,
  memoContentError,
  memoFromRow,
  syncMemoTags,
  validateMemoCreatedAtPayload,
} from "./memo-shared";

export { MEMO_PAGE_MAX_SIZE, MEMO_PAGE_SIZE } from "./memo-list";
export {
  handleMemoImportRoute,
  MEMO_IMPORT_RATE_LIMIT_MAX_REQUESTS,
  MEMO_IMPORT_RATE_LIMIT_WINDOW_SECONDS,
} from "./memo-import";
export { validateMemoCreatedAtPayload } from "./memo-shared";

function memoConversionContentError(issue: NoteContentIssue) {
  if (issue === "unsupported-image")
    return jsonError(
      400,
      "INVALID_ASSET",
      "随记中的图片地址不能用于笔记，请改用 HTTPS 图片或删除该图片后重试",
    );
  if (issue === "unsupported-link")
    return jsonError(
      400,
      "INVALID_ASSET",
      "随记中的链接协议不能用于笔记，请改用 http、https、mailto 或 tel 链接后重试",
    );
  return jsonError(400, "INVALID_ASSET", "随记引用的附件不存在或不属于当前账号，无法转换为笔记");
}

function parseMemoId(value: unknown) {
  return value === undefined
    ? crypto.randomUUID()
    : typeof value === "string" && MEMO_ID_PATTERN.test(value)
      ? value
      : null;
}

function memoMutation(ctx: RouteContext, user: UserRow, memoId: string) {
  const { request, method, options } = ctx;
  if (method === "PATCH") {
    return (async () => {
      const bodyResult = await readJsonResult<{ version?: unknown; contentMarkdown?: unknown }>(
        request,
        NOTE_BODY_MAX_BYTES,
      );
      if (!bodyResult.ok && bodyResult.reason === "too-large")
        return jsonError(413, "MEMO_TOO_LARGE", "随记正文超过大小限制");
      const payload = bodyResult.ok ? bodyResult.value : null;
      if (!payload) return jsonError(400, "INVALID_JSON", "请求体无效或超出大小限制");
      if (!Number.isSafeInteger(payload.version) || (payload.version as number) < 1)
        return jsonError(400, "VERSION_REQUIRED", "更新随记必须携带版本号");
      const contentError = memoContentError(payload.contentMarkdown);
      if (contentError) return contentError;

      const result = options.database
        .transaction(() => {
          const current = getMemo(options.database, user.id, memoId);
          if (!current) return { kind: "missing" as const };
          if (current.version !== payload.version) return { kind: "conflict" as const, current };
          if (current.content_markdown === payload.contentMarkdown)
            return { kind: "unchanged" as const, current };
          const updatedAt = Math.max(current.created_at, Date.now());
          const searchText = searchableTextFromMarkdown(payload.contentMarkdown as string);
          const updated = options.database
            .query(
              "UPDATE memos SET content_markdown = ?, search_text = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ? AND version = ?",
            )
            .run(
              payload.contentMarkdown as string,
              searchText,
              updatedAt,
              memoId,
              user.id,
              payload.version as number,
            );
          if (!updated.changes)
            return {
              kind: "conflict" as const,
              current: getMemo(options.database, user.id, memoId),
            };
          syncMemoTags(options.database, user.id, memoId, payload.contentMarkdown as string);
          syncMemoShortSearchTerms(options.database, user.id, memoId, searchText);
          return { kind: "updated" as const };
        })
        .immediate();
      if (result.kind === "missing") return jsonError(404, "MEMO_NOT_FOUND", "随记不存在");
      if (result.kind === "conflict") {
        return json(
          {
            error: {
              code: "VERSION_CONFLICT",
              message: "这条随记已在别处更新",
              current: result.current ? memoFromRow(result.current) : null,
            },
          },
          409,
        );
      }
      if (result.kind === "updated")
        publishWorkspaceChange(options, user.id, { resource: "memos" }, request);
      const memo = getMemo(options.database, user.id, memoId);
      return json({ memo: memo ? memoFromRow(memo) : null });
    })();
  }

  if (method === "DELETE") {
    return (async () => {
      const payload = await readJson<{ version?: unknown }>(request, 1024);
      if (!payload || !Number.isSafeInteger(payload.version) || (payload.version as number) < 1)
        return jsonError(400, "VERSION_REQUIRED", "删除随记必须携带版本号");
      const result = options.database
        .transaction(() => {
          const current = getMemo(options.database, user.id, memoId);
          if (!current) return { kind: "missing" as const };
          if (current.version !== payload.version) return { kind: "conflict" as const, current };
          const deleted = options.database
            .query("DELETE FROM memos WHERE id = ? AND user_id = ? AND version = ?")
            .run(memoId, user.id, payload.version as number);
          return deleted.changes
            ? { kind: "deleted" as const }
            : { kind: "conflict" as const, current: getMemo(options.database, user.id, memoId) };
        })
        .immediate();
      if (result.kind === "missing") return jsonError(404, "MEMO_NOT_FOUND", "随记不存在");
      if (result.kind === "conflict")
        return json(
          {
            error: {
              code: "VERSION_CONFLICT",
              message: "这条随记已在别处更新，请刷新后重试",
              current: result.current ? memoFromRow(result.current) : null,
            },
          },
          409,
        );
      publishWorkspaceChange(options, user.id, { resource: "memos" }, request);
      return json({ ok: true });
    })();
  }
  return null;
}

export function handleMemosRoute(
  ctx: RouteContext,
  user: UserRow,
): Response | Promise<Response> | null {
  const { segments, method } = ctx;
  if (segments[0] !== "memos") return null;

  if (segments.length === 2 && segments[1] === "facets") {
    if (method !== "GET")
      return jsonError(405, "METHOD_NOT_ALLOWED", "随记统计只支持 GET", { Allow: "GET" });
    return memoFacets(ctx, user);
  }

  if (segments.length === 1) {
    if (method === "GET") return listMemos(ctx, user);
    if (method === "POST") {
      return (async () => {
        const bodyResult = await readJsonResult<{
          id?: unknown;
          contentMarkdown?: unknown;
          createdAt?: unknown;
        }>(ctx.request, NOTE_BODY_MAX_BYTES);
        if (!bodyResult.ok && bodyResult.reason === "too-large")
          return jsonError(413, "MEMO_TOO_LARGE", "随记正文超过大小限制");
        const payload = bodyResult.ok ? bodyResult.value : null;
        if (!payload) return jsonError(400, "INVALID_JSON", "请求体无效或超出大小限制");
        const memoId = parseMemoId(payload.id);
        if (!memoId) return jsonError(400, "INVALID_MEMO_ID", "随记 ID 无效");
        const contentError = memoContentError(payload.contentMarkdown);
        if (contentError) return contentError;
        const createdAt = validateMemoCreatedAtPayload(payload.createdAt);
        if (createdAt === null) return jsonError(400, "INVALID_CREATED_AT", "创建时间无效");
        const database = ctx.options.database;
        let result:
          | { kind: "replayed"; memo: NonNullable<ReturnType<typeof getMemo>> }
          | { kind: "conflict" }
          | { kind: "converted" }
          | { kind: "created" };
        try {
          result = database
            .transaction(() => {
              const existing = getMemo(database, user.id, memoId);
              if (
                existing &&
                existing.version === 1 &&
                existing.content_markdown === payload.contentMarkdown &&
                (payload.createdAt === undefined || existing.created_at === createdAt)
              )
                return { kind: "replayed" as const, memo: existing };
              if (existing) return { kind: "conflict" as const };
              if (
                first(
                  database,
                  "SELECT 1 FROM memo_conversions WHERE user_id = ? AND memo_id = ?",
                  user.id,
                  memoId,
                )
              )
                return { kind: "converted" as const };
              createMemo(database, user.id, payload.contentMarkdown as string, memoId, createdAt);
              return { kind: "created" as const };
            })
            .immediate();
        } catch (error) {
          if (error instanceof SQLiteError && error.message === "retired-memo-id")
            return jsonError(410, "MEMO_DELETED", "这条随记已删除，无法重复提交");
          if (error instanceof SQLiteError && error.code === "SQLITE_CONSTRAINT_PRIMARYKEY") {
            return jsonError(409, "MEMO_EXISTS", "指定 ID 的随记已存在");
          }
          throw error;
        }
        if (result.kind === "replayed") return json({ memo: memoFromRow(result.memo) }, 200);
        if (result.kind === "converted")
          return jsonError(409, "MEMO_CONVERTED", "这条随记已转换为笔记，无需重复提交");
        if (result.kind === "conflict")
          return jsonError(409, "MEMO_EXISTS", "指定 ID 的随记已存在");
        publishWorkspaceChange(ctx.options, user.id, { resource: "memos" }, ctx.request);
        const memo = getMemo(database, user.id, memoId);
        return json({ memo: memo ? memoFromRow(memo) : null }, 201);
      })();
    }
    return jsonError(405, "METHOD_NOT_ALLOWED", "随记列表只支持 GET 或 POST", {
      Allow: "GET, POST",
    });
  }

  if (segments.length === 3 && segments[2] === "convert" && method === "POST") {
    const memoId = segments[1];
    if (!MEMO_ID_PATTERN.test(memoId)) return jsonError(400, "INVALID_MEMO_ID", "随记 ID 无效");
    return (async () => {
      const payload = await readJson<{ version?: unknown }>(ctx.request, 1024);
      if (!payload || !Number.isSafeInteger(payload.version) || (payload.version as number) < 1)
        return jsonError(400, "VERSION_REQUIRED", "转换随记必须携带版本号");
      const database = ctx.options.database;
      const convert = database.transaction(() => {
        const current = getMemo(database, user.id, memoId);
        if (!current) {
          const previous = first<{ note_id: string }>(
            database,
            "SELECT note_id FROM memo_conversions WHERE user_id = ? AND memo_id = ? AND memo_version = ?",
            user.id,
            memoId,
            payload.version as number,
          );
          return previous
            ? { kind: "replayed" as const, noteId: previous.note_id }
            : { kind: "missing" as const };
        }
        if (current.version !== payload.version) return { kind: "conflict" as const, current };
        const inbox = first<{ id: string }>(
          database,
          "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1 LIMIT 1",
          user.id,
        );
        if (!inbox) return { kind: "no_inbox" as const };
        const assetReferences = extractNoteAssetReferences(current.content_markdown);
        const contentIssue = noteContentIssue(database, user.id, null, assetReferences);
        if (contentIssue) return { kind: "invalid_content" as const, issue: contentIssue };
        const noteId = createNote(
          database,
          user.id,
          inbox.id,
          "",
          current.content_markdown,
          undefined,
          assetReferences,
        );
        const deleted = database
          .query("DELETE FROM memos WHERE id = ? AND user_id = ? AND version = ?")
          .run(memoId, user.id, current.version);
        if (!deleted.changes) throw new Error("memo-conversion-delete-failed");
        database
          .query(
            "INSERT INTO memo_conversions (user_id, memo_id, memo_version, note_id) VALUES (?, ?, ?, ?)",
          )
          .run(user.id, memoId, current.version, noteId);
        return { kind: "converted" as const, noteId };
      });
      let result: ReturnType<typeof convert.immediate>;
      try {
        result = convert.immediate();
      } catch (error) {
        if (error instanceof InvalidNoteAssetsError)
          return jsonError(400, "INVALID_ASSET", "随记中的图片或附件不能用于笔记，请修改后重试");
        throw error;
      }
      if (result.kind === "missing") return jsonError(404, "MEMO_NOT_FOUND", "随记不存在");
      if (result.kind === "conflict")
        return json(
          {
            error: {
              code: "VERSION_CONFLICT",
              message: "这条随记已更新，请刷新后重试",
              current: memoFromRow(result.current),
            },
          },
          409,
        );
      if (result.kind === "no_inbox") return jsonError(400, "NO_NOTEBOOK", "没有可用的收件箱");
      if (result.kind === "invalid_content") return memoConversionContentError(result.issue);
      const note = getNote(database, user.id, result.noteId);
      if (!note) throw new Error("memo-conversion-note-missing");
      if (result.kind === "replayed") return json({ note: toFullNote(note) });
      publishWorkspaceChange(ctx.options, user.id, { resource: "memos" }, ctx.request);
      publishWorkspaceChange(ctx.options, user.id, { resource: "notebooks" }, ctx.request);
      return json({ note: toFullNote(note) }, 201);
    })();
  }

  if (segments.length === 2) {
    const memoId = segments[1];
    if (!MEMO_ID_PATTERN.test(memoId)) return jsonError(400, "INVALID_MEMO_ID", "随记 ID 无效");
    return memoMutation(ctx, user, memoId);
  }
  return null;
}
