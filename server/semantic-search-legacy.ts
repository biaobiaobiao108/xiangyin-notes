import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  type NoteRow,
  parseIndexedTags,
  type SqliteDatabase,
  toNote,
} from "./core";
import { SEMANTIC_SEARCH_LIMIT, type SemanticConfig } from "./semantic-config";
import type { ScoredNote } from "./semantic-search";
import { projectSemanticSource, wikiLinkTextForUser } from "./semantic-chunks";
import type { NoteSummary, SemanticSearchResponse } from "../shared/types";
import { selectSemanticEvidence, semanticEvidenceTypeFor } from "./semantic-evidence";
import { indexedVectorSize, queuedConfiguration } from "./semantic-index-store";

export function legacySearchResults({
  database,
  config,
  userId,
  notebookId,
  query,
  scores,
  limit,
  scanned,
  truncated,
  vectorSize,
  filters: { scope, view, inbox },
  timing: { startedAt, scanStartedAt },
}: {
  database: SqliteDatabase;
  config: SemanticConfig;
  userId: string;
  notebookId?: string;
  query: string;
  scores: Map<string, ScoredNote>;
  limit: number;
  scanned: number;
  truncated: boolean;
  vectorSize: number;
  filters: { scope: string; view: string; inbox: string };
  timing: { startedAt: number; scanStartedAt: number };
}): SemanticSearchResponse {
  const { storage } = config;
  const ranked: (ScoredNote & { id: string })[] = [];
  let matching = 0;
  for (const [id, match] of scores) {
    if (match.score >= config.minScore) matching++;
    const last = ranked.at(-1);
    if (
      ranked.length === SEMANTIC_SEARCH_LIMIT &&
      last &&
      (match.score < last.score || (match.score === last.score && id.localeCompare(last.id) >= 0))
    ) {
      continue;
    }
    ranked.push({ id, ...match });
    ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (ranked.length > SEMANTIC_SEARCH_LIMIT) ranked.pop();
  }
  const readStartedAt = performance.now();
  const inboxScope = inbox ? " AND b.is_system = 1" : "";
  const read = database.query<
    NoteRow & { tags_json: string; evidence_markdown: string },
    (string | number)[]
  >(
    `SELECT ${NOTE_LIST_SELECT}, n.content_markdown AS evidence_markdown
    FROM ${NOTE_FROM}
    JOIN ${storage.index} i ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
    WHERE n.id = ? AND n.user_id = ? AND n.semantic_revision = ? AND n.deleted_at IS NULL${scope}${view}${inboxScope}`,
  );
  const readMatches = database.query<
    { ordinal: number; text: string; last_ordinal: number },
    [string, string]
  >(
    `SELECT c.ordinal, c.text,
      (SELECT max(ordinal) FROM ${storage.chunks} WHERE note_id = c.note_id) AS last_ordinal
      FROM ${storage.chunks} c
      WHERE c.note_id = ? AND c.ordinal IN (SELECT value FROM json_each(?))`,
  );
  const wikiLinkText = wikiLinkTextForUser(database, userId);
  let evidenceMs = 0;
  let evidenceCandidates = 0;
  const fallbacks = { unaligned: 0, empty: 0, preview: 0 };
  const notes: NoteSummary[] = [];
  for (const match of ranked.slice(0, limit)) {
    if (match.score < config.minScore) break;
    const row = read.get(
      config.hash,
      match.id,
      userId,
      match.revision,
      ...(notebookId ? [notebookId] : []),
    );
    if (!row) continue;
    const chunks = readMatches.all(
      match.id,
      JSON.stringify(match.shortlist.map((item) => item.ordinal)),
    );
    const byOrdinal = new Map(chunks.map((chunk) => [chunk.ordinal, chunk]));
    const best = byOrdinal.get(match.ordinal);
    if (!best) continue;
    const evidenceStartedAt = performance.now();
    const shortlist = match.shortlist.flatMap((item) => {
      const chunk = byOrdinal.get(item.ordinal);
      return chunk ? [{ ...item, text: chunk.text }] : [];
    });
    evidenceCandidates += shortlist.length;
    const { ordinal, fallback, ...evidence } =
      shortlist.length === match.shortlist.length
        ? selectSemanticEvidence(
            row.title,
            projectSemanticSource(row.evidence_markdown, wikiLinkText, true),
            config,
            shortlist,
            query,
          )
        : {
            semanticEvidence: { version: 1 as const },
            ordinal: undefined,
            fallback: "unaligned" as const,
          };
    if (fallback) fallbacks[fallback]++;
    evidenceMs += performance.now() - evidenceStartedAt;
    notes.push({
      ...toNote(row, parseIndexedTags(row.tags_json)),
      semanticScore: match.score,
      semanticPosition: (ordinal ?? match.ordinal) / (best.last_ordinal + 1),
      semanticSnippet: evidence.semanticSnippet,
      semanticEvidence: evidence.semanticEvidence,
      semanticEvidenceType: semanticEvidenceTypeFor(evidence),
    });
  }
  const activeConfig = queuedConfiguration(database, storage) === config.hash;
  // 进度统计与结果筛选同范围：笔记本、收藏、收件箱条件一致，不再统计筛选外笔记。
  const progressJoin = inbox ? " JOIN notebooks b ON b.id = n.notebook_id AND b.is_system = 1" : "";
  const progressScope = `n.deleted_at IS NULL${scope}${view}`;
  const progressParams: Array<string | number> = [userId, ...(notebookId ? [notebookId] : [])];
  const jobCounts = activeConfig
    ? (database
        .query<{ pending: number; failed: number }, Array<string | number>>(
          `
        SELECT count(CASE WHEN j.failed_at IS NULL THEN 1 END) AS pending,
          count(CASE WHEN j.failed_at IS NOT NULL THEN 1 END) AS failed
        FROM ${storage.jobs} j JOIN notes n ON n.id = j.note_id${progressJoin}
        WHERE n.user_id = ? AND ${progressScope}
      `,
        )
        .get(...progressParams) ?? { pending: 0, failed: 0 })
    : {
        pending:
          database
            .query<{ count: number }, Array<string | number>>(
              `
        SELECT count(*) AS count FROM notes n LEFT JOIN ${storage.index} i ON i.note_id = n.id${progressJoin}
        WHERE n.user_id = ? AND ${progressScope}
          AND (i.note_id IS NULL OR i.version != n.semantic_revision OR i.config_hash != ?)
      `,
            )
            .get(...progressParams, config.hash)?.count ?? 0,
        failed: 0,
      };
  const { pending, failed } = jobCounts;
  console.info(
    `[semantic] 搜索：阈值 ${config.minScore}，扫描 ${scanned} 片段${truncated ? "（已截断）" : ""}，候选 ${scores.size} 篇，达标 ${matching} 篇，返回 ${notes.length} 篇，最高分 ${
      ranked.map((match) => match.score.toFixed(3)).join(", ") || "无"
    }，嵌入 ${Math.round(scanStartedAt - startedAt)}ms，扫描与排序 ${Math.round(readStartedAt - scanStartedAt)}ms，读取 ${Math.round(performance.now() - readStartedAt)}ms（证据 ${Math.round(evidenceMs)}ms，候选片段 ${evidenceCandidates}，未对齐 ${fallbacks.unaligned}，无可摘录内容 ${fallbacks.empty}，仅预览 ${fallbacks.preview}）`,
  );
  const dimensionsChanged = activeConfig && indexedVectorSize(database, storage) !== vectorSize;
  return {
    notes,
    total: matching,
    incomplete: pending > 0 || failed > 0 || dimensionsChanged || truncated,
    degraded: false,
    pending,
    failed,
    truncated,
  };
}
