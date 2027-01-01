import type {
  NoteBacklinkCountsResponse,
  NoteBacklinksResponse,
  NoteLinkSummary,
  UnlinkedMention,
} from "../../shared/types";
import {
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
  readOptionalJson,
  type RouteContext,
  type UserRow,
  validText,
} from "../core";
import { NOTE_SEARCH_REVISION_KEY } from "../db";
import { publishWorkspaceChange } from "../realtime";
import { normalizeSearchTitle, normalizeSearchWhitespace } from "../search-text";
import { updateNoteInTransaction } from "./note-mutations";
import {
  candidateMentions,
  type CenterNoteRow,
  linkedReferenceCount,
  listBacklinkCandidates,
  listOutgoingMentions,
  mentionCache,
  readBacklinkCandidateContent,
} from "../note-backlink-queries";

type LinkedReferenceRow = {
  link_id: string;
  source_note_id: string;
  source_title: string;
  link_snippet: string;
  source_updated_at: number;
  notebook_name: string;
  target_note_id: string;
};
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
