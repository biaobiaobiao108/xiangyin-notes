import type { Overview, WordProgress } from "../shared/overview";
import type {
  ApiErrorPayload,
  ImageAssetSummary,
  Note,
  NoteSummary,
  NoteView,
  Notebook,
  User,
  NoteBacklinkCountsResponse,
  NoteBacklinksResponse,
  TaskSummary,
  KanbanCard,
  KanbanCardsResponse,
  KanbanStatus,
  KanbanPlacement,
  Memo,
  MemoFacets,
  SemanticSearchResponse,
  WorkspaceSession,
} from "../shared/types";
import { normalizeNoteId } from "../shared/note-id";
import type { GraphMatches, GraphPage, GraphReferencesPage } from "../shared/note-graph";
import { createUuid } from "./uuid";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RequestOptions = Pick<RequestInit, "keepalive" | "signal">;
type UpdateNoteOptions = RequestOptions & { response?: "summary" };

export const realtimeClientId = createUuid();

async function request<T>(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("X-Xiangying-Client-Id", realtimeClientId);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers, credentials: "include" });
  const payload = (await response.json().catch(() => null)) as
    (ApiErrorPayload & Record<string, unknown>) | null;
  if (!response.ok) {
    const error = payload?.error;
    throw new ApiError(
      response.status,
      error?.code ?? "REQUEST_FAILED",
      error?.message ?? "请求失败",
      payload ?? undefined,
    );
  }
  if (payload === null) {
    throw new ApiError(response.status, "INVALID_RESPONSE", "服务器返回了无效响应");
  }
  return payload as T;
}

export const api = {
  bootstrap: () => request<{ configured: boolean }>("/api/bootstrap"),
  workspaceSession: () => request<WorkspaceSession>("/api/bootstrap?session=1"),
  login: (payload: { username: string; password: string }) =>
    request<{ user: User }>("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST" }),
  me: () => request<{ user: User }>("/api/me"),
  overview: (timeZone: string, options?: RequestOptions) =>
    request<Overview>("/api/notes/overview?" + new URLSearchParams({ timeZone }), options),
  wordProgress: (options: RequestOptions) =>
    request<WordProgress>("/api/notes/word-progress", options),
  retryWordCount: () => request<WordProgress>("/api/notes/word-progress", { method: "POST" }),
  recentNotes: (ids: string[], options?: RequestOptions) =>
    request<{ notes: NoteSummary[] }>("/api/notes/summaries", {
      ...options,
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  reviewNote: (timeZone: string, offset: number, options?: RequestOptions) =>
    request<{ note: NoteSummary | null; total: number }>(
      "/api/notes/review?" + new URLSearchParams({ timeZone, offset: String(offset) }),
      options,
    ),
  noteActivity: (from: number, to: number, timeZone: string, options?: RequestOptions) =>
    request<{ days: { date: string; count: number }[] }>(
      "/api/notes/activity?" +
        new URLSearchParams({ from: String(from), to: String(to), timeZone }),
      options,
    ),
  listNotes: (
    params: {
      view: NoteView;
      query?: string;
      notebookId?: string;
      cursor?: string;
      created?: { from: number; to: number } | null;
      limit?: number;
      includeTotal?: boolean;
    },
    options?: RequestOptions,
  ) => {
    const search = new URLSearchParams({ view: params.view });
    if (params.query) search.set("query", params.query);
    if (params.notebookId) search.set("notebookId", params.notebookId);
    if (params.cursor) search.set("cursor", params.cursor);
    if (params.created) {
      search.set("createdFrom", String(params.created.from));
      search.set("createdTo", String(params.created.to));
      search.set("sort", "created");
    }
    if (params.limit) search.set("limit", String(params.limit));
    if (params.includeTotal === false) search.set("includeTotal", "0");
    return request<{
      notes: NoteSummary[];
      total?: number;
      hasMore?: boolean;
      nextCursor?: string;
    }>(`/api/notes?${search.toString()}`, options);
  },
  semanticSearch: (
    params: { query: string; view: NoteView; notebookId?: string },
    options?: RequestOptions,
  ) =>
    request<SemanticSearchResponse>("/api/notes/semantic-search", {
      ...options,
      method: "POST",
      body: JSON.stringify(params),
    }),
  getNote: (id: string, options?: RequestOptions) =>
    request<{ note: Note }>(`/api/notes/${id}`, options),
  getNoteSummary: (id: string, options?: RequestOptions) =>
    request<{ note: NoteSummary }>(`/api/notes/${id}?response=summary`, options),
  listMemos: (
    params: {
      query?: string;
      tag?: string;
      from?: number;
      to?: number;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions,
  ) => {
    const search = new URLSearchParams();
    if (params.query) search.set("query", params.query);
    if (params.tag) search.set("tag", params.tag);
    if (params.from !== undefined) search.set("from", String(params.from));
    if (params.to !== undefined) search.set("to", String(params.to));
    if (params.cursor) search.set("cursor", params.cursor);
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    const query = search.toString();
    return request<{ memos: Memo[]; nextCursor: string | null }>(
      `/api/memos${query ? `?${query}` : ""}`,
      options,
    );
  },
  getMemoFacets: (
    params: {
      from: number;
      to: number;
      timeZone: string;
      query?: string;
      tag?: string;
    },
    options?: RequestOptions,
  ) => {
    const search = new URLSearchParams({
      from: String(params.from),
      to: String(params.to),
      timeZone: params.timeZone,
    });
    if (params.query) search.set("query", params.query);
    if (params.tag) search.set("tag", params.tag);
    return request<MemoFacets>(`/api/memos/facets?${search.toString()}`, options);
  },
  createMemo: (payload: { id?: string; contentMarkdown: string; createdAt?: number }) =>
    request<{ memo: Memo }>("/api/memos", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateMemo: (id: string, payload: { version: number; contentMarkdown: string }) =>
    request<{ memo: Memo }>(`/api/memos/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  convertMemo: (id: string, version: number) =>
    request<{ note: Note }>(`/api/memos/${id}/convert`, {
      method: "POST",
      body: JSON.stringify({ version }),
    }),
  deleteMemo: (id: string, version: number) =>
    request<{ ok: true }>(`/api/memos/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ version }),
    }),
  getWikiNoteTitles: (ids: string[], signal?: AbortSignal) => {
    const search = new URLSearchParams(ids.map((id) => ["id", normalizeNoteId(id)]));
    return request<{ notes: Array<{ id: string; title: string }> }>(
      `/api/wiki-notes/titles?${search}`,
      { signal },
    );
  },
  searchWikiNoteTitles: (query: string, signal?: AbortSignal) => {
    const search = new URLSearchParams({ query });
    return request<{
      matches: Array<{ id: string; title: string; notebookName: string }>;
      exactMatch: boolean;
    }>(`/api/wiki-notes/suggestions?${search.toString()}`, { signal });
  },
  uploadAsset: (file: File) =>
    request<{ asset: ImageAssetSummary }>("/api/assets", {
      method: "POST",
      body: (() => {
        const formData = new FormData();
        formData.append("file", file, file.name);
        return formData;
      })(),
    }),
  createNote: (payload: {
    id?: string;
    title?: string;
    contentMarkdown?: string;
    notebookId?: string;
    kanbanStatus?: KanbanStatus;
  }) => request<{ note: Note }>("/api/notes", { method: "POST", body: JSON.stringify(payload) }),
  updateNote: (
    id: string,
    payload: {
      version: number;
      title?: string;
      contentMarkdown?: string;
      notebookId?: string;
      isFavorite?: boolean;
      deleted?: boolean;
    },
    options?: UpdateNoteOptions,
  ) => {
    const { response: responseMode, ...requestOptions } = options ?? {};
    const path =
      responseMode === "summary" ? `/api/notes/${id}?response=summary` : `/api/notes/${id}`;
    return request<{
      note: Note | NoteSummary;
    }>(path, {
      method: "PATCH",
      body: JSON.stringify(payload),
      ...requestOptions,
    });
  },
  moveNotesToTrash: (notes: Array<{ id: string; version: number }>) =>
    request<{ ok: true; deletedIds: string[] }>("/api/notes/batch", {
      method: "PATCH",
      body: JSON.stringify({ notes }),
    }),
  restoreNotes: (notes: Array<{ id: string; version: number }>) =>
    request<{ ok: true; restoredIds: string[] }>("/api/notes/batch", {
      method: "PATCH",
      body: JSON.stringify({ notes, deleted: false }),
    }),
  deleteNote: (id: string, version: number) =>
    request<{ ok: true }>(`/api/notes/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ version }),
    }),
  deleteNotes: (notes: Array<{ id: string; version: number }>) =>
    request<{ ok: true; deletedIds: string[] }>("/api/notes/batch", {
      method: "DELETE",
      body: JSON.stringify({ notes }),
    }),
  trashSnapshot: () => request<{ total: number; revision: string }>("/api/trash"),
  emptyTrash: (revision: string) =>
    request<{ ok: true; deletedCount: number }>("/api/trash", {
      method: "DELETE",
      headers: { "X-Trash-Revision": revision },
    }),
  listNotebooks: (options?: RequestOptions) =>
    request<{ notebooks: Notebook[] }>("/api/notebooks", options),
  listTasks: (
    params: {
      status: "open" | "done" | "all";
      notebookId?: string;
      limit?: number;
      cursor?: string;
    },
    options?: RequestOptions,
  ) => {
    const search = new URLSearchParams({ status: params.status });
    if (params.notebookId) search.set("notebookId", params.notebookId);
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.cursor) search.set("cursor", params.cursor);
    return request<{
      tasks: TaskSummary[];
      total?: number;
      nextCursor: string | null;
    }>(`/api/tasks?${search.toString()}`, options);
  },
  toggleTask: (payload: {
    noteId: string;
    version: number;
    ordinal: number;
    text: string;
    completed: boolean;
  }) =>
    request<{ note: Note }>("/api/tasks/toggle", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  createNotebook: (payload: { name: string; color?: string; icon?: string }) =>
    request<{ notebook: Notebook }>("/api/notebooks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateNotebook: (
    id: string,
    payload: { name?: string; color?: string; icon?: string; expectedUpdatedAt: number },
  ) =>
    request<{ notebook: Notebook }>(`/api/notebooks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteNotebook: (id: string, expectedNoteCount?: number, trackedNoteIds?: string[]) =>
    request<{
      ok: true;
      movedNotes?: Array<{ id: string; previousVersion: number; version: number }>;
    }>(`/api/notebooks/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedNoteCount, trackedNoteIds }),
    }),
  reorderNotebooks: (ids: string[], expectedIds: string[]) =>
    request<{ ok: true; ids: string[] }>("/api/notebooks/reorder", {
      method: "PATCH",
      body: JSON.stringify({ ids, expectedIds }),
    }),
  getGraph: (id: string, offset: number, visible: string[], signal: AbortSignal) =>
    request<GraphPage>(
      `/api/notes/${id}/graph?offset=${offset}`,
      visible.length ? { method: "POST", body: JSON.stringify({ visible }), signal } : { signal },
    ),
  getGraphTags: (id: string, signal: AbortSignal) =>
    request<GraphPage>(`/api/notes/${id}/graph?tags`, { signal }),
  getGraphMatches: (id: string, tag: string | undefined, offset: number, signal: AbortSignal) =>
    request<GraphMatches>(
      `/api/notes/${id}/graph?${tag === undefined ? "related" : "tag=" + encodeURIComponent(tag)}&offset=${offset}`,
      { signal },
    ),
  getGraphReferences: (id: string, offset: number, signal: AbortSignal, version?: string | null) =>
    request<GraphReferencesPage>(
      `/api/notes/${id}/graph?references&offset=${offset}${version ? `&version=${encodeURIComponent(version)}` : ""}`,
      { signal },
    ),
  getGraphMentions: (id: string, signal: AbortSignal, cursor?: string) =>
    request<Pick<NoteBacklinksResponse, "unlinkedMentions" | "nextCursor" | "outgoingMentions">>(
      `/api/notes/${id}/backlinks?mentionsOnly=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      { signal },
    ),
  getBacklinkCounts: (noteId: string, options?: RequestOptions) =>
    request<NoteBacklinkCountsResponse>(`/api/notes/${noteId}/backlink-counts`, options),
  linkMention: (
    targetNoteId: string,
    payload: {
      sourceNoteId: string;
      sourceVersion: number;
      matchStart: number;
      matchEnd: number;
      matchText: string;
    },
  ) =>
    request<{ ok: true }>(`/api/notes/${targetNoteId}/link-mention`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listKanbanCards: (
    params?: { notebookId?: string; status?: KanbanStatus; limit?: number; cursor?: string },
    options?: RequestOptions,
  ) => {
    const search = new URLSearchParams();
    if (params?.notebookId) search.set("notebookId", params.notebookId);
    if (params?.status) search.set("status", params.status);
    if (params?.limit !== undefined) search.set("limit", String(params.limit));
    if (params?.cursor) search.set("cursor", params.cursor);
    const query = search.toString();
    return request<KanbanCardsResponse>(`/api/kanban${query ? `?${query}` : ""}`, options);
  },
  addKanbanCard: (payload: { noteId: string; status?: KanbanStatus; sortOrder?: number }) =>
    request<{ card: KanbanCard }>("/api/kanban/cards", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateKanbanCard: (
    noteId: string,
    payload: KanbanPlacement & { status: KanbanStatus; expectedUpdatedAt: number },
  ) =>
    request<{ card: KanbanCard; reordered?: boolean }>(`/api/kanban/cards/${noteId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteKanbanCard: (noteId: string, expectedUpdatedAt: number) =>
    request<{ ok: true; noteId: string }>(`/api/kanban/cards/${noteId}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedUpdatedAt }),
    }),
};
