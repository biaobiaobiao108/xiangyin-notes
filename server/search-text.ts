import { isMermaidLanguage } from "../shared/markdown-lexer";
import { replaceWikiLinksWithText } from "../shared/wiki-links";
import { Lexer } from "marked";

const SEARCH_PATTERN_CACHE_LIMIT = 256;
// Patterns are non-global, so reused expressions keep no match state.
const searchPatterns = new Map<string, RegExp>();

function searchPattern(term: string) {
  const cached = searchPatterns.get(term);
  if (cached) {
    searchPatterns.delete(term);
    searchPatterns.set(term, cached);
    return cached;
  }

  const hasNonAscii = /[^\x00-\x7F]/.test(term);
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), hasNonAscii ? "iu" : "i");
  if (searchPatterns.size >= SEARCH_PATTERN_CACHE_LIMIT)
    searchPatterns.delete(searchPatterns.keys().next().value!);
  searchPatterns.set(term, pattern);
  return pattern;
}

export function searchContains(text: string, term: string) {
  if (!text || !term) return false;
  return searchPattern(term).test(text);
}

type MarkdownTextToken = {
  type: string;
  depth?: number;
  lang?: string;
  text?: string;
  tokens?: MarkdownTextToken[];
  items?: MarkdownTextToken[];
  header?: MarkdownTextToken[];
  rows?: MarkdownTextToken[][];
};

type MarkdownTextBlock = {
  kind: "heading" | "prose" | "list" | "table" | "code" | "diagram";
  depth?: number;
  tableHeader?: boolean;
  language?: string;
};

type MarkdownTextOutput = {
  write(text: string): void;
  block?(block: MarkdownTextBlock, render: () => void): void;
};

function appendMarkdownText(token: MarkdownTextToken, output: MarkdownTextOutput) {
  if (!output.block) {
    appendMarkdownToken(token, output);
    return;
  }
  let block: MarkdownTextBlock | undefined;
  switch (token.type) {
    case "heading":
      block = { kind: "heading", depth: token.depth };
      break;
    case "code":
      block = {
        kind: isMermaidLanguage(token.lang) ? "diagram" : "code",
        language: token.lang,
      };
      break;
    case "list_item":
      block = { kind: "list" };
      break;
    case "paragraph":
      block = { kind: "prose" };
      break;
  }
  if (block) output.block(block, () => appendMarkdownToken(token, output));
  else appendMarkdownToken(token, output);
}

function appendMarkdownToken(token: MarkdownTextToken, output: MarkdownTextOutput) {
  if (token.type === "image") {
    if (typeof token.text === "string") output.write(token.text);
    return;
  }
  if (token.type === "html") {
    const text = visibleHtmlText(token.text ?? "");
    if (text) output.write(text);
    return;
  }
  if (token.type === "br" || token.type === "space") {
    output.write("\n");
    return;
  }
  if (token.type === "table") {
    const rows = [...(token.header ? [token.header] : []), ...(token.rows ?? [])];
    for (const [index, row] of rows.entries()) {
      const render = () => {
        for (const cell of row) {
          for (const child of cell.tokens ?? []) appendMarkdownText(child, output);
          output.write(" ");
        }
        output.write("\n");
      };
      if (output.block)
        output.block({ kind: "table", tableHeader: index === 0 && !!token.header }, render);
      else render();
    }
    return;
  }
  if (token.items) {
    for (const item of token.items) appendMarkdownText(item, output);
    output.write("\n");
    return;
  }
  if (token.tokens?.length) {
    for (const child of token.tokens) appendMarkdownText(child, output);
  } else if (typeof token.text === "string") {
    output.write(token.text);
  }
  if (
    token.type === "paragraph" ||
    token.type === "heading" ||
    token.type === "blockquote" ||
    token.type === "list_item" ||
    token.type === "code"
  )
    output.write("\n");
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

function decodeHtmlEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const codePoint =
        entity[1]?.toLowerCase() === "x"
          ? Number.parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
      return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    return HTML_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function visibleHtmlText(value: string) {
  if (!value.includes("<")) return decodeHtmlEntities(value);
  return decodeHtmlEntities(
    value
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  );
}

export function normalizeSearchTitle(title: string) {
  return title.trim().normalize("NFKC").toLocaleLowerCase("zh-CN");
}

export function normalizeSearchWhitespace(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/** Plain, visible note text used for search and search snippets. */
export function searchableTextFromMarkdown(
  markdown: string,
  parsedTokens?: ReturnType<Lexer["lex"]>,
  wikiLinkText?: Parameters<typeof replaceWikiLinksWithText>[2],
) {
  return normalizeSearchWhitespace(visibleMarkdownText(markdown, parsedTokens, wikiLinkText));
}

function visibleMarkdownText(
  markdown: string,
  parsedTokens?: ReturnType<Lexer["lex"]>,
  wikiLinkText?: Parameters<typeof replaceWikiLinksWithText>[2],
) {
  const output: string[] = [];
  const writer: MarkdownTextOutput = { write: (text) => output.push(text) };
  for (const token of markdownTextTokens(markdown, parsedTokens, wikiLinkText))
    appendMarkdownText(token, writer);
  return output.join("");
}

function markdownTextTokens(
  markdown: string,
  parsedTokens?: ReturnType<Lexer["lex"]>,
  wikiLinkText?: Parameters<typeof replaceWikiLinksWithText>[2],
) {
  if (!markdown) return [];
  const source = replaceWikiLinksWithText(markdown, true, wikiLinkText);
  return ((source === markdown ? parsedTokens : undefined) ??
    new Lexer({ gfm: true }).lex(source)) as MarkdownTextToken[];
}

export type MarkdownTextSpan = MarkdownTextBlock & { start: number; end: number };

export function projectMarkdownText(
  markdown: string,
  wikiLinkText?: Parameters<typeof replaceWikiLinksWithText>[2],
  collectSpans = false,
) {
  if (!collectSpans)
    return { text: visibleMarkdownText(markdown, undefined, wikiLinkText), spans: [] };
  const parts: string[] = [];
  const spans: MarkdownTextSpan[] = [];
  let offset = 0;
  let active: MarkdownTextBlock | undefined;
  let previous: MarkdownTextBlock | undefined;
  const output: MarkdownTextOutput = {
    write(text) {
      if (!text) return;
      const start = offset;
      offset += text.length;
      parts.push(text);
      if (active) {
        const last = spans.at(-1);
        if (last && previous === active && last.end === start) last.end = offset;
        else spans.push({ ...active, start, end: offset });
      }
      previous = active;
    },
    block(block, render) {
      if (block.kind === "prose" && active?.kind === "list") {
        render();
        return;
      }
      const parent = active;
      active = block;
      render();
      active = parent;
    },
  };
  for (const token of markdownTextTokens(markdown, undefined, wikiLinkText)) {
    if (
      token.type === "space" ||
      token.type === "list" ||
      token.type === "table" ||
      token.type === "blockquote"
    )
      appendMarkdownText(token, output);
    else output.block?.({ kind: "prose" }, () => appendMarkdownText(token, output));
  }
  return { text: parts.join(""), spans };
}

// `instr` is case-sensitive. Only use it when no character in the term has a
// case mapping, so it is equivalent to the case-insensitive regex.
export function searchTermNeedsCaseFolding(term: string) {
  return Array.from(term).some(
    (character) => character.toLowerCase() !== character || character.toUpperCase() !== character,
  );
}

function quoteFtsTerm(term: string) {
  return `"${term.replaceAll('"', '""')}"`;
}

function simpleCaseVariants(character: string) {
  // Unicode simple case folding does not equate dotless i with ASCII I.
  if (character === "ı") return [character];
  const variants = new Set([character]);
  const pending = [character];
  while (pending.length) {
    const current = pending.shift()!;
    for (const candidate of [current.toLowerCase(), current.toUpperCase()]) {
      if (Array.from(candidate).length !== 1 || variants.has(candidate)) continue;
      variants.add(candidate);
      pending.push(candidate);
    }
  }
  return [...variants];
}

function ftsTermExpression(term: string) {
  let variants = [""];
  let expanded = false;
  for (const character of term) {
    const choices =
      (character.codePointAt(0) ?? 0) > 0x7f ? simpleCaseVariants(character) : [character];
    if (choices.length > 1) expanded = true;
    if (variants.length * choices.length > 32) {
      variants = [...new Set([term, term.toLowerCase(), term.toUpperCase()])];
      break;
    }
    variants = variants.flatMap((prefix) => choices.map((choice) => prefix + choice));
  }
  if (!expanded) return quoteFtsTerm(term);
  return `(${variants.map(quoteFtsTerm).join(" OR ")})`;
}

/** Builds an AND query while covering simple Unicode case-fold differences in trigram FTS. */
export function buildFtsMatchQuery(tokens: readonly string[]) {
  return tokens.map(ftsTermExpression).join(" AND ");
}

export function searchSnippet(text: string, termsJson: string) {
  const terms = JSON.parse(termsJson) as string[];
  let match = -1;
  for (const term of terms) {
    const index = text.search(searchPattern(term));
    if (index !== -1 && (match === -1 || index < match)) match = index;
  }
  let start = Math.max(0, match);
  for (let count = 0; count < 60 && start > 0; count++) {
    start--;
    if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start--;
  }
  let end = start;
  for (let count = 0; count < 200 && end < text.length; count++) {
    end += (text.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  }
  return text.slice(start, end);
}
