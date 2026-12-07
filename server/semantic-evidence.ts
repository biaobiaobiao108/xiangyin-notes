import { normalizeSemanticText, semanticDiagramFingerprint } from "../shared/semantic-text";
import type { SemanticAnchor, SemanticEvidence, SemanticEvidenceType } from "../shared/types";
import { maskCodeComments } from "./code-comments";
import { semanticChunks, textCharacters, type projectSemanticSource } from "./semantic-chunks";
import { removeQueryEcho } from "./semantic-hybrid";
import { isWindowQuery, windowAnswerIntent } from "./semantic-window-policy";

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

const OPERATION_QUERY =
  /(?:怎么|如何|怎样)[^。！？]{0,12}(?:打开|关闭|切换|移动|删除|移除|调整|设置|配置|更新|创建|新建|导入|导出|安装|重启|启动|停止|恢复|重命名|验证)/u;
function explicitAnswerIntent(query: string) {
  const definition = query.match(/^(?:什么是\s*(.+?)|(.+?)\s*是什么)[?？。]*$/u);
  if (definition) {
    const subject = (definition[1] ?? definition[2]).replace(/^[a-z][\w .+-]*\s*的\s*/u, "").trim();
    if (subject.length < 2) return;
    return {
      kind: "definition",
      matches: (text: string) =>
        text.toLowerCase().startsWith(subject) &&
        /^\s*(?:是|指|表示|意为)/u.test(text.slice(subject.length)),
    } as const;
  }
  return windowAnswerIntent(query);
}

const WORD_SEGMENTER =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "word" })
    : undefined;
const SENTENCE_SEGMENTER =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "sentence" })
    : undefined;
const QUERY_FILLER = new Set([
  "怎么",
  "如何",
  "什么",
  "哪些",
  "哪个",
  "为什么",
  "哪里",
  "发生",
  "怎样",
  "请问",
  "the",
  "a",
  "an",
  "what",
  "how",
  "why",
  "where",
  "which",
  "is",
  "to",
  "for",
  "of",
  "需要",
  "正在",
  "使用",
  "能否",
  "一个",
  "一份",
  "现在",
  "操作",
]);

export function queryTerms(query: string, includeHanPairs = true) {
  const words = WORD_SEGMENTER
    ? Array.from(WORD_SEGMENTER.segment(query))
        .filter((part) => part.isWordLike)
        .map((part) => part.segment)
    : (query.match(/[\p{L}\p{N}_-]+/gu) ?? []);
  const terms = new Set(
    words.filter((word) => !QUERY_FILLER.has(word) && (word.length >= 2 || word === query)),
  );
  for (const name of query.match(/[\w-]+(?:[./:=][\w-]+)+|--[\w-]+/gu) ?? []) terms.add(name);
  if (!includeHanPairs) return terms;
  // ICU may emit one Han character at a time for compound terms such as 横向 and 分屏.
  for (const match of query.matchAll(/\p{Script=Han}{2,}/gu)) {
    const characters = Array.from(match[0]);
    for (let i = 1; i < characters.length; i++) {
      const term = characters[i - 1] + characters[i];
      if (!QUERY_FILLER.has(term)) terms.add(term);
    }
  }
  return terms;
}

const QUANTITY = "(?:[0-9]+(?:[.,][0-9]+)?|[零〇一二三四五六七八九十百千万两半]+)\\s*";
const MEASUREMENTS = [
  {
    question: /多久|多长时间|多少(?:秒|分钟|小时|天|周|月|年)|\bhow long\b/iu,
    value: new RegExp(
      QUANTITY +
        "(?:毫秒|秒|分钟|小时|天|周|个月|年|ms\\b|seconds?\\b|minutes?\\b|hours?\\b|days?\\b|weeks?\\b|months?\\b|years?\\b)",
      "iu",
    ),
  },
  {
    question:
      /(?:大小|容量).{0,10}(?:上限|限制|多少|最大)|多少\s*(?:字节|[kmg]i?b)|\bhow (?:large|big)\b|\b(?:size|capacity) limit\b/iu,
    value: new RegExp(QUANTITY + "(?:字节|[kmgt]i?b\\b|bytes?\\b)", "iu"),
  },
  {
    question: /(?:几|多少)次|\bhow many times\b/iu,
    value: new RegExp(QUANTITY + "(?:次|遍|times?\\b|attempts?\\b)", "iu"),
  },
];
const HOW = /如何|怎么|怎样|步骤|\bhow (?:to|do|can|should)\b/iu;
const REFERENCE_ONLY =
  /请(?:先)?(?:参阅|查阅|参考|阅读)|详见|以.{0,20}为准|\b(?:refer to|see (?:the|our))\b/iu;
const GENERIC_CODE_INTRO =
  /示例|例如|仅供|演示|注意事项|说明如下|如下所示|请(?:先)?(?:参阅|查阅|参考|阅读)|详见/iu;
const QUESTION_CODE_INTRO = /^(?:如何|怎么|怎样|为什么|是否|能否|要不要)/iu;
const NEGATED_CODE_INTRO = /(?:不要|别|勿|无需|不必|不能|无法|避免)/iu;
const PROSE_ONLY_CODE = /^[\p{Script=Han}\s，。！？；：、（）【】《》“”‘’…—]+$/u;
const INSTRUCTION =
  /^(?:先|接着|然后|请)?\s*(?:运行|执行|打开|选择|点击|输入|设置|安装|复制|粘贴|启用|关闭|按下|使用|将|run\b|execute\b|open\b|choose\b|select\b|click\b|type\b|set\b|install\b|copy\b|press\b|enable\b|enter\b)\s*\S/iu;
const ENGLISH_DEFINITION = /^what (?:is|are)\s+(?:(?:a|an|the)\s+)?(.+?)\s*[?]*$/iu;
type AnswerContext = {
  kind: Span["kind"];
  heading?: string[];
  introduction?: string;
  language?: string;
};
type AnswerIntent = {
  kind: "definition" | "window" | "procedure" | "measurement";
  matches(text: string, context: AnswerContext): boolean;
};

export function isOperationQuery(query: string) {
  return isWindowQuery(query) || OPERATION_QUERY.test(query);
}

function answerIntent(query: string): AnswerIntent | undefined {
  const explicit = explicitAnswerIntent(query);
  if (explicit) return explicit;

  const subject = ENGLISH_DEFINITION.exec(query)?.[1];
  if (subject) {
    return {
      kind: "definition",
      matches: (text) => {
        const statement = text.toLowerCase().replace(/^(?:a|an|the)\s+/u, "");
        return (
          statement.startsWith(subject) &&
          /^\s+(?:is|are|means|refers to)\b/u.test(statement.slice(subject.length))
        );
      },
    };
  }

  const measurement = MEASUREMENTS.find(({ question }) => question.test(query));
  if (!measurement && !HOW.test(query)) return;
  const topic = queryTerms(
    query
      .replace(measurement?.question ?? HOW, " ")
      .replace(/是多少|多少|\b(?:i|do|can|should|you)\b/giu, " "),
    !measurement,
  );
  if (!topic.size) return;
  // Question words and answer format alone do not connect a value or step to the query.
  const onTopic = (text: string, heading?: string) => {
    const value = text.normalize("NFKC").toLowerCase();
    const section = heading?.normalize("NFKC").toLowerCase();
    let covered = 0;
    let inPassage = 0;
    for (const term of topic) {
      if (value.includes(term)) inPassage++;
      else if (section?.includes(term)) covered++;
    }
    return (
      inPassage > 0 && inPassage + covered >= (measurement ? topic.size : Math.ceil(topic.size / 2))
    );
  };
  return {
    kind: measurement ? "measurement" : "procedure",
    matches: (text, { kind, heading, introduction }) => {
      const evidenceText = text;
      if (!evidenceText.trim()) return false;
      if (REFERENCE_ONLY.test(evidenceText) || /[?？]/u.test(evidenceText)) return false;
      if (measurement)
        return measurement.value.test(evidenceText) && onTopic(evidenceText, heading?.at(-1));
      if (kind === "code") {
        if (PROSE_ONLY_CODE.test(evidenceText)) return false;
        const headingText = heading?.at(-1);
        const codeIntroduction =
          introduction !== undefined &&
          !GENERIC_CODE_INTRO.test(introduction) &&
          !QUESTION_CODE_INTRO.test(introduction) &&
          !NEGATED_CODE_INTRO.test(introduction)
            ? introduction
            : undefined;
        return (
          onTopic(evidenceText, headingText) ||
          (codeIntroduction !== undefined && onTopic(codeIntroduction, headingText))
        );
      }
      return onTopic(evidenceText) && INSTRUCTION.test(evidenceText);
    },
  };
}

export function isDefinitionQuery(query: string) {
  return (
    answerIntent(normalizeSemanticText(query).normalize("NFKC").toLowerCase())?.kind ===
    "definition"
  );
}

export function isAnswerQuery(query: string) {
  return Boolean(answerIntent(normalizeSemanticText(query).normalize("NFKC").toLowerCase()));
}

export function procedureEvidenceAnswers(
  query: string,
  text: string,
  context: { kind: Span["kind"]; heading?: string[]; language?: string },
) {
  const intent = answerIntent(normalizeSemanticText(query).normalize("NFKC").toLowerCase());
  if (intent?.kind !== "procedure") return false;
  return intent.matches(text, context);
}

function queryEvidence(query: string, structured = false) {
  const phrase = normalizeSemanticText(query).normalize("NFKC").toLowerCase();
  const positivePhrase = phrase.replace(
    /(?:避免(?:通过|使用)?|不要(?:通过|使用)?|无需(?:通过|使用)?)\p{Script=Han}{2,}/gu,
    "",
  );
  const terms = queryTerms(positivePhrase);
  const code =
    /代码|命令|快捷键|配置|脚本|语法|\b(?:api|cli|shell|toml|json|sql|yaml|config|command|syntax)\b|--[\w-]|[A-Z][A-Z0-9]+_[A-Z0-9_]+|[`]/u.test(
      query,
    );
  const diagram = /图表|流程图|时序图|状态图|mermaid|diagram/iu.test(query);
  const diagramSource = diagram && /源码|语法|代码|\b(?:source|syntax|code)\b/iu.test(query);
  const narrative = /经过|起因|来龙去脉|怎么发生|发生了什么/u.test(query);
  const rights = /授权|许可|转载|copyright|licen[cs]e/iu;
  const explicit = explicitAnswerIntent(phrase);
  const intent = explicit?.kind === "window" ? explicit : answerIntent(phrase);
  const relevance = (text: string, heading?: string[]) => {
    const body = text.normalize("NFKC").toLowerCase();
    const sections = heading?.map((part) => part.normalize("NFKC").toLowerCase()) ?? [];
    const section = sections.at(-1) ?? "";
    let rank = phrase.length > 1 && body.includes(phrase) ? 12 : 0;
    if (sections.some((part) => part.length >= 2 && phrase.includes(part))) rank += 10;
    if (!structured && narrative && !rights.test(query) && rights.test(section)) return 0;
    for (const term of terms) {
      if (body.includes(term)) rank += Math.min(6, term.length) * 2;
      else if (section.includes(term)) rank += Math.min(6, term.length);
    }
    return rank;
  };
  return {
    code: code || structured,
    diagram: diagram || structured,
    diagramSource,
    relevance,
    intent,
    structured,
    withoutEcho: structured ? removeQueryEcho(query) : undefined,
  };
}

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
