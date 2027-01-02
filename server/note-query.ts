import { normalizeNoteId } from "../shared/note-id";
import { normalizeTag, parseTagQuery } from "../shared/tags";
import type { NoteSort, NoteView } from "../shared/types";
import {
  first,
  getNote,
  NOTE_LIST_SELECT,
  NOTE_PAGE_SIZE,
  NOTE_VIEWS,
  parseSearchTerms,
  type NoteRow,
  type SqliteDatabase,
  type SqlValue,
} from "./core";
import { NOTE_DETAIL_JOINS } from "./note-row";
import { NOTE_SEARCH_REVISION_KEY } from "./db";
import { operationError } from "./operation-error";
import {
  buildOptimizedNoteListPlan,
  buildNoteListPage,
  decodeNoteListCursor,
  hasMatchingLinkTitles,
  noteListOrder,
  type SearchSort,
} from "./routes/note-list";

const NOTE_SORTS: NoteSort[] = ["updated", "created"];

// HTTP 日期边界使用毫秒，notes.created_at 使用整秒，半开区间两端都向上取整。
export function creationRange(start: string | null | undefined, end: string | null | undefined) {
  if (!start || !end || !/^\d+$/.test(start) || !/^\d+$/.test(end)) return null;
  const from = Number(start),
    to = Number(end);
  return to > from && to <= 8640000000000000 && to - from <= 367 * 86400000
    ? { from: Math.ceil(from / 1000), to: Math.ceil(to / 1000) }
    : null;
}
export type NoteListInput = {
  createdFrom?: string | null;
  createdTo?: string | null;
  view?: string | null;
  query?: string | null;
  notebookId?: string | null;
  tag?: string | null;
  tags?: string[];
  tagMode?: string | null;
  sort?: string | null;
  includeTotal?: boolean;
  includeMatch?: boolean;
  cursor?: string | null;
  hasOffset?: boolean;
  limit?: string | number | null;
};

export function readNote(database: SqliteDatabase, userId: string, noteId: string) {
  const note = getNote(database, userId, normalizeNoteId(noteId));
  return note ? { note } : operationError("NOTE_NOT_FOUND", "笔记不存在");
}

export function listNotes(database: SqliteDatabase, userId: string, input: NoteListInput) {
  const view = input.view ?? "all";
  if (!NOTE_VIEWS.includes(view as NoteView))
    return operationError("INVALID_VIEW", "不支持的笔记视图");
  const query = input.query?.slice(0, 80) ?? "";
  const notebookId = input.notebookId ?? null;
  const rawTag = input.tag?.trim() ?? "";
  const rawTags = input.tags ?? [];
  if (rawTags.length > 20) return operationError("INVALID_ARGUMENT", "标签筛选最多包含 20 个标签");
  const parsedTags = rawTags.map((tag) => parseTagQuery(tag.startsWith("#") ? tag : `#${tag}`));
  const invalidTags = rawTags.filter((_, index) => !parsedTags[index]);
  if (invalidTags.length)
    return operationError("INVALID_ARGUMENT", "字段 tags 包含无效标签", {
      field: "tags",
      invalidTags,
    });
  const tagMode = input.tagMode ?? "all";
  if (tagMode !== "all" && tagMode !== "any")
    return operationError("INVALID_ARGUMENT", "tagMode 必须为 all 或 any");
  const explicitTagQuery = rawTag
    ? parseTagQuery(rawTag.startsWith("#") ? rawTag : `#${rawTag}`)
    : null;
  if (rawTag && !explicitTagQuery) {
    return operationError(
      "INVALID_ARGUMENT",
      "字段 tag 格式无效；标签只能包含中文、字母、数字、下划线或连字符，最多 40 个 UTF-16 code units",
      { field: "tag", invalidTags: [rawTag] },
    );
  }
  const tagQuery = parseTagQuery(query);
  const tagFilters = [
    ...new Set(
      [tagQuery, explicitTagQuery, ...parsedTags].filter((tag): tag is string => Boolean(tag)),
    ),
  ];
  const normalizedTagFilters = [...new Set(tagFilters.map(normalizeTag))];
  const conditions = ["n.user_id = ?"];
  const params: SqlValue[] = [userId];
  const rawSort = input.sort ?? "updated";
  if (rawSort !== "relevance" && !NOTE_SORTS.includes(rawSort as NoteSort))
    return operationError("INVALID_SORT", "不支持的笔记排序方式");
  const sort: SearchSort =
    rawSort === "relevance" && (!query.trim() || tagQuery) ? "updated" : (rawSort as SearchSort);
  const includeTotal = input.includeTotal ?? true;
  const includeMatch = input.includeMatch ?? false;
  const parsedSearch = query && !tagQuery ? parseSearchTerms(query) : null;
  const searchTokens = parsedSearch?.tokens ?? [];
  const filterNotebookIds: string[] = [];

  const created = creationRange(input.createdFrom, input.createdTo);
  if (input.createdFrom != null || input.createdTo != null) {
    if (!created) return operationError("INVALID_ARGUMENT", "创建时间范围无效");
    conditions.push("n.created_at >= ? AND n.created_at < ?");
    params.push(created.from, created.to);
  }
  if (view === "trash") conditions.push("n.deleted_at IS NOT NULL");
  else conditions.push("n.deleted_at IS NULL");
  if (view === "inbox") {
    const inbox = first<{ id: string }>(
      database,
      "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1 LIMIT 1",
      userId,
    );
    conditions.push("n.notebook_id = ?");
    const inboxId = inbox?.id ?? "";
    params.push(inboxId);
    filterNotebookIds.push(inboxId);
  }
  if (view === "favorites") conditions.push("n.is_favorite = 1");
  if (notebookId) {
    conditions.push("n.notebook_id = ?");
    params.push(notebookId);
    filterNotebookIds.push(notebookId);
  }
  if (parsedSearch) {
    if (parsedSearch.tokens.length === 0) return { notes: [], total: 0 };
  }
  const scope =
    sort === "relevance"
      ? new Bun.CryptoHasher("sha256")
          .update(
            JSON.stringify([
              userId,
              query,
              notebookId,
              view,
              normalizedTagFilters,
              tagMode,
              created,
            ]),
          )
          .digest("hex")
      : undefined;
  const cursor = decodeNoteListCursor(input.cursor ?? null, sort);
  if (input.cursor && !cursor) return operationError("INVALID_CURSOR", "笔记列表游标无效");
  if (cursor && sort === "relevance" && cursor.scope !== scope)
    return operationError("INVALID_CURSOR", "笔记列表游标与搜索条件不一致");
  if (input.hasOffset) return operationError("INVALID_OFFSET", "请使用游标分页");
  const rawLimit = input.limit;
  const pageLimit = rawLimit == null ? NOTE_PAGE_SIZE : Number(rawLimit);
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > NOTE_PAGE_SIZE)
    return operationError("INVALID_LIMIT", `每页数量必须介于 1 和 ${NOTE_PAGE_SIZE} 之间`);
  // Read the cursor revision, title matches and ranked rows from one snapshot.
  const searchResult = parsedSearch
    ? database.transaction(() => {
        const revision =
          sort === "relevance"
            ? first<{ value: string }>(
                database,
                "SELECT value FROM app_metadata WHERE key = ?",
                NOTE_SEARCH_REVISION_KEY,
              )!.value
            : undefined;
        if (cursor && sort === "relevance" && cursor.revision !== revision) {
          return operationError("SEARCH_CURSOR_STALE", "笔记搜索索引已变化，请从第一页重新搜索");
        }
        const plan = buildOptimizedNoteListPlan({
          userId: userId,
          view: view as NoteView,
          sort,
          notebookIds: filterNotebookIds,
          created,
          searchTokens,
          ftsTokens: parsedSearch.ftsTokens,
          shortTokens: parsedSearch.directTokens,
          normalizedTagFilters,
          tagMode,
          pageLimit,
          cursor: cursor ? { value: cursor.value, id: cursor.id } : null,
          includeTotal,
          includeMatch,
          includeLinkTitles: hasMatchingLinkTitles(
            database,
            userId,
            parsedSearch.ftsTokens,
            parsedSearch.directTokens,
          ),
        });
        if (!plan) return null;
        const resultRows = database.query(plan.sql).all(...plan.params) as (NoteRow & {
          tags_json: string;
          relevance_score: number;
          match_snippet?: string;
          search_total?: number;
        })[];
        return { resultRows, revision };
      })()
    : null;
  if (searchResult && "error" in searchResult) return searchResult;
  if (searchResult) {
    const { resultRows, revision } = searchResult;
    const rows = resultRows.filter((row) => row.id !== null);
    return buildNoteListPage(
      rows,
      pageLimit,
      sort,
      scope,
      searchTokens,
      normalizedTagFilters,
      includeMatch,
      includeTotal,
      includeTotal ? Number(resultRows[0]?.search_total ?? 0) : null,
      revision,
    );
  }
  if (normalizedTagFilters.length) {
    const tagConditions = normalizedTagFilters.map(
      () =>
        "EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id AND t.user_id = n.user_id AND t.tag_normalized = ?)",
    );
    conditions.push(`(${tagConditions.join(tagMode === "any" ? " OR " : " AND ")})`);
    params.push(...normalizedTagFilters);
  }
  // SQLite otherwise scans all active notes even for an empty favorites list.
  const source =
    view === "favorites" && !created && !filterNotebookIds.length
      ? "notes n INDEXED BY idx_notes_user_favorites_updated"
      : "notes n";
  let total: number | null = null;
  if (includeTotal) {
    // Count visible notes without probing the thumbnail table. A fixed notebook
    // needs one ownership check, otherwise enumerate the user's notebooks once.
    const countFrom = filterNotebookIds.length
      ? `${source} JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id`
      : source;
    const ownership = filterNotebookIds.length
      ? ""
      : " AND n.notebook_id IN (SELECT id FROM notebooks WHERE user_id = ?)";
    const row = first<{ count: number }>(
      database,
      `SELECT COUNT(*) AS count FROM ${countFrom} WHERE ${conditions.join(" AND ")}${ownership}`,
      ...params,
      ...(filterNotebookIds.length ? [] : [userId]),
    );
    total = Number(row?.count ?? 0);
    if (!total) return { notes: [], total };
  }
  if (cursor) {
    if (sort === "relevance") {
      if (typeof cursor.value !== "number" || !Number.isFinite(cursor.value))
        return operationError("INVALID_CURSOR", "笔记列表游标无效");
      conditions.push("(0 > ? OR (0 = ? AND n.id > ?))");
      params.push(cursor.value, cursor.value, cursor.id);
    } else {
      if (typeof cursor.value !== "number" || !Number.isSafeInteger(cursor.value))
        return operationError("INVALID_CURSOR", "笔记列表游标无效");
      const column = sort === "created" ? "n.created_at" : "n.updated_at";
      conditions.push(`(${column}, n.id) < (?, ?)`);
      params.push(cursor.value, cursor.id);
    }
  }
  const where = conditions.join(" AND ") || "1";
  const listStatement = database.query(`
    SELECT ${NOTE_LIST_SELECT}, 0 AS relevance_score
    FROM ${source} ${NOTE_DETAIL_JOINS} WHERE ${where} ORDER BY ${sort === "relevance" ? "n.id ASC" : noteListOrder(sort)} LIMIT ?
  `);
  const rows = listStatement.all(...params, pageLimit + 1) as (NoteRow & {
    tags_json: string;
    relevance_score: number;
  })[];
  return buildNoteListPage(
    rows,
    pageLimit,
    sort,
    scope,
    searchTokens,
    normalizedTagFilters,
    includeMatch,
    includeTotal,
    total,
  );
}
