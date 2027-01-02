import type { NoteSort, NoteSummary, NoteView } from "../../shared/types";
import { NOTE_LIST_SELECT, parseIndexedTags, toNote, type NoteRow, type SqlValue } from "../core";
import type { SqliteDatabase } from "../db";
import { shortSearchToken } from "../note-search";
import { buildFtsMatchQuery, normalizeSearchTitle, searchContains } from "../search-text";

export type SearchSort = NoteSort | "relevance";
type NoteListCursor = {
  sort: SearchSort;
  value: number;
  id: string;
  scope?: string;
  revision?: string;
};

function encodeNoteListCursor(cursor: NoteListCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function decodeNoteListCursor(value: string | null, sort: SearchSort) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<NoteListCursor>;
    if (parsed.sort !== sort || typeof parsed.id !== "string" || !parsed.id) return null;
    if (typeof parsed.value !== "number") return null;
    if (sort === "relevance" ? !Number.isFinite(parsed.value) : !Number.isSafeInteger(parsed.value))
      return null;
    return parsed as NoteListCursor;
  } catch {
    return null;
  }
}

export function noteListOrder(sort: NoteSort) {
  if (sort === "created") return "n.created_at DESC, n.id DESC";
  return "n.updated_at DESC, n.id DESC";
}

type OptimizedNoteListPlan = {
  sql: string;
  params: SqlValue[];
};

function linkTitleLookup(titleIndex: "notes_fts" | "notes_title_short_fts") {
  // Start with matching target titles, then look up their incoming UUID links.
  return `
    FROM ${titleIndex}
    CROSS JOIN notes target ON target.rowid = ${titleIndex}.rowid
    CROSS JOIN note_links link INDEXED BY idx_note_links_search_source
      ON link.user_id = target.user_id AND link.target_note_id = target.id
    WHERE ${titleIndex} MATCH ? AND target.user_id = ?
      AND target.deleted_at IS NULL AND link.has_plain_link = 1
  `;
}

// Merge rowids in order and stop at the first gap. Separate EXCEPTs keep
// both FTS cursors streaming. A gap falls back to the complete search,
// including matches from overflow text and linked titles.
export function coversActiveNotes(database: SqliteDatabase, term: string, short: boolean) {
  const active = "SELECT rowid FROM notes NOT INDEXED WHERE deleted_at IS NULL";
  if (short) {
    const token = shortSearchToken(term);
    return !database
      .query(
        `${active}
      EXCEPT SELECT rowid FROM notes_short_fts WHERE notes_short_fts MATCH ?
      EXCEPT SELECT rowid FROM notes_title_short_fts WHERE notes_title_short_fts MATCH ?
      ORDER BY 1 LIMIT 1`,
      )
      .get(token, token);
  }
  return !database
    .query(
      `${active}
      EXCEPT SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?
      ORDER BY 1 LIMIT 1`,
    )
    .get(buildFtsMatchQuery([term]));
}

export function hasMatchingLinkTitles(
  database: SqliteDatabase,
  userId: string,
  ftsTokens: string[],
  shortTokens: string[],
) {
  if (
    !database
      .query("SELECT 1 FROM note_links WHERE user_id = ? AND has_plain_link = 1 LIMIT 1")
      .get(userId)
  )
    return false;

  const longLookup = database.query(`SELECT 1 ${linkTitleLookup("notes_fts")} LIMIT 1`);
  if (ftsTokens.some((term) => longLookup.get(`title : ${buildFtsMatchQuery([term])}`, userId)))
    return true;
  const shortLookup = database.query(
    `SELECT 1 ${linkTitleLookup("notes_title_short_fts")} LIMIT 1`,
  );
  return shortTokens.some((term) => shortLookup.get(shortSearchToken(term), userId));
}

export function buildOptimizedNoteListPlan(input: {
  userId: string;
  view: NoteView;
  sort: SearchSort;
  notebookIds: string[];
  created: { from: number; to: number } | null;
  searchTokens: string[];
  ftsTokens: string[];
  shortTokens: string[];
  normalizedTagFilters: string[];
  tagMode: "all" | "any";
  pageLimit: number;
  cursor: { value: number | string; id: string } | null;
  includeTotal: boolean;
  includeMatch: boolean;
  includeLinkTitles: boolean;
  matchAll: boolean;
}): OptimizedNoteListPlan | null {
  const {
    userId,
    view,
    sort,
    notebookIds,
    searchTokens,
    matchAll,
    normalizedTagFilters,
    tagMode,
    pageLimit,
    cursor,
    includeTotal,
    includeMatch,
    includeLinkTitles,
  } = input;
  const ftsTokens = matchAll ? [] : input.ftsTokens;
  const shortTokens = matchAll ? [] : input.shortTokens;
  if (searchTokens.length === 0) return null;

  const noteConditions = [
    "n.user_id = ?",
    ...(view === "trash" ? ["n.deleted_at IS NOT NULL"] : ["n.deleted_at IS NULL"]),
  ];
  // Trashed notes are excluded from both FTS indexes; trash-view search scans
  // them directly so the result set matches the indexed path.
  const trashSearch = view === "trash";
  const trashTokens = trashSearch ? [...ftsTokens, ...shortTokens] : [];
  const trashPredicateFor = (alias: string) =>
    `(instr(${alias}.title_normalized, ?) > 0 OR search_contains(COALESCE(${alias}.search_text, ${alias}.content_markdown), ?))`;
  const trashConditions = trashTokens.map(() => trashPredicateFor("n"));
  const trashTokenParams = trashTokens.flatMap((term) => [normalizeSearchTitle(term), term]);
  const trashScoreParams = trashTokens.map((term) => normalizeSearchTitle(term));
  const trashScore = trashTokens
    .map(() => "(CASE WHEN instr(n.title_normalized, ?) > 0 THEN -8.0 ELSE 0 END)")
    .join(" + ");
  const noteParams: SqlValue[] = [userId];
  if (view === "favorites") noteConditions.push("n.is_favorite = 1");
  for (const notebookId of notebookIds) {
    noteConditions.push("n.notebook_id = ?");
    noteParams.push(notebookId);
  }
  if (input.created) {
    noteConditions.push("n.created_at >= ? AND n.created_at < ?");
    noteParams.push(input.created.from, input.created.to);
  }
  const isRanked = sort === "relevance";

  const tagConditions = normalizedTagFilters.map(
    () => `EXISTS (
      SELECT 1 FROM note_tags t
      WHERE t.note_id = n.id
        AND t.user_id = n.user_id
        AND t.tag_normalized = ?
    )`,
  );
  const tagWhere = tagConditions.length
    ? `(${tagConditions.join(tagMode === "any" ? " OR " : " AND ")})`
    : "";
  const tagParams: SqlValue[] = [...normalizedTagFilters];
  const ftsQuery = ftsTokens.length ? buildFtsMatchQuery(ftsTokens) : "";

  const shortCtes: string[] = [];
  const shortParams: SqlValue[] = [];
  (trashSearch ? [] : shortTokens).forEach((term, index) => {
    // Stream the outer rowids. Other terms are probed repeatedly and need a reusable index.
    const stream = index === 0 && !ftsTokens.length && !includeLinkTitles;
    shortCtes.push(`short_matches_${index} AS ${stream ? "NOT MATERIALIZED" : "MATERIALIZED"} (
      SELECT rowid FROM notes_short_fts WHERE notes_short_fts MATCH ?
      UNION
      SELECT rowid FROM notes_title_short_fts WHERE notes_title_short_fts MATCH ?
      UNION
      SELECT overflow_note.rowid FROM notes_short_overflow overflow
      JOIN notes overflow_note ON overflow_note.id = overflow.note_id
      WHERE overflow.user_id = ?
        AND overflow_note.rowid NOT IN (SELECT rowid FROM notes_short_fts WHERE notes_short_fts MATCH ?)
        AND search_contains(COALESCE(overflow_note.search_text, overflow_note.content_markdown), ?)
    )`);
    const token = shortSearchToken(term);
    shortParams.push(token, token, userId, token, term);
  });
  const shortMatches = (indexes: number[]) =>
    indexes
      .map(
        (index) =>
          `EXISTS (SELECT 1 FROM short_matches_${index} short_match WHERE short_match.rowid = n.rowid)`,
      )
      .join(" AND ");

  const sortColumn = sort === "created" ? "created_at" : "updated_at";
  const shortScoreParams = shortTokens.map((term) => normalizeSearchTitle(term));
  const shortScore = shortTokens
    .map(() => "(CASE WHEN instr(n.title_normalized, ?) > 0 THEN -8.0 ELSE 0 END)")
    .join(" + ");
  const scoreExpression = trashSearch
    ? trashScore
    : isRanked
      ? [ftsTokens.length ? "bm25(notes_fts, 8.0, 1.0)" : "", shortScore ? `(${shortScore})` : ""]
          .filter(Boolean)
          .join(" + ")
      : "";
  const usesFts = !trashSearch && ftsTokens.length > 0;
  const otherShortIndexes = trashSearch
    ? []
    : shortTokens.map((_, index) => index).slice(usesFts ? 0 : 1);
  const conditions = [
    ...(usesFts ? ["notes_fts MATCH ?"] : []),
    ...noteConditions,
    ...trashConditions,
    ...(otherShortIndexes.length ? [shortMatches(otherShortIndexes)] : []),
    ...(tagWhere ? [tagWhere] : []),
  ];
  const candidateValue = isRanked
    ? `${scoreExpression || "0"} AS score`
    : `n.${sortColumn} AS sort_value`;
  // Keep short-word hits on the outer side. SQLite otherwise walks every active note to probe a temporary index.
  const candidateFrom =
    trashSearch || matchAll
      ? "notes n"
      : usesFts
        ? "notes_fts JOIN notes n ON n.rowid = notes_fts.rowid"
        : `short_matches_0 short_source ${view === "all" && !notebookIds.length ? "CROSS JOIN" : "JOIN"} notes n ON n.rowid = short_source.rowid`;
  const directCteName = includeLinkTitles ? "direct_candidates" : "candidates";
  // Preserve shared candidates and evaluate bm25 inside the FTS query.
  const materialize = (includeTotal && !matchAll) || includeLinkTitles || (isRanked && usesFts);
  const candidateCte = `${directCteName} AS ${materialize ? "MATERIALIZED" : "NOT MATERIALIZED"} (
    SELECT n.rowid AS note_rowid, n.id AS note_id, ${candidateValue}, NULL AS matched_link_title
    FROM ${candidateFrom}
    WHERE ${conditions.join(" AND ")}
  )`;
  const linkCtes: string[] = [];
  const linkParams: SqlValue[] = [];
  if (includeLinkTitles) {
    const terms = [...new Set(ftsTokens), ...new Set(shortTokens)];
    const needsTermCoverage = terms.length > 1;
    const termHits: string[] = [];
    const remainingTerms: string[] = [];
    const remainingParams: SqlValue[] = [];
    for (const [index, term] of terms.entries()) {
      const shortIndex = shortTokens.indexOf(term);
      const short = shortIndex >= 0;
      const match = short ? shortSearchToken(term) : buildFtsMatchQuery([term]);
      const titleIndex = short ? "notes_title_short_fts" : "notes_fts";
      termHits.push(`
        SELECT link.source_note_id, ${index} AS token, target.title
        ${linkTitleLookup(titleIndex)}
      `);
      linkParams.push(short ? match : `title : ${match}`, userId);
      if (needsTermCoverage) {
        // Build each term's direct match set once, even for high-fanout links.
        if (trashSearch) {
          remainingTerms.push(
            `(instr(link_sources.tokens, ',${index},') > 0 OR EXISTS (SELECT 1 FROM notes tn WHERE tn.rowid = n.rowid AND ${trashPredicateFor("tn")}))`,
          );
          remainingParams.push(normalizeSearchTitle(term), term);
        } else {
          const directMatches = short
            ? `SELECT rowid FROM short_matches_${shortIndex}`
            : "SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?";
          remainingTerms.push(
            `(instr(link_sources.tokens, ',${index},') > 0 OR n.rowid IN (${directMatches}))`,
          );
          if (!short) remainingParams.push(match);
        }
      }
    }

    linkCtes.push(
      `link_sources AS MATERIALIZED (
        SELECT source_note_id, min(title) AS matched_link_title
               ${needsTermCoverage ? ", ',' || group_concat(DISTINCT token) || ',' AS tokens" : ""}
        FROM (${termHits.join(" UNION ALL ")})
        GROUP BY source_note_id
      )`,
      `candidates AS MATERIALIZED (
        SELECT * FROM direct_candidates
        UNION ALL
        SELECT n.rowid, n.id, ${isRanked ? "0" : `n.${sortColumn}`}, link_sources.matched_link_title
        FROM link_sources
        CROSS JOIN notes n ON n.id = link_sources.source_note_id
        WHERE ${noteConditions.join(" AND ")}
          ${tagWhere ? `AND ${tagWhere}` : ""}
          AND n.rowid NOT IN (SELECT note_rowid FROM direct_candidates)
          ${needsTermCoverage ? `AND ${remainingTerms.join(" AND ")}` : ""}
      )`,
    );
    linkParams.push(...noteParams, ...tagParams, ...remainingParams);
  }

  const topCte = isRanked
    ? `top AS MATERIALIZED (
        SELECT note_rowid, note_id, score, matched_link_title
        FROM candidates
        ${cursor ? "WHERE (score > ? OR (score = ? AND note_id > ?))" : ""}
        ORDER BY score ASC, note_id ASC
        LIMIT ?
      )`
    : `top AS MATERIALIZED (
        SELECT note_rowid, note_id, sort_value, matched_link_title
        FROM candidates
        ${cursor ? "WHERE (sort_value, note_id) < (?, ?)" : ""}
        ORDER BY sort_value DESC, note_id DESC
        LIMIT ?
      )`;

  const withParts = [...shortCtes, candidateCte, ...linkCtes, topCte];
  const candidateParams: SqlValue[] = [
    ...(trashSearch
      ? isRanked
        ? trashScoreParams
        : []
      : isRanked && shortTokens.length
        ? shortScoreParams
        : []),
    ...(usesFts ? [ftsQuery] : []),
    ...noteParams,
    ...(trashSearch ? trashTokenParams : []),
    ...tagParams,
  ];
  const cursorParams: SqlValue[] = cursor
    ? isRanked
      ? [cursor.value, cursor.value, cursor.id]
      : [cursor.value, cursor.id]
    : [];
  // The totals LEFT JOIN can return a row with no note when the page is empty.
  const matchSelect = includeMatch
    ? `, CASE WHEN n.id IS NOT NULL
        THEN COALESCE(top.matched_link_title, search_snippet(COALESCE(n.search_text, n.content_markdown), ?))
      END AS match_snippet`
    : "";
  const detailParams: SqlValue[] = includeMatch ? [JSON.stringify(searchTokens)] : [];
  const detailOrder = isRanked ? "top.score ASC, n.id ASC" : "top.sort_value DESC, n.id DESC";
  const relevanceSelect = isRanked ? "top.score AS relevance_score" : "0 AS relevance_score";
  const sql = `WITH ${withParts.join(",\n")}
    SELECT ${NOTE_LIST_SELECT}, ${relevanceSelect} ${matchSelect}${includeTotal ? ", totals.total AS search_total" : ""}
    FROM ${includeTotal ? "(SELECT COUNT(*) AS total FROM candidates) totals LEFT JOIN top ON 1 = 1" : "top"}
    ${includeTotal ? "LEFT JOIN" : "JOIN"} notes n ON n.rowid = top.note_rowid
    ${includeTotal ? "LEFT JOIN" : "JOIN"} notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
    LEFT JOIN image_assets a ON a.note_id = n.id AND a.user_id = n.user_id AND a.document_order = 0
    ORDER BY ${detailOrder}`;
  const params: SqlValue[] = [
    ...shortParams,
    ...candidateParams,
    ...linkParams,
    ...cursorParams,
    pageLimit + 1,
    ...detailParams,
  ];

  return { sql, params };
}

export function buildNoteListPage(
  rows: (NoteRow & { tags_json: string; relevance_score: number; match_snippet?: string })[],
  pageLimit: number,
  sort: SearchSort,
  scope: string | undefined,
  searchTokens: string[],
  normalizedTagFilters: string[],
  includeMatch: boolean,
  includeTotal: boolean,
  total: number | null,
  revision?: string,
) {
  const hasMore = rows.length > pageLimit;
  const pageRows = hasMore ? rows.slice(0, pageLimit) : rows;
  const notes: NoteSummary[] = pageRows.map((row) => {
    const note = toNote(row, parseIndexedTags(row.tags_json));
    if (!includeMatch) return note;
    const titleMatched = searchTokens.some((token) => searchContains(row.title, token));
    const field = searchTokens.length
      ? titleMatched
        ? "title"
        : "content"
      : normalizedTagFilters.length
        ? "tag"
        : "content";
    return {
      ...note,
      match: {
        field,
        ...(field === "content" && row.match_snippet ? { snippet: row.match_snippet } : {}),
      },
    };
  });
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeNoteListCursor({
          sort,
          value:
            sort === "relevance"
              ? lastRow.relevance_score
              : sort === "created"
                ? lastRow.created_at
                : lastRow.updated_at,
          id: lastRow.id,
          ...(scope ? { scope } : {}),
          ...(revision !== undefined ? { revision } : {}),
        })
      : undefined;
  return {
    notes,
    ...(includeTotal ? { total: total ?? 0 } : {}),
    ...(hasMore ? { hasMore: true, nextCursor } : {}),
  };
}
