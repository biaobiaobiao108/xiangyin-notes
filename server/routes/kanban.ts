import { json, readOptionalJson, type RouteContext, type UserRow } from "../core";
import {
  addKanbanCard,
  listKanbanCards,
  removeKanbanCard,
  updateKanbanCard,
  type KanbanAddInput,
  type KanbanUpdateInput,
} from "../kanban";
import { operationError } from "../operation-error";
import { publishWorkspaceChange } from "../realtime";
import { operationErrorResponse } from "./operation-response";

export async function handleKanbanRoute(
  ctx: RouteContext,
  user: UserRow,
): Promise<Response | null> {
  const { request, url, method, segments, options } = ctx;
  const { database } = options;
  const [resource, id, noteId] = segments;
  if (resource !== "kanban") return null;

  if ((!id || id === "cards") && method === "GET") {
    const result = listKanbanCards(database, user.id, {
      notebookId: url.searchParams.get("notebookId"),
      noteId: url.searchParams.get("noteId"),
      status: url.searchParams.get("status"),
      limit: url.searchParams.get("limit"),
      cursor: url.searchParams.get("cursor"),
    });
    return "error" in result ? operationErrorResponse(result) : json(result);
  }

  if ((!id || id === "cards") && method === "POST") {
    const payload = await readOptionalJson<KanbanAddInput>(request, 64 * 1024);
    if (!payload.ok) return payload.response;
    const result = addKanbanCard(database, user.id, payload.value);
    if ("error" in result) return operationErrorResponse(result);
    if (!result.created)
      return operationErrorResponse({
        ...operationError("KANBAN_CARD_EXISTS", "笔记已在看板中"),
        card: result.card,
      });
    publishWorkspaceChange(
      options,
      user.id,
      { resource: "notes", noteId: result.card.noteId },
      request,
    );
    return json({ card: result.card }, 201);
  }

  if (id === "cards" && noteId && method === "PATCH") {
    const payload = await readOptionalJson<KanbanUpdateInput>(request, 64 * 1024);
    if (!payload.ok) return payload.response;
    const result = updateKanbanCard(database, user.id, noteId, payload.value);
    if ("error" in result) return operationErrorResponse(result);
    publishWorkspaceChange(options, user.id, { resource: "notes", noteId }, request);
    return json(result);
  }

  if (id === "cards" && noteId && method === "DELETE") {
    const payload = await readOptionalJson<{ expectedUpdatedAt?: unknown }>(request, 1024);
    if (!payload.ok) return payload.response;
    const result = removeKanbanCard(database, user.id, noteId, payload.value);
    if ("error" in result) return operationErrorResponse(result);
    publishWorkspaceChange(options, user.id, { resource: "notes", noteId }, request);
    return json(result);
  }

  return null;
}
