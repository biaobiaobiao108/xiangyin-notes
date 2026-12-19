import { normalizeSemanticText, semanticDiagramFingerprint } from "../shared/semantic-text";
import type { SemanticAnchor, SemanticEvidence, SemanticEvidenceType } from "../shared/types";
import { maskCodeComments } from "./code-comments";
import { semanticChunks, textCharacters, type projectSemanticSource } from "./semantic-chunks";
import { queryEvidence, SENTENCE_SEGMENTER } from "./semantic-query-intent";

export {
  isAnswerQuery,
  isDefinitionQuery,
  isOperationQuery,
  procedureEvidenceAnswers,
  queryTerms,
} from "./semantic-query-intent";

export { isExplicitWindowQuery, queryWindowActionMatchers } from "./semantic-window-policy";

export const SEMANTIC_EVIDENCE_CANDIDATES = 6;
export const SEMANTIC_EVIDENCE_SCORE_GAP = 0.04;
const MAX_SNIPPET_GRAPHEMES = 180;
const MAX_SNIPPET_LENGTH = 1024;
const CONTEXT_LENGTH = 32;
const NEARBY_SPANS = 24;
const NEARBY_LENGTH = 1500;

type Candidate = { ordinal: number; score: number; text: string; range?: TextRange };
type Projection = ReturnType<typeof projectSemanticSource>;
type Span = Projection["spans"][number];
type TextRange = { start: number; end: number };
type CodeMaskCache = Map<Span, string>;
type Passage = {
  span: Span;
  range: TextRange;
  heading?: string[];
  rank: number;
  answersQuery: boolean;
  clippedStart?: boolean;
  codeText?: string;
  codeLanguage?: string;
};

function trimRange(text: string, range: TextRange) {
  let { start, end } = range;
  while (start < end && /\s/u.test(text[start])) start++;
  while (end > start && /\s/u.test(text[end - 1])) end--;
  return { start, end };
}

function comparePassages(left: Passage, right: Passage) {
  return Number(left.answersQuery) - Number(right.answersQuery) || left.rank - right.rank;
}

function firstIntersectingSpan(spans: Span[], start: number) {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (spans[mid].end <= start) low = mid + 1;
    else high = mid;
  }
  return low;
}

function headingPaths(source: Projection, hits: Iterable<TextRange>) {
  const wanted = new Set<Span>();
  let lastOffset = 0;
  for (const { start, end } of hits) {
    lastOffset = Math.max(lastOffset, end);
    for (let i = firstIntersectingSpan(source.spans, start); i < source.spans.length; i++) {
      const span = source.spans[i];
      if (span.start >= end) break;
      wanted.add(span);
    }
  }
  const headings: { depth: number; text: string }[] = [];
  const paths = new Map<Span, string[]>();
  for (const span of source.spans) {
    if (span.start >= lastOffset) break;
    if (span.kind === "heading") {
      const depth = span.depth ?? 1;
      while (headings.length && headings.at(-1)!.depth >= depth) headings.pop();
      headings.push({
        depth,
        text: normalizeSemanticText(source.text.slice(span.start, span.end)),
      });
    }
    if (
      wanted.has(span) &&
      headings.length &&
      headings.every((item) => item.text.length > 0 && item.text.length <= 160)
    ) {
      paths.set(
        span,
        headings.map((item) => item.text),
      );
    }
  }
  return paths;
}

function* sentenceRanges(text: string, start: number): Generator<TextRange> {
  if (SENTENCE_SEGMENTER) {
    for (const part of SENTENCE_SEGMENTER.segment(text))
      yield { start: start + part.index, end: start + part.index + part.segment.length };
    return;
  }
  for (const part of text.matchAll(/[^。！？!?]+[。！？!?]*|[。！？!?]+/gu))
    yield { start: start + part.index, end: start + part.index + part[0].length };
}

function* displayRanges(text: string, span: Span, hit: TextRange) {
  const start = Math.max(span.start, hit.start - MAX_SNIPPET_LENGTH);
  const end = Math.min(span.end, hit.end + MAX_SNIPPET_LENGTH);
  if (span.kind === "code" || span.kind === "diagram") {
    let lineStart = Math.max(start, text.lastIndexOf("\n", hit.start - 1) + 1);
    for (
      let lineEnd = text.indexOf("\n", lineStart);
      lineStart < Math.min(end, hit.end);
      lineEnd = text.indexOf("\n", lineStart)
    ) {
      const boundary = lineEnd === -1 ? end : Math.min(lineEnd, end);
      yield trimRange(text, { start: lineStart, end: boundary });
      lineStart = boundary + 1;
    }
  } else if (span.kind === "prose" || span.kind === "list") {
    let previous: TextRange | undefined;
    for (const sentence of sentenceRanges(text.slice(start, end), start)) {
      const range = trimRange(text, sentence);
      if (range.start < range.end) {
        if (
          previous &&
          range.start < hit.end &&
          previous.end > hit.start &&
          range.end - previous.start <= MAX_SNIPPET_LENGTH &&
          textCharacters(text.slice(previous.start, range.end)).length <= MAX_SNIPPET_GRAPHEMES
        )
          yield { start: previous.start, end: range.end };
        yield range;
        previous = range;
      }
    }
  } else {
    yield trimRange(text, { start, end });
  }
}

function introducesCode(source: Projection, span: Span) {
  if (span.kind !== "prose" && span.kind !== "list") return false;
  if (!/[:：]\s*$/u.test(source.text.slice(span.start, span.end))) return false;
  const next = source.spans[firstIntersectingSpan(source.spans, span.end)];
  return next?.kind === "code";
}

function codeMaskText(source: Projection, span: Span, cache?: CodeMaskCache) {
  const cached = cache?.get(span);
  if (cached !== undefined) return cached;
  const masked = maskCodeComments(source.text.slice(span.start, span.end), span.language);
  cache?.set(span, masked);
  return masked;
}

function codeMatchText(source: Projection, span: Span, range: TextRange, cache?: CodeMaskCache) {
  const masked = codeMaskText(source, span, cache);
  return normalizeSemanticText(masked.slice(range.start - span.start, range.end - span.start));
}

function makePassage(
  source: Projection,
  span: Span,
  heading: string[] | undefined,
  hit: TextRange,
  query: ReturnType<typeof queryEvidence>,
  codeMasks?: CodeMaskCache,
) {
  if (span.kind === "diagram" && !query.diagramSource) {
    if (!query.diagram) return;
    return {
      span,
      range: { start: span.start, end: span.start },
      heading,
      rank: query.relevance("", heading),
      answersQuery: false,
    };
  }
  const previous =
    query.intent?.kind === "procedure" && span.kind === "code"
      ? source.spans[firstIntersectingSpan(source.spans, span.start) - 1]
      : undefined;
  const introduction =
    previous && (previous.kind === "prose" || previous.kind === "list")
      ? source.text
          .slice(Math.max(previous.start, previous.end - MAX_SNIPPET_GRAPHEMES), previous.end)
          .trimEnd()
      : "";
  const context = {
    kind: span.kind,
    heading,
    introduction: /[:：]$/u.test(introduction) ? introduction : undefined,
    language: span.language,
  };
  const rawCode = span.kind === "code" ? source.text.slice(span.start, span.end) : undefined;
  const shortCode =
    context.introduction &&
    span.end - span.start <= MAX_SNIPPET_GRAPHEMES - 2 &&
    (rawCode === undefined || codeMaskText(source, span, codeMasks) === rawCode)
      ? trimRange(source.text, span)
      : undefined;
  const ranges =
    shortCode && query.intent?.matches(codeMatchText(source, span, shortCode, codeMasks), context)
      ? [shortCode]
      : displayRanges(source.text, span, hit);
  let best: Passage | undefined;
  let bestOverlap = 0;
  for (const candidate of ranges) {
    const clippedStart = hit.start - candidate.start >= MAX_SNIPPET_GRAPHEMES;
    const range = query.structured
      ? trimRange(source.text, {
          start: Math.max(candidate.start, hit.start),
          end: Math.min(candidate.end, hit.end),
        })
      : clippedStart
        ? trimRange(source.text, { start: hit.start, end: candidate.end })
        : candidate;
    const overlap = Math.min(range.end, hit.end) - Math.max(range.start, hit.start);
    if (overlap <= 0) continue;
    const text = normalizeSemanticText(source.text.slice(range.start, range.end));
    const codeText =
      span.kind === "code" ? codeMatchText(source, span, range, codeMasks) : undefined;
    const matchingText = codeText ?? text;
    const evidenceText = query.withoutEcho ? query.withoutEcho(matchingText) : matchingText;
    if (!evidenceText.trim()) continue;
    const rank = query.relevance(span.kind === "heading" ? "" : evidenceText, heading);
    const answersQuery =
      span.kind !== "heading" &&
      span.kind !== "diagram" &&
      !introducesCode(source, span) &&
      query.intent?.matches(matchingText, context) === true &&
      query.intent.matches(
        prefix(matchingText, MAX_SNIPPET_LENGTH - 2, MAX_SNIPPET_GRAPHEMES - 2),
        context,
      );
    if (span.kind === "code" && !query.code && rank < 12 && !answersQuery) continue;
    const readableOverlap = Math.min(overlap, MAX_SNIPPET_GRAPHEMES);
    const passage = {
      span,
      range,
      heading,
      rank,
      answersQuery,
      clippedStart,
      codeText,
      codeLanguage: span.kind === "code" ? span.language : undefined,
    };
    if (!best || (comparePassages(passage, best) || readableOverlap - bestOverlap) > 0) {
      best = passage;
      bestOverlap = readableOverlap;
    }
  }
  return best;
}

function nearbyAnswer(
  source: Projection,
  selected: Passage,
  query: ReturnType<typeof queryEvidence>,
  codeMasks?: CodeMaskCache,
) {
  if (
    !query.intent ||
    query.intent.kind === "definition" ||
    !selected.heading ||
    selected.rank === 0
  )
    return;
  const index = firstIntersectingSpan(source.spans, selected.span.start);
  const { start, end } = selected.range;
  let before = selected.span.kind === "heading" ? -1 : index - 1;
  let after = index + 1;
  // Walk out from the matched excerpt and stop at heading boundaries on both sides.
  for (let inspected = 0; inspected < NEARBY_SPANS; inspected++) {
    const previous = source.spans[before];
    const next = source.spans[after];
    const canGoBack =
      previous && previous.kind !== "heading" && start - previous.start <= NEARBY_LENGTH;
    const canGoForward = next && next.kind !== "heading" && next.end - end <= NEARBY_LENGTH;
    if (!canGoBack && !canGoForward) break;
    const usePrevious = canGoBack && (!canGoForward || start - previous.end <= next.start - end);
    const span = usePrevious ? previous : next;
    if (usePrevious) before--;
    else after++;
    const passage = makePassage(source, span, selected.heading, span, query, codeMasks);
    if (passage?.answersQuery) return passage;
  }
}

function prefix(text: string, maxLength: number, maxGraphemes: number) {
  let result = "";
  for (const character of textCharacters(text).slice(0, maxGraphemes)) {
    if (result.length + character.length > maxLength) break;
    result += character;
  }
  return result.trimEnd();
}

function context(text: string, fromEnd = false) {
  const normalized = normalizeSemanticText(text);
  return fromEnd
    ? textCharacters(normalized).slice(-CONTEXT_LENGTH).join("")
    : prefix(normalized, CONTEXT_LENGTH * 2, CONTEXT_LENGTH);
}

function presentation(source: Projection, passage: Passage) {
  const { span, range, heading } = passage;
  const snippetStart = range.start;
  const raw = normalizeSemanticText(source.text.slice(snippetStart, range.end));
  const fragment = prefix(raw, MAX_SNIPPET_LENGTH, MAX_SNIPPET_GRAPHEMES);
  const clippedStart =
    passage.clippedStart ||
    (snippetStart > span.start && !/[\s。！？.!?]/u.test(source.text[snippetStart - 1]));
  const clippedEnd =
    fragment.length < raw.length ||
    (range.end < span.end &&
      !/\s/u.test(source.text[range.end]) &&
      !/[。！？.!?]/u.test(source.text[range.end - 1]));
  const visibleQuote =
    clippedStart || clippedEnd
      ? prefix(
          fragment,
          MAX_SNIPPET_LENGTH - Number(clippedStart) - Number(clippedEnd),
          MAX_SNIPPET_GRAPHEMES - Number(clippedStart) - Number(clippedEnd),
        )
      : fragment;
  const snippet = visibleQuote
    ? (clippedStart ? "…" : "") + visibleQuote + (clippedEnd ? "…" : "")
    : undefined;
  let anchor: SemanticAnchor | undefined;
  if (span.kind === "diagram") {
    anchor = {
      kind: "diagram",
      fingerprint: semanticDiagramFingerprint(source.text.slice(span.start, span.end)),
    };
  } else if (visibleQuote) {
    const quoteEnd = snippetStart + visibleQuote.length;
    let before = context(
      source.text.slice(Math.max(span.start, snippetStart - CONTEXT_LENGTH * 2), snippetStart),
      true,
    );
    let after = context(
      source.text.slice(quoteEnd, Math.min(span.end, quoteEnd + CONTEXT_LENGTH * 2)),
    );
    const flatSource = source.text.replaceAll("\n", " ");
    const repeated = flatSource.indexOf(visibleQuote) !== flatSource.lastIndexOf(visibleQuote);
    if (repeated && (!before || !after)) {
      const index = source.spans.indexOf(span);
      const previous = source.spans[index - 1];
      const next = source.spans[index + 1];
      if (!before && previous && previous.kind !== "diagram") {
        before = context(
          source.text.slice(
            Math.max(previous.start, previous.end - CONTEXT_LENGTH * 2),
            previous.end,
          ),
          true,
        );
      }
      if (!after && next && next.kind !== "diagram") {
        after = context(
          source.text.slice(next.start, Math.min(next.end, next.start + CONTEXT_LENGTH * 2)),
        );
      }
    }
    anchor = {
      kind: "text",
      quote: visibleQuote,
      before: before || undefined,
      after: after || undefined,
    };
  }
  const semanticEvidence: SemanticEvidence = { version: 1, heading, anchor };
  return { semanticSnippet: snippet, semanticEvidence };
}

function compactNotePreview(
  source: Projection,
  candidate: TextRange | undefined,
  selected: Passage,
  headings: Map<Span, string[]>,
  query: ReturnType<typeof queryEvidence>,
) {
  if (
    !candidate ||
    candidate.start !== 0 ||
    candidate.end !== source.text.length ||
    query.diagram ||
    selected.answersQuery ||
    selected.span.kind === "code" ||
    query.relevance(source.text.slice(selected.range.start, selected.range.end)) >= 12 ||
    new Set(Array.from(headings.values(), (path) => path.join("\n"))).size < 2
  )
    return;
  // A vector shared by several short sections cannot disambiguate a weak lexical hit.
  // Keep the verified excerpt readable and open the note without a passage anchor.
  let start = candidate.start;
  let end = candidate.end;
  for (const span of source.spans) {
    if (span.kind !== "diagram" && (query.code || span.kind !== "code")) continue;
    if (span.end <= selected.range.start) start = span.end;
    else {
      end = span.start;
      break;
    }
  }
  const text = normalizeSemanticText(source.text.slice(start, end));
  const fragment = prefix(text, MAX_SNIPPET_LENGTH, MAX_SNIPPET_GRAPHEMES);
  if (!fragment) return;
  return fragment.length < text.length
    ? prefix(fragment, MAX_SNIPPET_LENGTH - 1, MAX_SNIPPET_GRAPHEMES - 1) + "…"
    : fragment;
}

export function semanticEvidenceTypeFor(evidence: {
  semanticSnippet?: string;
  semanticEvidence?: SemanticEvidence;
  direct?: boolean;
}): SemanticEvidenceType | undefined {
  if (evidence.semanticSnippet?.trim()) {
    return evidence.direct === true && evidence.semanticEvidence?.anchor ? "direct" : "related";
  }
  if (evidence.semanticEvidence?.heading?.length) return "heading";
  return undefined;
}

export function selectSemanticEvidence(
  title: string,
  source: Projection,
  config: Parameters<typeof semanticChunks>[2],
  candidates: Candidate[],
  query: string,
): {
  semanticEvidence: SemanticEvidence;
  semanticSnippet?: string;
  kind?: Span["kind"];
  ordinal?: number;
  direct?: boolean;
  codeText?: string;
  codeLanguage?: string;
  fallback?: "unaligned" | "empty" | "preview";
} {
  const matches = new Map(candidates.map((candidate) => [candidate.ordinal, candidate]));
  const hits = new Map<number, TextRange>();
  const structured = candidates.some((candidate) => candidate.range);
  if (structured) {
    for (const { ordinal, range, text } of candidates) {
      if (
        !range ||
        range.start < 0 ||
        range.end < range.start ||
        range.end > source.text.length ||
        (range.start !== range.end &&
          !text.endsWith("\n" + source.text.slice(range.start, range.end)))
      )
        return { semanticEvidence: { version: 1 }, fallback: "unaligned" };
      hits.set(ordinal, range);
    }
  } else {
    const lastOrdinal = Math.max(...matches.keys());
    let ordinal = 0;
    for (const chunk of semanticChunks(title, source.text, config)) {
      const match = matches.get(ordinal);
      if (match) {
        if (chunk.text !== match.text)
          return { semanticEvidence: { version: 1 }, fallback: "unaligned" };
        hits.set(ordinal, chunk);
      }
      if (ordinal++ >= lastOrdinal) break;
    }
  }
  if (hits.size !== matches.size)
    return { semanticEvidence: { version: 1 }, fallback: "unaligned" };

  const queryInfo = queryEvidence(query, structured);
  const codeMasks: CodeMaskCache = new Map();
  const headings = headingPaths(source, hits.values());
  let selected: { passage: Passage; ordinal: number } | undefined;
  for (const candidate of candidates) {
    const hit = hits.get(candidate.ordinal);
    if (!hit) continue;
    let best: Passage | undefined;
    for (let i = firstIntersectingSpan(source.spans, hit.start); i < source.spans.length; i++) {
      const span = source.spans[i];
      if (span.start >= hit.end) break;
      const passage = makePassage(source, span, headings.get(span), hit, queryInfo, codeMasks);
      if (
        passage &&
        (!best ||
          (comparePassages(passage, best) ||
            Number(best.span.kind === "heading") - Number(span.kind === "heading")) > 0)
      )
        best = passage;
    }
    if (best && (!selected || comparePassages(best, selected.passage) > 0))
      selected = { passage: best, ordinal: candidate.ordinal };
  }
  if (!selected) return { semanticEvidence: { version: 1 }, fallback: "empty" };
  if (!selected.passage.answersQuery) {
    if (structured)
      return {
        ...presentation(source, selected.passage),
        kind: selected.passage.span.kind,
        ordinal: selected.ordinal,
        direct: false,
        codeText: selected.passage.codeText,
        codeLanguage: selected.passage.codeLanguage,
      };
    const nearby = nearbyAnswer(source, selected.passage, queryInfo, codeMasks);
    if (nearby)
      return {
        ...presentation(source, nearby),
        kind: nearby.span.kind,
        ordinal: selected.ordinal,
        direct: nearby.answersQuery,
        codeText: nearby.codeText,
        codeLanguage: nearby.codeLanguage,
      };
  }
  const preview = compactNotePreview(source, hits.get(0), selected.passage, headings, queryInfo);
  if (preview)
    return {
      semanticSnippet: preview,
      semanticEvidence: { version: 1 },
      fallback: "preview",
      kind: selected.passage.span.kind,
      ordinal: selected.ordinal,
      direct: false,
      codeText: selected.passage.codeText,
      codeLanguage: selected.passage.codeLanguage,
    };
  return {
    ...presentation(source, selected.passage),
    kind: selected.passage.span.kind,
    ordinal: selected.ordinal,
    direct: selected.passage.answersQuery,
    codeText: selected.passage.codeText,
    codeLanguage: selected.passage.codeLanguage,
  };
}

export function selectHeadingEvidence(
  title: string,
  source: Projection,
  config: Parameters<typeof semanticChunks>[2],
  heading: string[] | undefined,
  query: string,
  offset?: number,
) {
  const target = heading?.at(-1)?.trim();
  if (!target) return;
  const normalizedTarget = normalizeSemanticText(target);
  const candidates = source.spans.filter(
    (span) =>
      span.kind === "heading" &&
      normalizeSemanticText(source.text.slice(span.start, span.end)).trim() === normalizedTarget,
  );
  const span =
    (offset === undefined ? undefined : candidates.filter(({ start }) => start <= offset).at(-1)) ??
    candidates[0];
  if (!span) return;
  return selectSemanticEvidence(
    title,
    source,
    config,
    [
      {
        ordinal: -1,
        score: 1,
        text: "\n" + source.text.slice(span.start, span.end),
        range: { start: span.start, end: span.end },
      },
    ],
    query,
  );
}
