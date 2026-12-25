import type { SemanticConfig, SemanticEnvironment } from "./semantic-config";
import { textCharacters } from "./semantic-chunks";
import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  type NoteRow,
  parseIndexedTags,
  type SqliteDatabase,
  toNote,
} from "./core";
import { normalizeSearchTitle, searchContains } from "./search-text";
import type { ScoredNote, SemanticSearchInput } from "./semantic-search";
import {
  cachedRerankPassages,
  fusePassages,
  passageTerms,
  passageTermTexts,
  removeQueryEcho,
  SEMANTIC_PASSAGE_POOL,
  structuredPassageBody,
} from "./semantic-hybrid";
import { isAnswerQuery, isExplicitWindowQuery, isOperationQuery } from "./semantic-evidence";
import { type StructuredPassageRow, structuredResultEvidence } from "./semantic-search-evidence";
import { FIELD_QUERY } from "./semantic-evidence-policy";
import { z } from "zod";
import { evidenceMatchesTargets, subjectTargets } from "./semantic-subjects";
import { structuredUnindexedLexicalFallback } from "./semantic-lexical-fallback";

export function rankScoredNotes(
  [leftId, left]: [string, ScoredNote],
  [rightId, right]: [string, ScoredNote],
) {
  return right.score - left.score || leftId.localeCompare(rightId);
}

function rerankBudget(
  env: SemanticEnvironment,
  query: string,
  passages: Array<{ id: string; ordinal: number; fusion: number }>,
  dense: Array<{ id: string; ordinal: number }>,
  lexical: Array<{ id: string; ordinal: number }>,
) {
  const maximum = Number(env.XIANGYING_RERANK_MAX_CANDIDATES ?? "24");
  const confident = Number(env.XIANGYING_RERANK_CONFIDENT_CANDIDATES ?? "24");
  const max = Number.isInteger(maximum) && maximum > 0 ? Math.min(maximum, 24) : 24;
  const short = Number.isInteger(confident) && confident > 0 ? Math.min(confident, max) : 12;
  if (passages.length <= short) return passages.length;
  const top = passages[0];
  const second = passages[1];
  const denseTop = dense[0];
  const lexicalTop = lexical[0];
  const agree =
    denseTop && lexicalTop && denseTop.id === top.id && denseTop.ordinal === top.ordinal;
  const margin = top.fusion - (second?.fusion ?? 0);
  const simple =
    textCharacters(query).length <= 16 && !/[0-9０-９]|不|没|无|除|否|not|no/i.test(query);
  return agree && margin >= 0.005 && simple ? short : max;
}

export function isShortKeywordQuery(query: string) {
  const text = query.trim();
  return (
    textCharacters(text).length <= 8 &&
    /\p{Script=Han}/u.test(text) &&
    !/[?？!！。；;]/u.test(text) &&
    !/怎么|如何|什么|为什么|哪|吗|是否|多少|多久|能不能|可不可以|有没有|没[\p{Script=Han}]|不[\p{Script=Han}]|无法|不能|不会|不要|并非/u.test(
      text,
    )
  );
}

export function structuredLexicalCandidates(
  database: SqliteDatabase,
  config: SemanticConfig,
  userId: string,
  input: SemanticSearchInput,
  query: string,
) {
  const { scopeParams, visible } = structuredSearchScope(userId, input);
  const terms = passageTerms(query, true).slice(0, 32);
  if (!terms.length) return [];
  return database
    .query<{ id: string; ordinal: number; version: number }, string[]>(
      `
      WITH hits AS MATERIALIZED (
        SELECT c.note_id AS id, c.ordinal, i.version, bm25(semantic_structured_fts) AS score
        FROM semantic_structured_fts
        JOIN semantic_structured_chunks c ON c.id = semantic_structured_fts.rowid
        JOIN semantic_structured_index i ON i.note_id = c.note_id AND i.config_hash = ?
        JOIN notes n ON n.id = i.note_id AND n.semantic_revision = i.version
        WHERE semantic_structured_fts MATCH ? AND ${visible}
        ORDER BY score, c.note_id, c.ordinal LIMIT 192
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY score, ordinal) AS position FROM hits
      )
      SELECT id, ordinal, version FROM ranked WHERE position <= 3
      ORDER BY position, score, id, ordinal LIMIT ${SEMANTIC_PASSAGE_POOL}
    `,
    )
    .all(config.hash, terms.join(" OR "), ...scopeParams);
}

export function structuredSearchScope(userId: string, input: SemanticSearchInput) {
  const scope = `${input.notebookId ? " AND n.notebook_id = ?" : ""}${input.view === "favorites" ? " AND n.is_favorite = 1" : ""}${input.view === "inbox" ? " AND EXISTS (SELECT 1 FROM notebooks b WHERE b.id = n.notebook_id AND b.is_system = 1)" : ""}`;
  const scopeParams = [userId, ...(input.notebookId ? [input.notebookId] : [])];
  const visible = `n.user_id = ? AND n.deleted_at IS NULL${scope}`;
  return { scopeParams, visible };
}

export function structuredSearchProgress(
  database: SqliteDatabase,
  { visible, scopeParams }: ReturnType<typeof structuredSearchScope>,
) {
  return database
    .query<{ pending: number; failed: number }, string[]>(
      `
    SELECT count(CASE WHEN j.failed_at IS NULL THEN 1 END) AS pending,
      count(CASE WHEN j.failed_at IS NOT NULL THEN 1 END) AS failed
    FROM semantic_structured_jobs j JOIN notes n ON n.id = j.note_id WHERE ${visible}
  `,
    )
    .get(...scopeParams)!;
}

function hanLetterShare(text: string) {
  const total = text.match(/\p{L}/gu)?.length ?? 0;
  return total ? (text.match(/\p{Script=Han}/gu)?.length ?? 0) / total : 0;
}

const CROSS_LANGUAGE_TOPIC_INSTRUCTION =
  "Retrieve passages relevant to the topic even when they are written in a different language. Match the concepts in the query against the meaning of the passage.";

export async function structuredSearchResults({
  database,
  config,
  env,
  userId,
  input,
  query,
  scores,
  lexical,
  limit,
  truncated,
  dimensionsChanged,
  degradedReason,
  lexicalStatus,
}: {
  database: SqliteDatabase;
  config: SemanticConfig;
  env: SemanticEnvironment;
  userId: string;
  input: SemanticSearchInput;
  query: string;
  scores: Map<string, ScoredNote>;
  lexical: ReturnType<typeof structuredLexicalCandidates>;
  limit: number;
  truncated: boolean;
  dimensionsChanged: boolean;
  degradedReason?: "embedding_timeout" | "embedding_error";
  lexicalStatus: "success" | "error";
}) {
  const degraded = degradedReason !== undefined;
  const startedAt = performance.now();
  const scope = structuredSearchScope(userId, input);
  const { scopeParams, visible } = scope;
  const operationQuery = isOperationQuery(query);
  const topicQuery =
    !operationQuery &&
    !isAnswerQuery(query) &&
    !FIELD_QUERY.test(query) &&
    !/[?？]|(?:是否|有没有|能不能|多少|多久)|^(?:can|could|would|does|do|is|are|which|where|when|why|what|how)\s/iu.test(
      query,
    );
  const denseNotes = [...scores].sort(rankScoredNotes).slice(0, SEMANTIC_PASSAGE_POOL);
  const dense = [
    ...denseNotes.map(([id, note]) => ({ id, ordinal: note.ordinal })),
    ...denseNotes.flatMap(([id, note]) =>
      note.shortlist
        .filter(({ ordinal }) => ordinal !== note.ordinal)
        .slice(0, 2)
        .map(({ ordinal }) => ({ id, ordinal })),
    ),
  ];
  // 查询向量返回前，另一端可能已重建同一序号的段落。
  const currentIndex = database.query<{ version: number }, [string, string]>(
    "SELECT i.version FROM semantic_structured_index i JOIN notes n ON n.id=i.note_id AND n.semantic_revision=i.version WHERE i.note_id = ? AND i.config_hash = ?",
  );
  lexical = lexical.filter((hit) => currentIndex.get(hit.id, config.hash)?.version === hit.version);
  const candidates = fusePassages(dense, lexical, operationQuery ? 3 : 2, topicQuery);
  const lexicalNotes = new Set(lexical.map(({ id }) => id));
  const sentOrdinals = new Set(candidates.map(({ id, ordinal }) => `${id}:${ordinal}`));
  const prefersHan = topicQuery && hanLetterShare(query) >= 0.75;
  const latinTopic =
    topicQuery &&
    env.XIANGYING_RERANK_PROTOCOL?.trim() === "jina" &&
    Boolean(env.XIANGYING_RERANK_URL?.trim()) &&
    /\p{Script=Latin}/u.test(query) &&
    /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]+$/u.test(query);
  const lexicalOrdinals = new Set(lexical.map(({ id, ordinal }) => `${id}:${ordinal}`));
  const isLexical = ({ id, ordinal }: { id: string; ordinal: number }) =>
    lexicalOrdinals.has(`${id}:${ordinal}`);
  const lexicalTerms = passageTermTexts(query, true).slice(0, 32);
  // 长句至少命中两个切分词，避免单个常见二元组把无关笔记带进重排失败后的回退结果。
  const minimumLexicalMatches = lexicalTerms.length >= 5 ? 2 : 1;
  const hasLexicalSupport = ({ text }: { text: string }) =>
    lexicalTerms.reduce((count, term) => count + (searchContains(text, term) ? 1 : 0), 0) >=
    minimumLexicalMatches;
  const readPassage = database.query<StructuredPassageRow, (string | number)[]>(`
    SELECT i.version, c.text, c.start_offset, c.end_offset, c.heading,
      (SELECT max(c2.ordinal) FROM semantic_structured_chunks c2 WHERE c2.note_id = n.id) AS last_ordinal
    FROM semantic_structured_chunks c
    JOIN semantic_structured_index i ON i.note_id = c.note_id AND i.config_hash = ?
    JOIN notes n ON n.id = i.note_id AND n.semantic_revision = i.version
    WHERE c.note_id = ? AND c.ordinal = ? AND ${visible}
  `);
  const withoutEcho = removeQueryEcho(query);
  const passages = candidates.flatMap((candidate) => {
    let ordinal = candidate.ordinal;
    let row = readPassage.get(config.hash, candidate.id, ordinal, ...scopeParams);
    let crossLanguageBody: string | undefined;
    const note = scores.get(candidate.id);
    const next = note?.shortlist[1];
    if (
      prefersHan &&
      row &&
      note?.ordinal === ordinal &&
      next &&
      note.score - next.score <= 0.015 &&
      !lexicalNotes.has(candidate.id) &&
      !sentOrdinals.has(`${candidate.id}:${next.ordinal}`) &&
      hanLetterShare(structuredPassageBody(row.text, row.start_offset, row.end_offset)) < 0.5
    ) {
      const alternate = readPassage.get(config.hash, candidate.id, next.ordinal, ...scopeParams);
      if (
        alternate &&
        alternate.text.length <= row.text.length &&
        hanLetterShare(
          structuredPassageBody(alternate.text, alternate.start_offset, alternate.end_offset),
        ) >= 0.7
      ) {
        row = alternate;
        ordinal = next.ordinal;
      }
    }
    if (
      latinTopic &&
      row &&
      note?.ordinal === ordinal &&
      !lexicalOrdinals.has(`${candidate.id}:${ordinal}`)
    ) {
      const originalBody = structuredPassageBody(row.text, row.start_offset, row.end_offset);
      const hanShare = hanLetterShare(originalBody);
      if (hanShare > 0 && hanShare < 0.7) {
        // A short bilingual aside can score close to the main text via its shared script.
        for (const other of note.shortlist.slice(1, 4)) {
          if (note.score - other.score > 0.015) break;
          if (sentOrdinals.has(`${candidate.id}:${other.ordinal}`)) continue;
          const alternate = readPassage.get(
            config.hash,
            candidate.id,
            other.ordinal,
            ...scopeParams,
          );
          if (!alternate) continue;
          const body = structuredPassageBody(
            alternate.text,
            alternate.start_offset,
            alternate.end_offset,
          );
          if (
            body.length > row.text.length - config.documentPrefix.length ||
            hanLetterShare(body) < 0.7
          )
            continue;
          row = alternate;
          ordinal = other.ordinal;
          crossLanguageBody = body;
          break;
        }
      }
    }
    return row
      ? [
          {
            ...candidate,
            ordinal,
            ...row,
            crossLanguage: crossLanguageBody !== undefined,
            rerankText: withoutEcho(
              crossLanguageBody ?? row.text.slice(config.documentPrefix.length),
            ),
          },
        ]
      : [];
  });
  const budget = rerankBudget(env, query, passages, dense, lexical);
  const modelCandidates = passages.filter(({ rerankText }) => rerankText).slice(0, budget);
  const rankEnv =
    latinTopic &&
    !env.XIANGYING_RERANK_INSTRUCTION?.trim() &&
    modelCandidates.some(({ crossLanguage }) => crossLanguage)
      ? { ...env, XIANGYING_RERANK_INSTRUCTION: CROSS_LANGUAGE_TOPIC_INSTRUCTION }
      : env;
  const rerank = await cachedRerankPassages(
    database,
    rankEnv,
    userId,
    query,
    modelCandidates.map(({ rerankText }) => rerankText),
    input.signal,
  ).catch((error: unknown) => {
    if (input.signal?.aborted) return { status: "invalid" as const, scores: undefined };
    throw error;
  });
  if (input.signal?.aborted)
    return { error: { code: "SEMANTIC_SEARCH_CANCELLED", message: "语义搜索已取消" } };
  const reranked = rerank.scores;
  const relevanceByPassage = new Map(
    modelCandidates.map((passage, index) => [passage, reranked?.get(index)]),
  );
  const ordered = passages.map((passage) => ({
    ...passage,
    relevance: relevanceByPassage.get(passage),
  }));
  if (reranked)
    ordered.sort(
      (left, right) => (right.relevance ?? 0) - (left.relevance ?? 0) || right.fusion - left.fusion,
    );
  const minimum = z.coerce
    .number()
    .min(0)
    .max(1)
    .safeParse(env.XIANGYING_RERANK_MIN_SCORE?.trim() || "0.5");
  const baseMinimumScore = minimum.success ? minimum.data : 0.5;
  const minimumScore = baseMinimumScore * (isShortKeywordQuery(query) ? 0.75 : 1);
  const noAnswerMargin = z.coerce
    .number()
    .min(0)
    .max(1)
    .safeParse(env.XIANGYING_RERANK_NO_ANSWER_MARGIN?.trim() || "0");
  const margin = noAnswerMargin.success ? noAnswerMargin.data : 0;
  const topRelevance = ordered[0]?.relevance;
  const secondRelevance = ordered[1]?.relevance ?? 0;
  const noAnswer =
    topRelevance === undefined ||
    topRelevance < minimumScore ||
    (margin > 0 && topRelevance < 0.85 && topRelevance - secondRelevance < margin);
  const top = ordered[0];
  const topicMinimum = z.coerce
    .number()
    .min(0)
    .max(1)
    .safeParse(env.XIANGYING_RERANK_TOPIC_MIN_SCORE?.trim() || "0.1");
  const topicFloor = topicMinimum.success ? topicMinimum.data : 0.1;
  const rankedNotes = new Set(modelCandidates.map(({ id }) => id));
  const runnerUp = ordered.find(({ id }) => id !== top?.id)?.relevance ?? 0;
  // 问题型查询仍需接近主阈值才降级为标题定位，避免把弱主题相关误当成答案入口。
  const isolatedLocationFloor = topicQuery ? topicFloor : Math.max(topicFloor, minimumScore * 0.75);
  const topicLocation =
    noAnswer &&
    !degraded &&
    !truncated &&
    lexicalStatus === "success" &&
    rankedNotes.size >= 4 &&
    top?.heading !== "[]" &&
    topRelevance !== undefined &&
    topRelevance >= isolatedLocationFloor &&
    topRelevance < minimumScore &&
    topRelevance >= runnerUp * 2 &&
    topRelevance - runnerUp >= 0.05
      ? top?.id
      : undefined;
  input.observe?.({
    vector: denseNotes.map(([id]) => id),
    lexical: [...lexicalNotes],
    rerank: [...rankedNotes],
    topicLocation,
  });
  const windowQuery = isExplicitWindowQuery(query);
  const candidateIds =
    reranked && (!noAnswer || windowQuery) ? [...new Set(ordered.map(({ id }) => id))] : [];
  const candidateTitles = candidateIds.length
    ? database
        .query<{ id: string; title: string }, string[]>(
          `SELECT n.id, n.title FROM notes n
           WHERE n.id IN (${candidateIds.map(() => "?").join(", ")}) AND ${visible}`,
        )
        .all(...candidateIds, ...scopeParams)
    : [];
  const titleById = new Map(candidateTitles.map(({ id, title }) => [id, title]));
  const targets = subjectTargets(query, candidateTitles);
  const byNote = new Map<string, typeof ordered>();
  for (const passage of ordered) {
    const matches = byNote.get(passage.id);
    const title = titleById.get(passage.id);
    if (matches) {
      if (!reranked && isLexical(passage) && !isLexical(matches[0])) matches.unshift(passage);
      else matches.push(passage);
    } else if (
      reranked
        ? (!noAnswer && passage.relevance !== undefined && passage.relevance >= minimumScore) ||
          passage.id === topicLocation ||
          (windowQuery &&
            targets.size > 0 &&
            title &&
            passage.heading !== "[]" &&
            evidenceMatchesTargets(title, passage.heading, targets))
        : (isLexical(passage) && hasLexicalSupport(passage)) ||
          (scores.get(passage.id)?.score ?? -Infinity) >= config.minScore
    ) {
      byNote.set(passage.id, [passage]);
    }
  }

  const notes = structuredResultEvidence({
    database,
    config,
    userId,
    signal: input.signal,
    query,
    scope: { scopeParams, visible },
    scores,
    byNote,
    windowQuery,
    operationQuery,
    targets,
    noAnswer,
    minimumScore,
    readPassage: (id, ordinal) => readPassage.get(config.hash, id, ordinal, ...scopeParams),
  });
  let total = byNote.size;
  let returned = notes;
  if (!isAnswerQuery(query) && !operationQuery && !FIELD_QUERY.test(query)) {
    const exact = database
      .query<NoteRow & { tags_json: string }, string[]>(
        `
        SELECT ${NOTE_LIST_SELECT}
        FROM ${NOTE_FROM} WHERE ${visible} AND n.title_normalized = ? LIMIT 2
      `,
      )
      .all(...scopeParams, normalizeSearchTitle(query));
    if (exact.length === 1) {
      const row = exact[0]!;
      if (!byNote.has(row.id)) total++;
      if (!notes.some((note) => note.id === row.id)) {
        // 同名笔记是追加的导航备选：先合并再截断，不能挤掉已排序的正文结果。
        returned = [...notes, toNote(row, parseIndexedTags(row.tags_json))];
      }
    }
  }
  if (degraded && lexicalStatus === "success") {
    const fallback = structuredUnindexedLexicalFallback({
      database,
      configHash: config.hash,
      userId,
      visible,
      scopeParams,
      query,
      limit,
    });
    for (const note of fallback) {
      if (byNote.has(note.id) || returned.some((entry) => entry.id === note.id)) continue;
      returned.push(note);
      total++;
    }
  }
  returned = returned.slice(0, limit);
  const { pending, failed } = structuredSearchProgress(database, scope);
  const rerankDegraded = modelCandidates.length > 0 && !reranked && rerank.status !== "disabled";
  const finalDegraded = degraded || rerankDegraded;
  const finalReason =
    degradedReason ?? (rerankDegraded ? (`rerank_${rerank.status}` as const) : undefined);
  console.info(
    `[semantic] 混合召回：向量 ${dense.length} 段，全文 ${lexical.length} 段（${lexicalStatus}），候选 ${passages.length} 段，重排 ${reranked ? `成功（${modelCandidates.length} 段）` : rerank.status}，拒答 ${noAnswer ? "是" : "否"}，用时 ${Math.round(performance.now() - startedAt)}ms`,
  );
  return {
    notes: returned,
    total,
    reranked: Boolean(reranked),
    rerankStatus: rerank.status,
    lexicalStatus,
    degraded: finalDegraded,
    degradedReason: finalReason,
    incomplete:
      pending > 0 ||
      failed > 0 ||
      truncated ||
      dimensionsChanged ||
      finalDegraded ||
      lexicalStatus === "error",
    pending,
    failed,
    truncated,
  };
}
