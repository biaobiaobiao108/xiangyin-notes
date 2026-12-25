import type {
  NoteBacklinkCountsResponse,
  NoteBacklinksResponse,
  NoteLinkSummary,
  OutgoingUnlinkedMention,
  UnlinkedMention,
} from "../../shared/types";
import {
  createMentionMatcher,
  contextSnippetWithOffset,
  extractWikiLinks,
  iterateUnlinkedMentionsInMarkdown,
  linkMentionInMarkdown,
} from "../../shared/wiki-links";
import { NOTE_ID_PATTERN, normalizeNoteId } from "../../shared/note-id";
import {
  all,
  BACKLINK_CANDIDATE_LIMIT,
  BACKLINK_MENTION_LIMIT,
  BACKLINK_REFERENCE_LIMIT,
  BACKLINK_SCAN_CHAR_LIMIT,
  first,
  getNote,
  json,
  jsonError,
  NOTE_CONTENT_MAX_LENGTH,
  parseSearchTerms,
  readOptionalJson,
  type RouteContext,
  type SqlValue,
  type SqliteDatabase,
  type UserRow,
  validText,
} from "../core";
import { shortSearchToken } from "../note-search";
import { NOTE_SEARCH_REVISION_KEY } from "../db";
import { publishWorkspaceChange } from "../realtime";
import {
  buildFtsMatchQuery,
  normalizeSearchTitle,
  normalizeSearchWhitespace,
  searchTermNeedsCaseFolding,
} from "../search-text";
import { updateNoteInTransaction } from "./note-mutations";

type LinkedReferenceRow = {
  link_id: string;
  source_note_id: string;
  source_title: string;
  link_snippet: string;
  source_updated_at: number;
  notebook_name: string;
  target_note_id: string;
};

type BacklinkCandidateRow = {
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

function linkedReferenceCount(database: SqliteDatabase, userId: string, noteId: string) {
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

function listBacklinkCandidates(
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

function readBacklinkCandidateContent(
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

type CenterNoteRow = {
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

function listOutgoingMentions(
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
type MentionCache = {
  revision: string;
  offsets: Map<string, number[]>;
  counts: Map<string, NoteBacklinkCountsResponse>;
};
const mentionCaches = new WeakMap<SqliteDatabase, MentionCache>();

function mentionCache(database: SqliteDatabase, revision: string): MentionCache {
  const cached = mentionCaches.get(database);
  if (cached?.revision === revision) return cached;
  const next: MentionCache = { revision, offsets: new Map(), counts: new Map() };
  mentionCaches.set(database, next);
  return next;
}

function* candidateMentions(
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

export async function handleNoteBacklinksRoute(
  ctx: RouteContext,
  user: UserRow,
): Promise<Response | null> {
  const { request, url, method, segments, options } = ctx;
  const { database } = options;
  const resource = segments[0] ?? "";
  const id = normalizeNoteId(segments[1] ?? "");
  const subresource = segments[2] ?? "";

  if (resource === "wiki-notes" && id === "suggestions" && method === "GET") {
    const query = normalizeSearchTitle(url.searchParams.get("query")?.slice(0, 200) ?? "");
    if (!query) return json({ matches: [], exactMatch: false });
    const matches = all<{ id: string; title: string; notebookName: string }>(
      database,
      `
        SELECT n.id, n.title, b.name AS notebookName
        FROM notes n
        JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
        WHERE n.user_id = ? AND n.deleted_at IS NULL AND instr(n.title_normalized, ?) > 0
        ORDER BY CASE WHEN n.title_normalized = ? THEN 0 WHEN instr(n.title_normalized, ?) = 1 THEN 1 ELSE 2 END,
          length(n.title), n.updated_at DESC, n.id
        LIMIT 7
      `,
      user.id,
      query,
      query,
      query,
    );
    return json({
      matches,
      exactMatch: matches.some((note) => normalizeSearchTitle(note.title) === query),
    });
  }

  if (resource === "wiki-notes" && id === "titles" && method === "GET") {
    const ids = [...new Set(url.searchParams.getAll("id").map(normalizeNoteId))];
    if (ids.length === 0 || ids.length > 100 || ids.some((id) => !NOTE_ID_PATTERN.test(id)))
      return jsonError(400, "INVALID_WIKI_TARGET", "双向链接目标无效");
    const notes = all<{ id: string; title: string }>(
      database,
      `SELECT id, title FROM notes WHERE user_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(", ")})`,
      user.id,
      ...ids,
    );
    return json({ notes });
  }

  if (
    resource === "notes" &&
    id &&
    (subresource === "backlinks" || subresource === "backlink-counts") &&
    method === "GET"
  ) {
    const countsOnly = subresource === "backlink-counts";
    const mentionsOnly = !countsOnly && url.searchParams.has("mentionsOnly");
    const snapshot = database.transaction(() => {
      const note = first<CenterNoteRow>(
        database,
        `SELECT n.id, n.title, ${mentionsOnly ? "n.content_markdown" : "'' AS content_markdown"}, nb.name AS notebook_name, n.version, n.updated_at
         FROM notes n JOIN notebooks nb ON n.notebook_id = nb.id AND nb.user_id = n.user_id
         WHERE n.user_id=? AND n.id=? AND n.deleted_at IS NULL`,
        user.id,
        id,
      );
      if (!note) return jsonError(404, "NOTE_NOT_FOUND", "笔记不存在");
      const revision = first<{ value: string }>(
        database,
        "SELECT value FROM app_metadata WHERE key = ?",
        NOTE_SEARCH_REVISION_KEY,
      )!.value;
      const cache = mentionCache(database, revision);
      const cachedCounts = countsOnly ? cache.counts.get(id) : undefined;
      if (cachedCounts) return json(cachedCounts);
      let linkedOffset = mentionsOnly || countsOnly ? -1 : 0;
      let candidateOffset = 0;
      let mentionOffset = 0;
      const linkedReferenceTotal = mentionsOnly
        ? 0
        : linkedReferenceCount(database, user.id, note.id);
      const cursorValue = countsOnly ? null : url.searchParams.get("cursor");
      if (cursorValue) {
        try {
          const cursor = JSON.parse(Buffer.from(cursorValue, "base64url").toString("utf8"));
          if (
            cursor.id !== id ||
            typeof cursor.title !== "string" ||
            ![cursor.linked, cursor.candidate, cursor.mention].every(Number.isSafeInteger) ||
            cursor.linked < -1 ||
            cursor.candidate < -1 ||
            cursor.mention < 0 ||
            cursorValue.length > 2048
          )
            throw new Error("invalid cursor");
          if (cursor.revision !== revision || cursor.title !== note.title)
            return jsonError(409, "BACKLINK_CURSOR_STALE", "笔记已变化，请从第一页重新加载");
          if (!mentionsOnly) linkedOffset = cursor.linked;
          candidateOffset = cursor.candidate;
          mentionOffset = cursor.mention;
        } catch {
          return jsonError(400, "INVALID_CURSOR", "反向链接分页游标无效");
        }
      }

      // 在一个读事务中取齐本页数据，后续解析可让出事件循环，不跨 await 持有游标。
      let linkedRows: LinkedReferenceRow[] = [];
      if (linkedOffset >= 0) {
        linkedRows = database
          .query(
            `
      SELECT nl.id AS link_id, nl.source_note_id, n.title AS source_title,
        nl.snippet AS link_snippet,
        n.updated_at AS source_updated_at, nb.name AS notebook_name, nl.target_note_id
      FROM note_links nl
      JOIN notes n ON nl.source_note_id = n.id AND n.user_id = nl.user_id
      JOIN notebooks nb ON n.notebook_id = nb.id AND nb.user_id = n.user_id
      WHERE nl.user_id = ? AND nl.target_note_id = ? AND nl.source_note_id != ? AND n.deleted_at IS NULL
      ORDER BY n.updated_at DESC, nl.id DESC
      LIMIT ? OFFSET ?
    `,
          )
          .all(
            user.id,
            note.id,
            note.id,
            BACKLINK_REFERENCE_LIMIT + 1,
            linkedOffset,
          ) as LinkedReferenceRow[];
      }
      const candidateRows =
        candidateOffset < 0
          ? []
          : listBacklinkCandidates(database, user.id, note, candidateOffset).rows;
      const candidateContent = readBacklinkCandidateContent(database, user.id, candidateRows);
      const outgoingMentions =
        mentionsOnly && !cursorValue ? listOutgoingMentions(database, user.id, note) : undefined;
      return {
        note,
        revision,
        cache,
        linkedRows,
        linkedReferenceTotal,
        linkedOffset,
        candidateOffset,
        mentionOffset,
        candidateRows,
        candidateContent,
        outgoingMentions,
      };
    })();
    if (snapshot instanceof Response) return snapshot;
    const {
      note,
      revision,
      linkedRows,
      linkedReferenceTotal,
      candidateRows,
      candidateContent,
      outgoingMentions,
    } = snapshot;
    let { linkedOffset, candidateOffset, mentionOffset } = snapshot;

    let sliceStart = performance.now();
    let mentionCount = 0;
    const linkedReferences: NoteLinkSummary[] = [];
    let truncated = false;
    let scannedChars = 0;
    let linkedProcessed = 0;
    for (const row of linkedRows) {
      if (linkedReferences.length >= BACKLINK_REFERENCE_LIMIT) {
        truncated = true;
        break;
      }
      linkedReferences.push({
        id: row.link_id,
        sourceNoteId: row.source_note_id,
        sourceNoteTitle: row.source_title,
        sourceNotebookName: row.notebook_name,
        targetTitle: note.title,
        targetNoteId: row.target_note_id,
        snippet: row.link_snippet,
        updatedAt: row.source_updated_at,
      });
      linkedProcessed++;
    }
    if (linkedOffset >= 0)
      linkedOffset = linkedProcessed < linkedRows.length ? linkedOffset + linkedProcessed : -1;

    const unlinkedMentions: UnlinkedMention[] = [];
    const searchTitle = normalizeSearchWhitespace(note.title);
    let unlinkedMentionsComplete = true;
    if (candidateOffset >= 0 && searchTitle.length >= 2) {
      let candidateCount = 0;
      let candidateHasMore = false;
      let stoppedWithinCandidate = false;
      mentionLoop: for (const candidate of candidateRows) {
        if (performance.now() - sliceStart >= 8) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (request.signal.aborted) return jsonError(499, "REQUEST_CANCELLED", "请求已取消");
          sliceStart = performance.now();
        }
        candidateCount += 1;
        if (candidateCount > BACKLINK_CANDIDATE_LIMIT) {
          truncated = true;
          unlinkedMentionsComplete = false;
          candidateHasMore = true;
          break;
        }
        if (candidate.content_char_count > BACKLINK_SCAN_CHAR_LIMIT - scannedChars) {
          truncated = true;
          unlinkedMentionsComplete = false;
          candidateCount--;
          candidateHasMore = true;
          break;
        }
        const sourceMarkdown = candidateContent.get(candidate.id);
        if (sourceMarkdown === undefined) continue;
        scannedChars += sourceMarkdown.length;
        if (scannedChars > BACKLINK_SCAN_CHAR_LIMIT) {
          truncated = true;
          unlinkedMentionsComplete = false;
          candidateCount--;
          candidateHasMore = true;
          break;
        }
        const offset = candidateCount === 1 ? mentionOffset : 0;
        let mentionIndex = 0;
        for (const mention of candidateMentions(
          snapshot.cache.offsets,
          note.id + ":" + candidate.id,
          sourceMarkdown,
          note.title,
        )) {
          if (mentionIndex++ < offset) continue;
          if (mentionCount >= BACKLINK_MENTION_LIMIT) {
            truncated = true;
            unlinkedMentionsComplete = false;
            candidateOffset += candidateCount - 1;
            mentionOffset = mentionIndex - 1;
            candidateHasMore = true;
            stoppedWithinCandidate = true;
            break mentionLoop;
          }
          mentionCount++;
          if (countsOnly) continue;
          unlinkedMentions.push({
            sourceNoteId: candidate.id,
            sourceNoteTitle: candidate.title,
            sourceNotebookName: candidate.notebook_name,
            ...contextSnippetWithOffset(sourceMarkdown, mention.start, mention.end),
            matchIndex: mention.start,
            matchText: mention.matchText,
            sourceVersion: candidate.version,
            updatedAt: candidate.updated_at,
          });
        }
        mentionOffset = 0;
      }
      if (candidateHasMore && !stoppedWithinCandidate)
        candidateOffset += Math.min(candidateCount, BACKLINK_CANDIDATE_LIMIT);
      else if (!candidateHasMore) candidateOffset = -1;
      if (candidateHasMore) unlinkedMentionsComplete = false;
    } else if (searchTitle.length < 2) {
      candidateOffset = -1;
    }

    if (countsOnly) {
      const payload: NoteBacklinkCountsResponse = {
        counts: {
          linkedReferences: linkedReferenceTotal,
          unlinkedMentions: mentionCount,
          unlinkedMentionsComplete,
        },
      };
      const { counts } = snapshot.cache;
      if (counts.size >= 1024) counts.delete(counts.keys().next().value!);
      counts.set(id, payload);
      return json(payload);
    }
    const nextCursor =
      linkedOffset >= 0 || candidateOffset >= 0
        ? Buffer.from(
            JSON.stringify({
              id,
              title: note.title,
              revision,
              linked: linkedOffset,
              candidate: candidateOffset,
              mention: mentionOffset,
            }),
          ).toString("base64url")
        : null;
    // 出链提及只在首屏计算，续页沿用 incoming 游标，避免重复扫描正文。
    if (mentionsOnly)
      return json({
        unlinkedMentions,
        nextCursor,
        outgoingMentions,
      });
    const payload: NoteBacklinksResponse = {
      linkedReferences,
      unlinkedMentions,
      counts: {
        linkedReferences: linkedReferenceTotal,
        unlinkedMentions: unlinkedMentions.length,
        unlinkedMentionsComplete,
      },
      truncated: truncated || Boolean(nextCursor),
      nextCursor,
    };
    return json(payload);
  }

  if (resource === "notes" && id && subresource === "link-mention" && method === "POST") {
    const payloadResult = await readOptionalJson<{
      sourceNoteId?: unknown;
      sourceVersion?: unknown;
      matchStart?: unknown;
      matchEnd?: unknown;
      matchText?: unknown;
    }>(request, 10_000);
    if (!payloadResult.ok) return payloadResult.response;
    const payload = payloadResult.value;
    if (
      !payload ||
      typeof payload.sourceNoteId !== "string" ||
      !Number.isInteger(payload.sourceVersion) ||
      !Number.isInteger(payload.matchStart) ||
      !Number.isInteger(payload.matchEnd) ||
      !validText(payload.matchText, 200) ||
      !payload.matchText
    ) {
      return jsonError(400, "INVALID_MENTION_PAYLOAD", "提及参数无效");
    }

    const sourceNoteId = normalizeNoteId(payload.sourceNoteId);
    const matchText = payload.matchText;
    const matchStart = payload.matchStart as number;
    const matchEnd = payload.matchEnd as number;

    const failure = database
      .transaction(() => {
        const targetNote = getNote(database, user.id, id);
        if (!targetNote) return jsonError(404, "NOTE_NOT_FOUND", "目标笔记不存在");
        const sourceNote = getNote(database, user.id, sourceNoteId);
        if (!sourceNote) return jsonError(404, "SOURCE_NOTE_NOT_FOUND", "来源笔记不存在");
        if (targetNote.deleted_at !== null || sourceNote.deleted_at !== null)
          return jsonError(409, "NOTE_IN_TRASH", "回收站中的笔记只读，请先恢复笔记后再修改");
        if (sourceNote.version !== payload.sourceVersion)
          return jsonError(409, "VERSION_CONFLICT", "来源笔记已更新，请重新选择提及");

        const content = sourceNote.content_markdown;
        if (matchStart < 0 || matchEnd > content.length || matchStart >= matchEnd)
          return jsonError(400, "INVALID_MENTION_RANGE", "提及范围无效");
        let matches = false;
        for (const mention of iterateUnlinkedMentionsInMarkdown(content, targetNote.title)) {
          if (mention.start < matchStart) continue;
          matches =
            mention.start === matchStart &&
            mention.end === matchEnd &&
            mention.matchText === matchText;
          break;
        }
        if (!matches) return jsonError(409, "MENTION_STALE", "提及或目标标题已变化，请重新选择");

        const newContent = linkMentionInMarkdown(
          content,
          matchStart,
          matchEnd,
          targetNote.id,
          targetNote.title,
        );
        if (!validText(newContent, NOTE_CONTENT_MAX_LENGTH))
          return jsonError(413, "NOTE_TOO_LARGE", "笔记标题或正文超出长度限制");
        if (
          !extractWikiLinks(newContent).some(
            (link) => link.start === matchStart && link.target === targetNote.id,
          )
        )
          return jsonError(409, "MENTION_STALE", "无法在此处添加链接，请重新选择");
        if (
          !updateNoteInTransaction(
            database,
            sourceNote,
            user.id,
            sourceNote.title,
            newContent,
            sourceNote.notebook_id,
            sourceNote.is_favorite,
            sourceNote.deleted_at,
          )
        )
          return jsonError(409, "VERSION_CONFLICT", "来源笔记已被更新，请重试");
        return null;
      })
      .immediate();
    if (failure) return failure;
    // 图谱可能修改当前窗格或分屏打开的来源笔记，发起端也需要刷新。
    publishWorkspaceChange(options, user.id, { resource: "notes", noteId: sourceNoteId });

    return json({ ok: true });
  }

  return null;
}
