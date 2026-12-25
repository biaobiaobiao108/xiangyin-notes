import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  type NoteRow,
  parseIndexedTags,
  type SqliteDatabase,
  toNote,
} from "./core";
import { shortSearchToken } from "./note-search";
import { buildFtsMatchQuery, searchContains } from "./search-text";
import { passageTermTexts } from "./semantic-hybrid";

type FallbackRow = NoteRow & {
  tags_json: string;
  rank_score: number;
  fallback_search_text?: string;
};

function queryLongTerms(
  database: SqliteDatabase,
  configHash: string,
  visible: string,
  scopeParams: string[],
  terms: string[],
  limit: number,
) {
  const match = terms.map((term) => buildFtsMatchQuery([term])).join(" OR ");
  return database
    .query<FallbackRow, string[]>(
      `
      WITH matched AS MATERIALIZED (
        SELECT rowid, bm25(notes_fts, 8.0, 1.0) AS rank_score
        FROM notes_fts WHERE notes_fts MATCH ?
      )
      SELECT ${NOTE_LIST_SELECT}, matched.rank_score
      FROM ${NOTE_FROM}
      JOIN matched ON matched.rowid = n.rowid
      WHERE ${visible}
        AND NOT EXISTS (
          SELECT 1 FROM semantic_structured_index i
          WHERE i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
        )
      ORDER BY matched.rank_score, n.updated_at DESC, n.id DESC
      LIMIT ${limit}
    `,
    )
    .all(match, ...scopeParams, configHash);
}

function queryShortTerms(
  database: SqliteDatabase,
  configHash: string,
  visible: string,
  scopeParams: string[],
  terms: string[],
  limit: number,
) {
  const match = terms.map(shortSearchToken).join(" OR ");
  return database
    .query<FallbackRow, string[]>(
      `
      WITH matched AS MATERIALIZED (
        SELECT rowid, bm25(notes_short_fts) AS rank_score
        FROM notes_short_fts WHERE notes_short_fts MATCH ?
        UNION ALL
        SELECT rowid, bm25(notes_title_short_fts) AS rank_score
        FROM notes_title_short_fts WHERE notes_title_short_fts MATCH ?
      ), ranked AS (
        SELECT rowid, sum(rank_score) AS rank_score FROM matched GROUP BY rowid
      )
      SELECT ${NOTE_LIST_SELECT}, ranked.rank_score
      FROM ${NOTE_FROM}
      JOIN ranked ON ranked.rowid = n.rowid
      WHERE ${visible}
        AND NOT EXISTS (
          SELECT 1 FROM semantic_structured_index i
          WHERE i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
        )
      ORDER BY ranked.rank_score, n.updated_at DESC, n.id DESC
      LIMIT ${limit}
    `,
    )
    .all(match, match, ...scopeParams, configHash);
}

function queryOverflowTerms(
  database: SqliteDatabase,
  userId: string,
  configHash: string,
  visible: string,
  scopeParams: string[],
  terms: string[],
) {
  const rows = database
    .query<FallbackRow, string[]>(
      `
      SELECT ${NOTE_LIST_SELECT}, 0 AS rank_score,
        COALESCE(n.search_text, n.content_markdown) AS fallback_search_text
      FROM ${NOTE_FROM}
      JOIN notes_short_overflow overflow ON overflow.note_id = n.id AND overflow.user_id = ?
      WHERE ${visible}
        AND NOT EXISTS (
          SELECT 1 FROM semantic_structured_index i
          WHERE i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
        )
      LIMIT 200
    `,
    )
    .all(userId, ...scopeParams, configHash);
  // 超过短索引上限的正文没有内容 FTS 命中，只在降级时对少量溢出笔记做内存匹配。
  return rows.filter((row) =>
    terms.some(
      (term) =>
        searchContains(row.title, term) ||
        searchContains(row.fallback_search_text ?? row.content_markdown, term),
    ),
  );
}

export function structuredUnindexedLexicalFallback({
  database,
  configHash,
  userId,
  visible,
  scopeParams,
  query,
  limit,
}: {
  database: SqliteDatabase;
  configHash: string;
  userId: string;
  visible: string;
  scopeParams: string[];
  query: string;
  limit: number;
}) {
  const terms = passageTermTexts(query, true).slice(0, 32);
  if (!terms.length) return [];
  const shortTerms = terms.filter((term) => Array.from(term).length <= 2);
  const longTerms = terms.filter((term) => Array.from(term).length > 2);
  const fetchLimit = Math.max(1, Math.min(limit + 24, 64));
  const rows: FallbackRow[] = [];
  if (longTerms.length)
    rows.push(...queryLongTerms(database, configHash, visible, scopeParams, longTerms, fetchLimit));
  if (shortTerms.length)
    rows.push(
      ...queryShortTerms(database, configHash, visible, scopeParams, shortTerms, fetchLimit),
    );
  rows.push(
    ...queryOverflowTerms(database, userId, configHash, visible, scopeParams, terms).map((row) => ({
      ...row,
      rank_score: 1,
    })),
  );
  const best = new Map<string, FallbackRow>();
  for (const row of rows) {
    const previous = best.get(row.id);
    if (!previous || row.rank_score < previous.rank_score) best.set(row.id, row);
  }
  return [...best.values()]
    .sort(
      (left, right) =>
        left.rank_score - right.rank_score ||
        right.updated_at - left.updated_at ||
        left.id.localeCompare(right.id),
    )
    .slice(0, limit)
    .map((row) => toNote(row, parseIndexedTags(row.tags_json)));
}
