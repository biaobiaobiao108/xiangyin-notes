import { normalizeSemanticText } from "../shared/semantic-text";
import { queryTerms } from "./semantic-evidence";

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
