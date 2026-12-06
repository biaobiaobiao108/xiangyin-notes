import { normalizeSemanticText } from "../shared/semantic-text";

const WINDOW = /窗口|窗格|分屏/u;
const KEY =
  /\b(?:(?:ctrl|control|cmd|command|alt|option|shift|meta)\s*\+\s*[\p{L}\p{N}]|f(?:[1-9]|1[0-2])\b)|[⌃⌥⇧⌘]/iu;
const WINDOW_NOISE =
  /以.{0,20}为准|查阅|详见|请参考|(?:不能|不会|无法|不要|别|无需|不必)\s*(?:聚焦|切到|切换|移动|关闭)/u;
const ACTION_DELIMITER = /[。！？!?；;，,\n]+|或者?/u;
const QUERY_ACTION_DELIMITER = /[。！？!?；;，,\n]+|并(?:且)?|然后|再把?|同时|以及|或者?/u;
const NEGATED_WINDOW =
  /(?:不要|不想|不能|不会|无法|没法|无需|不必|不用|别|不|避免)(?:再|去|通过|使用|用)?(?:把|将)?(?:当前|这个|这些|其他|其它|其余|所有|全部|窗口|窗格|分屏|焦点|\s)*(?:关闭|关掉|切换|切到|聚焦|移动|移到|挪动|打开|恢复|重新打开)[^，,。！？!?；;\n]*/gu;
const WINDOW_OPERATION = /删除|移除/u;
const ELIDED_WINDOW =
  /(切换|切到|跳到)\s*(下一个|上一扇|上一个|下个)(?!\s*(?:窗口|窗格|分屏|单词|词|行|字符|标签页|页|文件|项目|目录|命令|会话))/gu;

export type WindowAction =
  | { kind: "next" }
  | { kind: "previous"; alsoNext: boolean }
  | { kind: "restore" }
  | { kind: "close"; scope: "unspecified" | "current" | "others" | "all" }
  | { kind: "focus" | "move"; directions: string[]; adjacent: boolean; allDirections: boolean };

export type WindowIntent = {
  kind: "window";
  actions: WindowAction[];
  matches(text: string): boolean;
};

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

export function isWindowQuery(query: string) {
  return WINDOW.test(query);
}

export function windowAnswerIntent(query: string): WindowIntent | undefined {
  const normalized = normalizeSemanticText(query).normalize("NFKC").toLowerCase();
  const completed = completeElidedWindowObject(normalized)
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
  const windowContext = WINDOW.test(normalized) || WINDOW.test(completed);
  const actions = uniqueActions(
    clauses
      .map((clause) => windowAction(clause, windowContext))
      .filter((action): action is WindowAction => action !== undefined),
  );
  if (!actions.length) {
    if (WINDOW.test(normalized) && WINDOW_OPERATION.test(normalized))
      return { kind: "window", actions, matches: () => false };
    return;
  }
  return {
    kind: "window",
    actions,
    matches: (text: string) => {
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
  };
}

export function queryWindowActionMatchers(query: string) {
  const intent = windowAnswerIntent(query);
  if (!intent) return;
  return intent.actions.map((action) => (text: string) => textAnswersAction(text, action));
}

export function isExplicitWindowQuery(query: string) {
  return windowAnswerIntent(query)?.kind === "window";
}
