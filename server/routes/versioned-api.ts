import { json, jsonError, toFullNote, type RouteContext } from "../core";
import { requireApiToken } from "../api-token";
import { listNotes, readNote } from "../note-query";
import { ensureEnvironmentUser, getAuthCredentials } from "./auth";
import { noteListInput, operationErrorResponse } from "./operation-response";
import type { Note, NoteSummary } from "../../shared/types";

function toApiNoteSummary(note: NoteSummary) {
  return {
    id: note.id,
    title: note.title,
    preview: note.preview,
    tags: note.tags,
    notebookId: note.notebookId,
    notebookName: note.notebookName,
    isFavorite: note.isFavorite,
    deletedAt: note.deletedAt,
    version: note.version,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function toApiNote(note: Note) {
  return { ...toApiNoteSummary(note), contentMarkdown: note.contentMarkdown };
}

export async function handleVersionedApiRoute(ctx: RouteContext): Promise<Response> {
  const { request, url, method, segments, options } = ctx;
  if (segments[1] !== "notes" || (segments.length !== 2 && segments.length !== 3))
    return jsonError(404, "NOT_FOUND", "接口不存在");

  const tokenError = requireApiToken(request, options.environment ?? {}, "xiangying-api", {
    database: options.database,
    clientAddress: options.clientAddress,
  });
  if (tokenError) return tokenError;
  if (method !== "GET")
    return jsonError(405, "METHOD_NOT_ALLOWED", "只读接口只支持 GET", { Allow: "GET" });

  const credentials = getAuthCredentials(options.environment);
  if (!credentials)
    return jsonError(
      503,
      "AUTH_NOT_CONFIGURED",
      "请先配置 XIANGYING_USERNAME 和 XIANGYING_PASSWORD",
    );

  const user = await ensureEnvironmentUser(options.database, credentials, options.realtime);
  if (segments.length === 2) {
    const page = listNotes(options.database, user.id, noteListInput(url.searchParams));
    if ("error" in page) return operationErrorResponse(page);
    return json({ ...page, notes: page.notes.map(toApiNoteSummary) });
  }

  const detail = readNote(options.database, user.id, segments[2]);
  return "error" in detail
    ? operationErrorResponse(detail)
    : json({ note: toApiNote(toFullNote(detail.note)) });
}
