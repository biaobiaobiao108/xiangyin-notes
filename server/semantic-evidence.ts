import { normalizeSemanticText, semanticDiagramFingerprint } from "../shared/semantic-text";
import type { SemanticAnchor, SemanticEvidence } from "../shared/types";
import { stripCodeComments } from "./code-comments";
import { semanticChunks, textCharacters, type projectSemanticSource } from "./semantic-chunks";
import { removeQueryEcho } from "./semantic-hybrid";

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

const WINDOW = /窗口|窗格|分屏/u;
const KEY =
  /\b(?:(?:ctrl|control|cmd|command|alt|option|shift|meta)\s*\+\s*[\p{L}\p{N}]|f(?:[1-9]|1[0-2])\b)|[⌃⌥⇧⌘]/iu;
const WINDOW_NOISE =
  /以.{0,20}为准|查阅|详见|请参考|(?:不能|不会|无法|不要|别|无需|不必)\s*(?:聚焦|切到|切换|移动|关闭)/u;
const META_EVIDENCE =
  /已通过|不能回归|测试记录|测试用例|复现基线|当前摘录|预期结果|验收标准|边界反例|定义问法|测试问法|不生成按键|命中相应行|同块排序|原问法|夹具|正确答案|原笔记|生词|不能压过|\bfixture\b/iu;
const ACTION_DELIMITER = /[。！？!?；;，,\n]+|或者?/u;
const QUERY_ACTION_DELIMITER = /[。！？!?；;，,\n]+|并(?:且)?|然后|再把?|同时|以及|或者?/u;
const NEGATED_WINDOW =
  /(?:不要|不想|不能|不会|无法|没法|无需|不必|不用|别|不|避免)(?:再|去|通过|使用|用)?(?:把|将)?(?:当前|这个|这些|其他|其它|其余|所有|全部|窗口|窗格|分屏|焦点|\s)*(?:关闭|关掉|切换|切到|聚焦|移动|移到|挪动|打开|恢复|重新打开)[^，,。！？!?；;\n]*/gu;
const WINDOW_OPERATION = /删除|移除/u;
const ELIDED_WINDOW =
  /(切换|切到|跳到)\s*(下一个|上一扇|上一个|下个)(?!\s*(?:窗口|窗格|分屏|单词|词|行|字符|标签页|页|文件|项目|目录|命令|会话))/gu;
const OPERATION_QUERY =
  /(?:怎么|如何|怎样)[^。！？]{0,12}(?:打开|关闭|切换|移动|删除|移除|调整|设置|配置|更新|创建|新建|导入|导出|安装|重启|启动|停止|恢复|重命名|验证)/u;
type WindowAction =
  | { kind: "next" }
  | { kind: "previous"; alsoNext: boolean }
  | { kind: "restore" }
  | { kind: "close"; scope: "unspecified" | "current" | "others" | "all" }
  | { kind: "focus" | "move"; directions: string[]; adjacent: boolean; allDirections: boolean };

const ALL_DIRECTIONS = ["左", "右", "上", "下"] as const;

function windowAction(text: string, windowContext = false) {
  const hasWindow = WINDOW.test(text);
  if (!hasWindow && !windowContext) return;
  if (/重新打开|恢复(?:最近)?|撤销关闭/u.test(text)) return { kind: "restore" } as const;
  const previous =
    /(?:上一个|上一扇|上个)(?:窗口|窗格|分屏)/u.test(text) ||
    /(?:上一个|上一扇|上个)\s*[/、]\s*(?:下一个|下个)(?:窗口|窗格|分屏)/u.test(text) ||
    (windowContext && /(?:切换|切到|跳到)\s*(?:上一个|上一扇|上个)(?:\s|$)/u.test(text));
  const next =
    /(?:切换|切到|聚焦|跳到)[^。！？；，,]{0,6}(?:下一个|下一扇|下个)(?:窗口|窗格|分屏)/u.test(
      text,
    ) ||
    /(?:上一个\s*[/、]\s*)?下一个(?:窗口|窗格|分屏)/u.test(text) ||
    (windowContext && /(?:切换|切到|跳到)\s*(?:下一个|下个)(?:\s|$)/u.test(text));
  if (previous)
    return {
      kind: "previous",
      alsoNext: /(?:下一个|下个)(?:窗口|窗格|分屏)?/u.test(text),
    } as const;
  if (next) return { kind: "next" } as const;
  if (/只保留\s*(?:当前|这[个])(?:的)?(?:窗口|窗格|分屏)/u.test(text))
    return { kind: "close", scope: "others" } as const;
  if (/关闭(?:掉)?\s*(?:所有|全部)\s*(?:的)?(?:窗口|窗格|分屏)/u.test(text))
    return { kind: "close", scope: "all" } as const;
  if (/关闭.{0,8}(?:窗口|窗格|分屏)|(?:窗口|窗格|分屏).{0,8}关闭/u.test(text)) {
    const target = text.match(
      /关闭(?:掉)?\s*(?:所有|全部)?\s*(当前|这[个扇]|其他|其它|其余)(?:的)?(?:窗口|窗格|分屏)/u,
    )?.[1];
    const scope = !target ? "unspecified" : /^(?:当前|这)/u.test(target) ? "current" : "others";
    return { kind: "close", scope } as const;
  }
  const direction =
    text.match(
      /(?:向|往|聚焦|切到|切换到|移[到至]|挪[到至])\s*([左右上下](?:\/[左右上下])*)/u,
    )?.[1] ?? text.match(/([左右上下])(?:边|侧|方)(?:的)?(?:窗口|窗格|分屏)/u)?.[1];
  const directions = direction?.split("/") ?? [];
  const focus =
    /聚焦|焦点.{0,8}(?:切[换到]|[移挪][动到至])|(?:切[换到]|[移挪][动到至]).{0,8}焦点|切换(?:活动)?(?:窗口|窗格|分屏)/u.test(
      text,
    );
  const adjacent = /旁边|相邻/u.test(text);
  const allDirections = /方向键|各方向|任意方向|所有方向|四个方向/u.test(text);
  if (focus || (/(?:切到|切换到)/u.test(text) && (directions.length || adjacent)))
    return { kind: "focus", directions, adjacent, allDirections } as const;
  if ((hasWindow || windowContext) && /移动|移[到至]|挪[动到至]/u.test(text))
    return { kind: "move", directions, adjacent, allDirections } as const;
}

function windowActionAnswers(target: WindowAction, candidate: WindowAction | undefined) {
  if (!candidate) return false;
  if (target.kind === "next")
    return candidate.kind === "next" || (candidate.kind === "previous" && candidate.alsoNext);
  if (target.kind === "previous") return candidate.kind === "previous";
  if (target.kind === "restore") return candidate.kind === "restore";
  if (candidate.kind !== target.kind) return false;
  if (target.kind === "close" && candidate.kind === "close") {
    if (target.scope === "unspecified") return true;
    if (target.scope === "all") return candidate.scope === "all";
    return (
      candidate.scope === target.scope ||
      (target.scope === "current" && candidate.scope === "unspecified")
    );
  }
  if (
    (target.kind === "focus" || target.kind === "move") &&
    (candidate.kind === "focus" || candidate.kind === "move")
  ) {
    if (target.allDirections)
      return (
        candidate.allDirections ||
        ALL_DIRECTIONS.every((direction) => candidate.directions.includes(direction))
      );
    if (candidate.allDirections) return true;
    if (candidate.directions.length > 0)
      return target.directions.every((direction) => candidate.directions.includes(direction));
    return target.directions.length === 0 && !target.adjacent;
  }
  return false;
}

function textAnswersAction(text: string, target: WindowAction) {
  if (META_EVIDENCE.test(text)) return false;
  const clauses = text.split(ACTION_DELIMITER);
  const answered = clauses.some((clause) => {
    if (!KEY.test(clause) || WINDOW_NOISE.test(clause)) return false;
    return windowActionAnswers(target, windowAction(clause, true));
  });
  if (!answered) return false;
  return !clauses.some((clause) => {
    if (!KEY.test(clause) || WINDOW_NOISE.test(clause)) return false;
    const action = windowAction(clause, true);
    return action !== undefined && !windowActionAnswers(target, action);
  });
}

function actionKey(action: WindowAction) {
  if (action.kind === "close") return `close:${action.scope}`;
  if (action.kind === "previous") return `previous:${action.alsoNext}`;
  if (action.kind === "focus" || action.kind === "move")
    return `${action.kind}:${action.directions.join("/")}:${action.adjacent}:${action.allDirections}`;
  return action.kind;
}

function uniqueActions(actions: WindowAction[]) {
  const seen = new Set<string>();
  return actions.filter((action) => {
    const key = actionKey(action);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function completeElidedWindowObject(query: string) {
  return query.replace(ELIDED_WINDOW, "$1$2窗口");
}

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
  const completed = completeElidedWindowObject(query)
    .replace(NEGATED_WINDOW, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const clauses = completed
    .replace(/而不是|并不是|而非|并非|不是(?=\s*(?:把|将|切|聚焦|移动|移到|关闭))/gu, "，$&")
    .split(QUERY_ACTION_DELIMITER)
    .map((clause) => clause.trim())
    .filter(
      (clause) =>
        !/^(?:(?:请|也)\s*)?(?:而不是|并不是|不是|而非|并非|(?:不要|别|无需|不必)\s*(?=把|将|再|切|聚焦|移动|移到|挪|关闭))/u.test(
          clause,
        ),
    );
  const windowContext = WINDOW.test(query) || WINDOW.test(completed);
  const actions = uniqueActions(
    clauses
      .map((clause) => windowAction(clause, windowContext))
      .filter((action): action is WindowAction => action !== undefined),
  );
  if (!actions.length) {
    if (WINDOW.test(query) && WINDOW_OPERATION.test(query))
      return {
        kind: "window",
        actions: [] as WindowAction[],
        matches: () => false,
      } as const;
    return;
  }
  return {
    kind: "window",
    actions,
    matches: (text: string) => {
      if (META_EVIDENCE.test(text)) return false;
      const answered = text.split(ACTION_DELIMITER).some((clause) => {
        if (!KEY.test(clause) || WINDOW_NOISE.test(clause)) return false;
        const action = windowAction(clause, true);
        return actions.some((target) => windowActionAnswers(target, action));
      });
      if (!answered) return false;
      return !text.split(ACTION_DELIMITER).some((clause) => {
        if (!KEY.test(clause) || WINDOW_NOISE.test(clause)) return false;
        const action = windowAction(clause, true);
        return (
          action !== undefined && !actions.some((target) => windowActionAnswers(target, action))
        );
      });
    },
  } as const;
}

export function queryWindowActionMatchers(query: string) {
  const intent = explicitAnswerIntent(normalizeSemanticText(query).normalize("NFKC").toLowerCase());
  if (intent?.kind !== "window") return;
  return intent.actions.map((action) => (text: string) => textAnswersAction(text, action));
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

export function isExplicitWindowQuery(query: string) {
  return (
    explicitAnswerIntent(normalizeSemanticText(query).normalize("NFKC").toLowerCase())?.kind ===
    "window"
  );
}

export function isOperationQuery(query: string) {
  return WINDOW.test(query) || OPERATION_QUERY.test(query);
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
    matches: (text, { kind, heading, introduction, language }) => {
      const evidenceText = kind === "code" ? stripCodeComments(text, language) : text;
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
  const intent = structured
    ? explicit?.kind === "window"
      ? explicit
      : isOperationQuery(phrase)
        ? answerIntent(phrase)
        : undefined
    : answerIntent(phrase);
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
    metaSensitive: isOperationQuery(query),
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

function makePassage(
  source: Projection,
  span: Span,
  heading: string[] | undefined,
  hit: TextRange,
  query: ReturnType<typeof queryEvidence>,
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
  const shortCode =
    context.introduction && span.end - span.start <= MAX_SNIPPET_GRAPHEMES - 2
      ? trimRange(source.text, span)
      : undefined;
  const ranges =
    shortCode &&
    query.intent?.matches(
      normalizeSemanticText(source.text.slice(shortCode.start, shortCode.end)),
      context,
    )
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
    const codeText = span.kind === "code" ? stripCodeComments(text, span.language) : undefined;
    const matchingText = codeText ?? text;
    const evidenceText = query.withoutEcho ? query.withoutEcho(matchingText) : matchingText;
    if (!evidenceText.trim()) continue;
    if (query.metaSensitive && META_EVIDENCE.test(evidenceText)) continue;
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
    const passage = makePassage(source, span, selected.heading, span, query);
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
  const headings = headingPaths(source, hits.values());
  let selected: { passage: Passage; ordinal: number } | undefined;
  for (const candidate of candidates) {
    const hit = hits.get(candidate.ordinal);
    if (!hit) continue;
    let best: Passage | undefined;
    for (let i = firstIntersectingSpan(source.spans, hit.start); i < source.spans.length; i++) {
      const span = source.spans[i];
      if (span.start >= hit.end) break;
      const passage = makePassage(source, span, headings.get(span), hit, queryInfo);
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
    const nearby = nearbyAnswer(source, selected.passage, queryInfo);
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
