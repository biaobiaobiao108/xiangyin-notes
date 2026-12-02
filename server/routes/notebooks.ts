import {
  all,
  json,
  jsonError,
  NOTEBOOK_BODY_MAX_BYTES,
  readOptionalJson,
  type RouteContext,
  type UserRow,
} from "../core";
import {
  createNotebook,
  deleteNotebook,
  listNotebooks,
  notebookDeletionTarget,
  updateNotebook,
  type NotebookDeleteInput,
  type NotebookInput,
} from "../notebooks";
import { publishWorkspaceChange } from "../realtime";
import { operationErrorResponse } from "./operation-response";

export async function handleNotebooksRoute(
  ctx: RouteContext,
  user: UserRow,
): Promise<Response | null> {
  const { request, method, segments, options } = ctx;
  const { database } = options;
  const resource = segments[0] ?? "";
  const id = segments[1] ?? "";
  const subresource = segments[2] ?? "";
  if (resource !== "notebooks") return null;

  if (id === "reorder" && method === "PATCH") {
    const payloadResult = await readOptionalJson<{ ids?: unknown; expectedIds?: unknown }>(
      request,
      NOTEBOOK_BODY_MAX_BYTES,
    );
    if (!payloadResult.ok) return payloadResult.response;
    const payload = payloadResult.value;
    if (
      !payload ||
      !Array.isArray(payload.ids) ||
      !Array.isArray(payload.expectedIds) ||
      !payload.ids.every((value) => typeof value === "string") ||
      !payload.expectedIds.every((value) => typeof value === "string")
    ) {
      return jsonError(400, "INVALID_NOTEBOOK_ORDER", "笔记本顺序无效");
    }
    const ids = payload.ids as string[];
    const expectedIds = payload.expectedIds as string[];
    const transaction = database.transaction(() => {
      const current = all<{ id: string }>(
        database,
        "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 0 ORDER BY sort_order, name, id",
        user.id,
      ).map((row) => row.id);
      if (
        current.length !== expectedIds.length ||
        current.some((value, index) => value !== expectedIds[index])
      )
        return "stale" as const;
      if (
        ids.length !== current.length ||
        new Set(ids).size !== ids.length ||
        ids.some((value) => !current.includes(value))
      )
        return "invalid" as const;
      const update = database.query(
        "UPDATE notebooks SET sort_order = ? WHERE id = ? AND user_id = ? AND is_system = 0",
      );
      ids.forEach((notebookId, index) => update.run((index + 1) * 10, notebookId, user.id));
      return "ok" as const;
    });
    const result = transaction.immediate();
    if (result === "stale")
      return jsonError(409, "NOTEBOOK_ORDER_CHANGED", "笔记本列表已变化，请重试");
    if (result === "invalid")
      return jsonError(400, "INVALID_NOTEBOOK_ORDER", "必须提交全部自建笔记本且不能重复");
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    return json({ ok: true, ids });
  }

  if (!id && method === "GET") return json(listNotebooks(database, user.id));

  if (method === "POST" && !id) {
    const payload = await readOptionalJson<NotebookInput>(request, NOTEBOOK_BODY_MAX_BYTES);
    if (!payload.ok) return payload.response;
    const result = createNotebook(database, user.id, payload.value);
    if ("error" in result) return operationErrorResponse(result);
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    return json(result, 201);
  }

  if (id && !subresource && method === "PATCH") {
    const payload = await readOptionalJson<NotebookInput>(request, NOTEBOOK_BODY_MAX_BYTES);
    if (!payload.ok) return payload.response;
    const result = updateNotebook(database, user.id, id, payload.value);
    if ("error" in result) return operationErrorResponse(result);
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    return json(result);
  }

  if (id && !subresource && method === "DELETE") {
    const target = notebookDeletionTarget(database, user.id, id);
    if ("error" in target) return operationErrorResponse(target);
    const payloadResult = request.body
      ? await readOptionalJson<NotebookDeleteInput>(request, NOTEBOOK_BODY_MAX_BYTES)
      : null;
    if (payloadResult && !payloadResult.ok) return payloadResult.response;
    const payload = payloadResult?.value ?? null;
    if (request.body && (!payload || typeof payload !== "object" || Array.isArray(payload)))
      return jsonError(400, "INVALID_NOTEBOOK_DELETE_BODY", "删除笔记本的请求内容无效");
    const result = deleteNotebook(database, user.id, target, payload);
    if ("error" in result) return operationErrorResponse(result);
    publishWorkspaceChange(options, user.id, { resource: "notebooks" }, request);
    if (result.movedCount) publishWorkspaceChange(options, user.id, { resource: "notes" }, request);
    return json(result);
  }

  return null;
}
