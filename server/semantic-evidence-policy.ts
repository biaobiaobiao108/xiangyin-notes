import { normalizeSemanticText } from "../shared/semantic-text";
import { procedureEvidenceAnswers, queryTerms } from "./semantic-evidence";
import { subjectTokens } from "./semantic-subjects";

export type PolicyEvidence = {
  heading: string;
  kind?: string;
  ordinal: number;
  score: number;
  snippet?: string;
  direct?: boolean;
};

const NEGATIVE = /(?:不|未|没|别|勿|无需|不必|不要|不能|不会|不再)/u;
const RARE_TERM_STOP = new Set([
  "how",
  "what",
  "which",
  "where",
  "when",
  "why",
  "who",
  "use",
  "using",
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "these",
  "those",
  "can",
  "could",
  "should",
  "would",
]);

function comparable(text: string) {
  return normalizeSemanticText(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[`*_~#>|，。！？；：、,.!?;:\s]+/gu, "");
}

function sharedPrefix(left: string, right: string) {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length++;
  return left.slice(0, length);
}

function queryPolarity(query: string, prefix: string, evidence: string[]) {
  const normalizedQuery = query.normalize("NFKC").toLowerCase();
  const clauses = normalizedQuery
    .split(/[，,。！？!?；;\n]+/u)
    .map((clause) => clause.trim())
    .filter(Boolean);
  const scored = clauses.map((clause) => ({
    clause,
    score: evidence.reduce(
      (score, text) => score + [...queryTerms(clause)].filter((term) => text.includes(term)).length,
      0,
    ),
  }));
  const highest = Math.max(0, ...scored.map(({ score }) => score));
  const selected =
    highest > 0
      ? scored
          .filter(({ score }) => score === highest)
          .map(({ clause }) => clause)
          .join(" ")
      : normalizedQuery;
  const index = selected.indexOf(prefix);
  return NEGATIVE.test(index >= 0 ? selected.slice(index) : selected) ? "negative" : "positive";
}

/** Compare a positive/negative pair using structure and query polarity. */
function contrastChoice<T extends PolicyEvidence>(
  left: T,
  right: T,
  query: string,
  terms: ReadonlySet<string>,
): T | undefined {
  const leftText = comparable(left.snippet ?? "");
  const rightText = comparable(right.snippet ?? "");
  if (!leftText || !rightText) return;
  const leftNegative = NEGATIVE.test(left.snippet ?? "");
  const rightNegative = NEGATIVE.test(right.snippet ?? "");
  if (leftNegative === rightNegative) return;
  const prefix = sharedPrefix(leftText, rightText);
  if (prefix.length < 2 || !/[\p{L}\p{N}]/u.test(prefix)) return;
  const leftTerms = new Set([...terms].filter((term) => leftText.includes(term)));
  const rightTerms = new Set([...terms].filter((term) => rightText.includes(term)));
  const sharedTerms = [...leftTerms].filter((term) => rightTerms.has(term)).length;
  const distinctTerms =
    [...leftTerms].filter((term) => !rightTerms.has(term)).length +
    [...rightTerms].filter((term) => !leftTerms.has(term)).length;
  if (
    sharedTerms === 0 ||
    (distinctTerms === 0 && !query.normalize("NFKC").toLowerCase().includes(prefix))
  )
    return;
  const polarity = queryPolarity(query, prefix, [leftText, rightText]);
  return polarity === "negative" ? (leftNegative ? left : right) : leftNegative ? right : left;
}

/**
 * Select one side of an explicit positive/negative pair in the same section.
 * The rule uses structure and polarity rather than application-specific key tables.
 */
export function selectContrastEvidence<T extends PolicyEvidence>(
  items: readonly T[],
  query: string,
): T | undefined {
  const terms = queryTerms(query);
  let best: { chosen: T; score: number } | undefined;
  for (let leftIndex = 0; leftIndex < items.length; leftIndex++) {
    const left = items[leftIndex]!;
    for (let rightIndex = leftIndex + 1; rightIndex < items.length; rightIndex++) {
      const right = items[rightIndex]!;
      if (left.heading !== right.heading) continue;
      const chosen = contrastChoice(left, right, query, terms);
      if (!chosen) continue;
      const score = left.score + right.score;
      if (!best || score > best.score) best = { chosen, score };
    }
  }
  return best?.chosen;
}

/** A distinctive ASCII token can disambiguate a generic query without domain rules. */
export function selectRareTermEvidence<T extends PolicyEvidence>(
  items: readonly T[],
  query: string,
): T | undefined {
  const tokens = [
    ...new Set(
      (query.match(/\b[A-Za-z][A-Za-z0-9.+-]{2,}\b/gu) ?? []).map((token) => token.toLowerCase()),
    ),
  ].filter((token) => !RARE_TERM_STOP.has(token));
  const patterns = tokens.map((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:$|[^A-Za-z0-9])`, "u");
  });
  if (!patterns.length) return undefined;
  const matched = items.filter((item) => {
    const text = (item.snippet ?? "").toLowerCase();
    return patterns.some((pattern) => pattern.test(text));
  });
  if (matched.length !== 1) return undefined;
  return matched[0];
}

export const FIELD_QUERY =
  /(?:什么|哪个|哪些)[^，。！？!?；;\n]{0,32}字段(?=$|[？?。，,；;\s]|是|为|需要|必须|要|名|用|存|表示|包含|控制|决定|影响)|字段(?:名|是什么)/u;

const FIELD_TOPIC_QUERY = /(?:什么|哪个|哪些)\s*([^，。！？!?；;\n]{0,32}?)\s*字段/u;

const FIELD_KEYWORD = /字段|参数|属性|变量|配置项|\b(?:field|param|property)\b/iu;

const FIELD_IDENTIFIER =
  /\b[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|--[a-z][\w-]*/u;

const FIELD_BOUND_AFTER =
  /^\s*(?:这个|该|此)?(?:字段|参数|属性|变量|配置项|field|param|property)(?![A-Za-z0-9_])/iu;

const FIELD_BOUND_AFTER_IS =
  /^\s*(?:是|为|表示|代表|用于)[^，。；;！？!?\n]{0,6}(?:字段|参数|属性|变量|配置项|field|param|property)(?![A-Za-z0-9_])/iu;

const FIELD_BOUND_BEFORE =
  /(?:字段|参数|属性|变量|配置项|field|param|property)\s*(?:名|名称)?\s*[:：=]?\s*(?:为|是|叫|名为)?\s*$/iu;

function fieldTokens(text: string) {
  const body = text.normalize("NFKC");
  return [...body.matchAll(/`([^`\n]{1,80})`|\b[A-Za-z][A-Za-z0-9_.-]*\b/gu)].map((match) => {
    const token = (match[1] ?? match[0]).trim().replace(/[.,;:]+$/u, "");
    const index = match.index ?? 0;
    return {
      token,
      before: body.slice(Math.max(0, index - 24), index),
      after: body.slice(index + match[0].length, index + match[0].length + 24),
    };
  });
}

function boundFieldToken({ token, before, after }: ReturnType<typeof fieldTokens>[number]) {
  if (!token) return false;
  if (
    FIELD_BOUND_AFTER.test(after) ||
    FIELD_BOUND_AFTER_IS.test(after) ||
    FIELD_BOUND_BEFORE.test(before)
  )
    return true;
  return FIELD_IDENTIFIER.test(token) && /^\s*\|/u.test(after) && /^\s*\|[^\n]*$/mu.test(before);
}

function hasBoundFieldValue(text: string) {
  const body = text.normalize("NFKC");
  if (!FIELD_KEYWORD.test(body)) return false;
  return fieldTokens(body).some(boundFieldToken);
}

function hasFieldValue(text: string) {
  const body = text.normalize("NFKC");
  const fields = fieldTokens(body);
  if (fields.some((field) => Boolean(field.token) && FIELD_IDENTIFIER.test(field.token)))
    return true;
  return FIELD_KEYWORD.test(body) && fields.some(boundFieldToken);
}

function fieldTopic(query: string) {
  const match = FIELD_TOPIC_QUERY.exec(query.normalize("NFKC"));
  if (!match) return;
  const topic = match[1]
    .trim()
    .replace(/^(?:一个|个|种|类|项|的)\s*/u, "")
    .replace(/的$/u, "")
    .replace(/号$/u, "");
  return topic ? topic.toLowerCase() : undefined;
}

function fieldTopicMatches(query: string, text: string) {
  const topic = fieldTopic(query);
  if (!topic) return true;
  return text.normalize("NFKC").toLowerCase().includes(topic);
}

function fieldQueryEcho(query: string, text: string) {
  const compact = (value: string) =>
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");
  const body = compact(text);
  if (!body) return false;
  const forms = new Set([compact(query)]);
  const subjects = subjectTokens(query);
  if (subjects.length) {
    const withoutSubjects = subjects.reduce(
      (value, subject) => value.replaceAll(subject, ""),
      compact(query),
    );
    if (withoutSubjects.length >= 4) forms.add(withoutSubjects);
  }
  return [...forms].some((form) => form.length > 0 && body.includes(form));
}

const NEGATED_CLAUSE = /^(?:不是|不要|别|无需|不必|而非|并非)/u;

const STRUCTURAL_VALUE =
  /(?:[⌘⌥⇧⌃]|\b(?:ctrl|control|cmd|command|alt|option|shift|meta|fn)\b|f(?:[1-9]|1[0-2])\b|--?[a-z]|\b[A-Za-z_][\w.-]*\s*(?:=|:|→)|\b[A-Z][A-Z0-9_]{2,}\b)/iu;

const TABLE_FIELD_TOKEN = /\b[A-Za-z_][A-Za-z0-9_.-]{1,}\b/u;

function queryClauseTerms(query: string) {
  const positive = new Set<string>();
  const excluded = new Set<string>();
  for (const clause of query
    .split(/[，,。！？!?；;\n]+/u)
    .map((part) => part.trim())
    .filter(Boolean)) {
    const target = NEGATED_CLAUSE.test(clause) ? excluded : positive;
    for (const term of queryTerms(clause)) target.add(term);
  }
  return { positive: [...positive], excluded: [...excluded] };
}

function structuralValueBound(text: string, kind: string | undefined) {
  if (kind === "table" || kind === "list")
    return (
      STRUCTURAL_VALUE.test(text) && (structuralParts(text).length >= 2 || /[:：→=]/u.test(text))
    );
  return false;
}

function structuralParts(text: string) {
  return text.includes("|")
    ? text
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
    : text.trim().split(/\s+/u).filter(Boolean);
}

export function operationCitationMatches(
  query: string,
  text: string,
  kind: string | undefined,
  heading: string[],
  direct = false,
  codeText?: string,
  codeLanguage?: string,
) {
  const evidence = kind === "code" ? (codeText ?? text) : text;
  const body = evidence.normalize("NFKC").toLowerCase();
  const { positive, excluded } = queryClauseTerms(query);
  if (excluded.some((term) => term.length >= 2 && !positive.includes(term) && body.includes(term)))
    return false;
  if (kind === "prose" && /[:：]\s*$/u.test(evidence)) return false;
  if (kind === "code" || kind === "prose")
    return (
      direct || procedureEvidenceAnswers(query, evidence, { kind, heading, language: codeLanguage })
    );
  if (!structuralValueBound(evidence, kind)) return false;
  const hits = positive.filter((term) => body.includes(term));
  return hits.length >= Math.min(2, positive.length);
}

export function fieldCitationMatches(
  query: string,
  text: string,
  kind: string | undefined,
  codeText?: string,
) {
  const evidence = kind === "code" ? (codeText ?? text) : text;
  if (!fieldTopicMatches(query, evidence) || fieldQueryEcho(query, evidence)) return false;
  if (kind === "table")
    return structuralParts(evidence).length >= 2 && TABLE_FIELD_TOKEN.test(evidence);
  return hasFieldValue(evidence) && (kind === "heading" || hasBoundFieldValue(evidence));
}
