import { json } from "../core";
import type { NoteListInput } from "../note-query";

const errorStatuses = new Map<string, number>([
  ["NOT_FOUND", 404],
  ["NOTE_NOT_FOUND", 404],
  ["NOTEBOOK_NOT_FOUND", 404],
  ["KANBAN_CARD_CHANGED", 409],
  ["KANBAN_CARD_EXISTS", 409],
  ["KANBAN_POSITION_CHANGED", 409],
  ["NOTE_EXISTS", 409],
  ["NOTE_IN_TRASH", 409],
  ["NOTEBOOK_CHANGED", 409],
  ["NOTEBOOK_COUNT_MISMATCH", 409],
  ["NOTEBOOK_EXISTS", 409],
  ["SEARCH_CURSOR_STALE", 409],
  ["VERSION_CONFLICT", 409],
  ["NOTE_TOO_LARGE", 413],
  ["NO_INBOX", 500],
]);

export function operationErrorResponse<T extends { error: { code: string } }>(result: T) {
  return json(result, errorStatuses.get(result.error.code) ?? 400);
}

export function noteListInput(params: URLSearchParams): NoteListInput {
  return {
    isolated: params.get("isolated") === "true",
    createdFrom: params.get("createdFrom"),
    createdTo: params.get("createdTo"),
    view: params.get("view"),
    query: params.get("query"),
    notebookId: params.get("notebookId"),
    tag: params.get("tag"),
    tags: params.getAll("tags"),
    tagMode: params.get("tagMode"),
    sort: params.get("sort"),
    includeTotal: params.get("includeTotal") !== "0",
    includeMatch: params.get("includeMatch") === "1",
    cursor: params.get("cursor"),
    hasOffset: params.has("offset"),
    limit: params.get("limit"),
  };
}
