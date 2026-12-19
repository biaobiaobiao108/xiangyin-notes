import { normalizeSemanticText } from "../shared/semantic-text";
import type { projectSemanticSource } from "./semantic-chunks";
import { removeQueryEcho } from "./semantic-hybrid";
import { isWindowQuery, windowAnswerIntent } from "./semantic-window-policy";

type SpanKind = ReturnType<typeof projectSemanticSource>["spans"][number]["kind"];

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
export const SENTENCE_SEGMENTER =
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
  kind: SpanKind;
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
  context: { kind: SpanKind; heading?: string[]; language?: string },
) {
  const intent = answerIntent(normalizeSemanticText(query).normalize("NFKC").toLowerCase());
  if (intent?.kind !== "procedure") return false;
  return intent.matches(text, context);
}

export function queryEvidence(query: string, structured = false) {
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
