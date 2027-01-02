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
  coversActiveNotes,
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
        const matchAll =
          sort !== "relevance" &&
          view !== "trash" &&
          searchTokens.length === 1 &&
          coversActiveNotes(database, searchTokens[0], parsedSearch.directTokens.length > 0);
        const plan = buildOptimizedNoteListPlan({
          matchAll,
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
          includeLinkTitles:
            !matchAll &&
            hasMatchingLinkTitles(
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
  const planTags =
    includeTotal && normalizedTagFilters.length > 0 && view === "all" && !created && !notebookId;
  const readPage = () => {
    // SQLite otherwise scans all active notes even for an empty favorites list.
    let source =
      view === "favorites" && !created && !filterNotebookIds.length
        ? "notes n INDEXED BY idx_notes_user_favorites_updated"
        : "notes n";
    const plan: TagScan = planTags
      ? planTagScan(database, userId, normalizedTagFilters, tagMode)
      : { kind: "probe", tags: normalizedTagFilters };
    if (plan.kind === "empty") return { notes: [], total: 0 };
    if (plan.kind === "seed") {
      source = "note_tags seed CROSS JOIN notes n ON n.id = seed.note_id";
      conditions.push("seed.user_id = ? AND seed.tag_normalized = ?");
      params.push(userId, plan.seed);
    }
    const { tags } = plan;
    const probes = tags.map(
      () =>
        "EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id AND t.user_id = n.user_id AND t.tag_normalized = ?)",
    );
    const tagWhere = probes.length
      ? ` AND (${probes.join(tagMode === "any" ? " OR " : " AND ")})`
      : "";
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
      // Merge sorted note IDs for dense counts. For the page itself the date
      // index can stop at LIMIT without materializing every matching ID.
      const visible = `FROM ${countFrom} WHERE ${conditions.join(" AND ")}${ownership}`;
      const bindings = filterNotebookIds.length ? params : [...params, userId];
      const countRows = (from: string, values: SqlValue[]) =>
        database
          .query<{ count: number }, SqlValue[]>(`SELECT count(*) AS count ${from}`)
          .get(...values)!.count;
      if (plan.kind === "merge") {
        const ids = tags.map(
          () => "SELECT note_id FROM note_tags WHERE user_id=? AND tag_normalized=?",
        );
        const mergedIds =
          ids.join(tagMode === "all" ? " INTERSECT " : " UNION ") + " ORDER BY note_id";
        const tagParams = tags.flatMap((tag) => [userId, tag]);
        // When every note is visible, the FK already proves membership. Stream
        // the merge directly into COUNT rather than rebuilding an IN index.
        total =
          countRows(visible, bindings) === plan.noteCount
            ? (plan.singleHits ?? countRows(`FROM (${mergedIds})`, tagParams))
            : countRows(`${visible} AND n.id IN (${mergedIds})`, [...bindings, ...tagParams]);
      } else {
        total = countRows(visible + tagWhere, [...bindings, ...tags]);
      }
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
    const where = conditions.join(" AND ") + tagWhere;
    const listStatement = database.query(`
      SELECT ${NOTE_LIST_SELECT}, 0 AS relevance_score
      FROM ${source} ${NOTE_DETAIL_JOINS} WHERE ${where}
      ORDER BY ${sort === "relevance" ? "n.id ASC" : noteListOrder(sort)} LIMIT ?
    `);
    const rows = listStatement.all(...params, ...tags, pageLimit + 1) as (NoteRow & {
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
  };
  return planTags ? database.transaction(readPage)() : readPage();
}

type TagScan =
  | { kind: "empty" }
  | { kind: "probe"; tags: string[] }
  | { kind: "merge"; tags: string[]; noteCount: number; singleHits?: number }
  | { kind: "seed"; seed: string; tags: string[] };

// Plan from the covering index in the same snapshot as the page. A tag
// covers every note only if its distinct FK count equals ALL notes, including
// trash and other owners. The visibility checks always remain in the query.
function planTagScan(
  database: SqliteDatabase,
  userId: string,
  tags: string[],
  mode: "all" | "any",
): TagScan {
  const { count } = database
    .query<{ count: number }, []>("SELECT count(*) AS count FROM notes")
    .get()!;
  const frequency = database.query<{ hits: number }, [string, string]>(
    "SELECT count(*) AS hits FROM note_tags WHERE user_id=? AND tag_normalized=?",
  );
  const ranked = tags
    .map((tag) => ({ tag, hits: frequency.get(userId, tag)!.hits }))
    .sort((a, b) => a.hits - b.hits);
  if (mode === "any") ranked.reverse();
  const first = ranked[0];
  if (!first.hits) return { kind: "empty" };
  if (mode === "any" && first.hits === count) return { kind: "probe", tags: [] };
  const remaining = ranked
    .filter(({ hits }) => (mode === "all" ? hits < count : hits > 0))
    .map(({ tag }) => tag);
  if (!remaining.length) return { kind: "probe", tags: [] };
  // Compare random UUID lookups with one index scan. A union cannot be
  // driven by just one tag unless all other terms were empty.
  if ((mode === "all" || remaining.length === 1) && first.hits * Math.log2(count + 1) < count)
    return { kind: "seed", seed: first.tag, tags: remaining.slice(1) };
  return {
    kind: "merge",
    tags: remaining,
    noteCount: count,
    singleHits: remaining.length === 1 ? first.hits : undefined,
  };
}
