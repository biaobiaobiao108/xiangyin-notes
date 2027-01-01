import type { NoteBacklinkCountsResponse, OutgoingUnlinkedMention } from "../shared/types";
import {
  contextSnippetWithOffset,
  createMentionMatcher,
  iterateUnlinkedMentionsInMarkdown,
} from "../shared/wiki-links";
import {
  BACKLINK_CANDIDATE_LIMIT,
  BACKLINK_MENTION_LIMIT,
  BACKLINK_SCAN_CHAR_LIMIT,
  first,
  parseSearchTerms,
  type SqlValue,
  type SqliteDatabase,
} from "./core";
import { shortSearchToken } from "./note-search";
import {
  buildFtsMatchQuery,
  normalizeSearchWhitespace,
  searchTermNeedsCaseFolding,
} from "./search-text";

export type BacklinkCandidateRow = {
  id: string;
  title: string;
  content_char_count: number;
  notebook_name: string;
  version: number;
  updated_at: number;
};

function searchContainsPredicate(
  column: "n.title" | "n.content_markdown" | "COALESCE(n.search_text, n.content_markdown)",
  term: string,
) {
  return searchTermNeedsCaseFolding(term)
    ? `search_contains(${column}, ?)`
    : `instr(${column}, ?) > 0`;
}

export function linkedReferenceCount(database: SqliteDatabase, userId: string, noteId: string) {
  return Number(
    first<{ count: number }>(
      database,
      `
        SELECT COUNT(*) AS count
        FROM note_links nl
        JOIN notes n ON nl.source_note_id = n.id AND n.user_id = nl.user_id
        WHERE nl.user_id = ? AND nl.target_note_id = ? AND nl.source_note_id != ?
          AND n.deleted_at IS NULL
      `,
      userId,
      noteId,
      noteId,
    )?.count ?? 0,
  );
}

export function listBacklinkCandidates(
  database: SqliteDatabase,
  userId: string,
  note: { id: string; title: string },
  candidateOffset: number,
) {
  const searchTitle = normalizeSearchWhitespace(note.title);
  if (searchTitle.length < 2) return { searchTitle, rows: [] as BacklinkCandidateRow[] };
  const { ftsTokens } = parseSearchTerms(searchTitle);
  const useFts = searchTitle.length >= 3 && ftsTokens.length > 0;
  const useShortIndex = !useFts && Array.from(searchTitle).length <= 2;
  let candidateFrom =
    "notes n JOIN notebooks nb ON n.notebook_id = nb.id AND nb.user_id = n.user_id";
  const candidateConditions = ["n.user_id = ?", "n.deleted_at IS NULL", "n.id != ?"];
  const candidateParams: SqlValue[] = [userId, note.id];

  if (useFts) {
    candidateFrom += " JOIN notes_fts ON notes_fts.rowid = n.rowid";
    candidateConditions.push("notes_fts MATCH ?");
    candidateParams.push(buildFtsMatchQuery(ftsTokens));
  } else if (useShortIndex) {
    candidateFrom = `(
      SELECT rowid FROM notes_short_fts WHERE notes_short_fts MATCH ?
      UNION
      SELECT overflow_note.rowid FROM notes_short_overflow overflow
      JOIN notes overflow_note ON overflow_note.id = overflow.note_id
      WHERE overflow.user_id = ?
        AND overflow_note.rowid NOT IN (SELECT rowid FROM notes_short_fts WHERE notes_short_fts MATCH ?)
        AND search_contains(COALESCE(overflow_note.search_text, overflow_note.content_markdown), ?)
    ) short_match
    JOIN notes n ON n.rowid = short_match.rowid
    JOIN notebooks nb ON n.notebook_id = nb.id AND nb.user_id = n.user_id`;
    candidateConditions.push(
      searchContainsPredicate("COALESCE(n.search_text, n.content_markdown)", searchTitle),
    );
    const token = shortSearchToken(searchTitle);
    candidateParams.unshift(token, userId, token, searchTitle);
    candidateParams.push(searchTitle);
  } else {
    candidateConditions.push(
      searchContainsPredicate("COALESCE(n.search_text, n.content_markdown)", searchTitle),
    );
    candidateParams.push(searchTitle);
  }

  const candidateSql = `
    SELECT n.id, n.title, length(n.content_markdown) AS content_char_count,
      nb.name AS notebook_name, n.version, n.updated_at
    FROM ${candidateFrom}
    WHERE ${candidateConditions.join(" AND ")}
    ORDER BY n.updated_at DESC, n.id DESC
    LIMIT ? OFFSET ?
  `;
  candidateParams.push(BACKLINK_CANDIDATE_LIMIT + 1, candidateOffset);
  return {
    searchTitle,
    rows: database.query(candidateSql).all(...candidateParams) as BacklinkCandidateRow[],
  };
}

export function readBacklinkCandidateContent(
  database: SqliteDatabase,
  userId: string,
  candidates: readonly BacklinkCandidateRow[],
) {
  const contentCandidateIds: string[] = [];
  let plannedChars = 0;
  for (const candidate of candidates.slice(0, BACKLINK_CANDIDATE_LIMIT)) {
    if (candidate.content_char_count > BACKLINK_SCAN_CHAR_LIMIT - plannedChars) break;
    contentCandidateIds.push(candidate.id);
    plannedChars += candidate.content_char_count;
  }
  const contents = new Map<string, string>();
  if (!contentCandidateIds.length) return contents;
  const rows = database
    .query(
      `SELECT id, content_markdown FROM notes WHERE user_id = ? AND id IN (${contentCandidateIds.map(() => "?").join(", ")})`,
    )
    .all(userId, ...contentCandidateIds) as Array<{ id: string; content_markdown: string }>;
  for (const row of rows) contents.set(row.id, row.content_markdown);
  return contents;
}

export type CenterNoteRow = {
  id: string;
  title: string;
  content_markdown: string;
  notebook_name: string;
  version: number;
  updated_at: number;
};

// 用正文的相邻 UTF-16 码元对排除不可能出现的标题。大小写转换只用于粗筛，
// 实际位置和 Markdown 排除区间始终按原文计算。
function titleFilter(markdown: string) {
  const text = markdown.toUpperCase();
  // 从最少出现的相邻字符反查候选位置，避免相似标题逐个扫描全文。
  // 固定桶数限制长文内存。哈希冲突只增加候选，startsWith 会校验完整标题。
  const size = Math.min(65536, text.length + 1);
  const heads = new Int32Array(size);
  const counts = new Int32Array(size);
  const previous = new Int32Array(text.length);
  const bucket = (s: string, i: number) => (s.charCodeAt(i - 1) * 31 + s.charCodeAt(i)) % size;
  for (let i = 1; i < text.length; i++) {
    const key = bucket(text, i);
    previous[i] = heads[key];
    heads[key] = i;
    counts[key]++;
  }
  return (title: string) => {
    const trimmed = title.trim();
    if (trimmed.length < 2) return false;
    const key = trimmed.toUpperCase();
    let rare = bucket(key, 1),
      offset = 1;
    for (let i = 1; i < key.length; i++) {
      const index = bucket(key, i);
      if (!counts[index]) return false;
      if (counts[index] < counts[rare]) {
        rare = index;
        offset = i;
      }
    }
    for (let pos = heads[rare]; pos >= offset; pos = previous[pos])
      if (text.startsWith(key, pos - offset)) return true;
    return false;
  };
}

export function listOutgoingMentions(
  database: SqliteDatabase,
  userId: string,
  center: CenterNoteRow,
): OutgoingUnlinkedMention[] {
  if (
    center.content_markdown.length < 2 ||
    center.content_markdown.length > BACKLINK_SCAN_CHAR_LIMIT
  )
    return [];
  const contains = titleFilter(center.content_markdown);
  const matches = createMentionMatcher(center.content_markdown);
  const candidates = database.query<
    { id: string; title: string; notebook_name: string },
    [string, string]
  >(
    `SELECT n.id, n.title, nb.name AS notebook_name
      FROM notes n
      JOIN notebooks nb ON n.notebook_id = nb.id AND nb.user_id = n.user_id
      WHERE n.user_id = ? AND n.deleted_at IS NULL AND n.id != ?
      ORDER BY n.updated_at DESC, n.id DESC`,
  );
  const mentions: OutgoingUnlinkedMention[] = [];
  let scanned = 0;
  for (const candidate of candidates.iterate(userId, center.id)) {
    if (mentions.length >= BACKLINK_MENTION_LIMIT || scanned >= BACKLINK_CANDIDATE_LIMIT) break;
    if (!contains(candidate.title)) continue;
    scanned++;
    for (const mention of matches(candidate.title)) {
      if (mentions.length >= BACKLINK_MENTION_LIMIT) break;
      mentions.push({
        sourceNoteId: center.id,
        sourceNoteTitle: center.title,
        sourceNotebookName: center.notebook_name,
        ...contextSnippetWithOffset(center.content_markdown, mention.start, mention.end),
        matchIndex: mention.start,
        matchText: mention.matchText,
        sourceVersion: center.version,
        updatedAt: center.updated_at,
        targetNoteId: candidate.id,
        targetNoteTitle: candidate.title,
        targetNotebookName: candidate.notebook_name,
      });
    }
  }
  return mentions;
}

// 只缓存完整扫描的偏移量。写入时搜索版本递增，旧快照完成后也不会污染新版本。
export type MentionCache = {
  revision: string;
  offsets: Map<string, number[]>;
  counts: Map<string, NoteBacklinkCountsResponse>;
};
const mentionCaches = new WeakMap<SqliteDatabase, MentionCache>();

export function mentionCache(database: SqliteDatabase, revision: string): MentionCache {
  const cached = mentionCaches.get(database);
  if (cached?.revision === revision) return cached;
  const next: MentionCache = { revision, offsets: new Map(), counts: new Map() };
  mentionCaches.set(database, next);
  return next;
}

export function* candidateMentions(
  cache: Map<string, number[]>,
  key: string,
  markdown: string,
  title: string,
) {
  const cached = cache.get(key);
  if (cached) {
    for (let i = 0; i < cached.length; i += 2) {
      const start = cached[i],
        end = cached[i + 1];
      yield { start, end, matchText: markdown.slice(start, end) };
    }
    return;
  }
  const offsets: number[] = [];
  for (const mention of iterateUnlinkedMentionsInMarkdown(markdown, title)) {
    if (offsets.length <= BACKLINK_MENTION_LIMIT * 2) offsets.push(mention.start, mention.end);
    yield mention;
  }
  if (offsets.length > BACKLINK_MENTION_LIMIT * 2) return;
  if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
  cache.set(key, offsets);
}
