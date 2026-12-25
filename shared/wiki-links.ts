import { Lexer } from "marked";
import { maskHtmlAttributeValues } from "./markdown-attributes";
import { normalizeNoteId } from "./note-id";

type MarkdownInterval = { start: number; end: number };
type BlockToken = {
  type: string;
  raw: string;
  text?: string;
  tokens?: BlockToken[];
  items?: BlockToken[];
  header?: { tokens: BlockToken[] }[];
  rows?: { tokens: BlockToken[] }[][];
};

function sourceLineIntervals(source: string): MarkdownInterval[] {
  const lines: MarkdownInterval[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character !== "\n" && character !== "\r") continue;
    const end = index + (character === "\r" && source[index + 1] === "\n" ? 2 : 1);
    lines.push({
      start,
      end,
    });
    if (end === index + 2) index += 1;
    start = end;
  }
  if (start < source.length)
    lines.push({
      start,
      end: source.length,
    });
  return lines;
}

/** Finds fenced and indented block code using the same Markdown grammar as the editor. */
export function findCodeFenceIntervals(markdown: string): MarkdownInterval[] {
  if (!/[`~]{3}|\t| {4}/u.test(markdown)) return [];
  return markdownBlocks(markdown).code;
}

function collectInlineLinks(
  markdown: string,
  token: BlockToken,
  range: MarkdownInterval,
  links: MarkdownInterval[],
) {
  const table = token.type === "table";
  const block = markdown.slice(range.start, range.end);
  // Marked strips container prefixes, normalizes CRLF and unescapes table pipes.
  // Match inline tokens in document order against the original source.
  let position = 0;
  const visit = (children: BlockToken[]) => {
    for (const child of children) {
      if (child.type !== "link" && child.type !== "image" && child.tokens?.length) {
        visit(child.tokens);
        continue;
      }
      const protectedLink = child.type === "link" || child.type === "image";
      const from = position;
      let first = -1;
      for (const line of child.raw.split("\n")) {
        if (!line) continue;
        const raw = table ? line.replaceAll("|", "\\|") : line;
        const offset = block.indexOf(raw, position);
        if (offset < 0) {
          if (protectedLink) links.push(range);
          position = from;
          break;
        }
        if (first < 0) first = offset;
        position = offset + raw.length;
      }
      if (protectedLink && first >= 0 && position > from)
        links.push({ start: range.start + first, end: range.start + position });
    }
  };
  if (table) {
    for (const cell of token.header ?? []) visit(cell.tokens);
    for (const row of token.rows ?? []) for (const cell of row) visit(cell.tokens);
  } else if (token.tokens) visit(token.tokens);
}

const LINK_MARKER = /[\[<:@]|www\./iu;

function markdownBlocks(markdown: string, scanLinks = false) {
  const code: MarkdownInterval[] = [];
  const links: MarkdownInterval[] = [];
  const tables: MarkdownInterval[] = [];
  const normalized = markdown.replace(/\r\n|\r/g, "\n");
  const lexer = new Lexer();
  const tokens = lexer.blockTokens(normalized, lexer.tokens);
  // 先收齐整篇引用定义，仅为可能含链接的块展开行内语法。
  if (scanLinks) {
    for (const entry of lexer.inlineQueue) {
      if (!LINK_MARKER.test(entry.src)) continue;
      lexer.state.inRawBlock = false;
      lexer.inlineTokens(entry.src, entry.tokens);
    }
  }
  const process = (children: BlockToken[], source: string, lines: MarkdownInterval[]) => {
    const lineStarts = [0];
    for (let index = 0; index < source.length; index += 1) {
      if (source[index] === "\n") lineStarts.push(index + 1);
    }
    const lineAt = (offset: number) => {
      let low = 0;
      let high = lineStarts.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (lineStarts[middle]! <= offset) low = middle + 1;
        else high = middle;
      }
      return low - 1;
    };
    let cursor = 0;
    for (const token of children) {
      const start = source.indexOf(token.raw, cursor);
      if (start === -1) continue;
      cursor = start + token.raw.length;
      if (
        !(scanLinks && LINK_MARKER.test(token.raw)) &&
        !["code", "blockquote", "list", "list_item", "table"].includes(token.type)
      )
        continue;
      const tokenLines = lines.slice(lineAt(start), lineAt(cursor - 1) + 1);
      if (!tokenLines.length) continue;
      const range = { start: tokenLines[0]!.start, end: tokenLines[tokenLines.length - 1]!.end };
      if (token.type === "table") tables.push(range);
      if (token.type === "code") code.push(range);
      else if (token.type === "def") links.push(range);
      else if (token.type === "list" && token.items) {
        process(token.items, token.raw, tokenLines);
      } else if (
        (token.type === "blockquote" || token.type === "list_item") &&
        token.tokens &&
        token.text !== undefined
      ) {
        // Container text loses prefixes/indentation but preserves physical lines.
        // Reuse their source ranges instead of duplicating Markdown's strip rules.
        process(token.tokens, token.text, tokenLines);
      } else if (scanLinks) {
        collectInlineLinks(markdown, token, range, links);
      }
    }
  };
  process(tokens as BlockToken[], normalized, sourceLineIntervals(markdown));

  return { code, links, tables };
}

/** Finds inline code outside block code, with matching complete backtick runs. */
export function findInlineCodeIntervals(
  markdown: string,
  blocks = findCodeFenceIntervals(markdown),
): MarkdownInterval[] {
  const intervals: MarkdownInterval[] = [];
  const regex = /(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g;
  let start = 0;
  for (let index = 0; index <= blocks.length; index += 1) {
    const end = blocks[index]?.start ?? markdown.length;
    const segment = markdown.slice(start, end);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(segment)) !== null) {
      intervals.push({ start: start + match.index, end: start + match.index + match[0].length });
    }
    start = blocks[index]?.end ?? markdown.length;
    regex.lastIndex = 0;
  }
  return intervals;
}

export type WikiLinkMatch = {
  raw: string;
  target: string;
  label?: string;
  alias?: string;
  start: number;
  end: number;
};

// Markdown table cells escape the field separators when serializing.
export const WIKI_LINK_PATTERN =
  /\[\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\\?\|(\\\][^\\\]\r\n|]+|[^\\\]\r\n|]+)(?:\\?\|(\\\][^\\\]\r\n|]+|[^\\\]\r\n|]+))?)?\]\]/gi;

export function encodeWikiLinkComponent(value: string) {
  return /[\[\]|\x60<\r\n\\]/u.test(value)
    ? `\\]${encodeURIComponent(JSON.stringify(value))}`
    : value;
}

export function formatWikiLink(target: string, label?: string, alias?: string | null) {
  const fallback = label || "未命名笔记";
  return `[[${normalizeNoteId(target)}${label || alias ? `|${encodeWikiLinkComponent(fallback)}` : ""}${alias ? `|${encodeWikiLinkComponent(alias)}` : ""}]]`;
}

/** Decodes a label or alias captured from wiki-link Markdown. */
export function decodeWikiLinkComponent(value: string) {
  if (!value.startsWith("\\]")) return value;
  try {
    const decoded: unknown = JSON.parse(decodeURIComponent(value.slice(2)));
    return typeof decoded === "string" ? decoded : value;
  } catch {
    return value;
  }
}

export function wikiLinkDisplayText(label?: string | null, alias?: string | null) {
  return alias || label || "未命名笔记";
}

export function replaceWikiLinksWithText(
  markdown: string,
  preserveMarkdown = false,
  display = (link: WikiLinkMatch) => wikiLinkDisplayText(link.label, link.alias),
) {
  let cursor = 0;
  const parts: string[] = [];
  for (const link of extractWikiLinks(markdown)) {
    const label = display(link);
    // Escape punctuation before a second Markdown parse so labels stay literal.
    const text = preserveMarkdown
      ? label.replace(/[!-\/:-@\[-`{-~]/g, "\\$&").replace(/\r\n|[\r\n]/g, " ")
      : label;
    parts.push(markdown.slice(cursor, link.start), text);
    cursor = link.end;
  }
  return cursor > 0 ? parts.join("") + markdown.slice(cursor) : markdown;
}

function wikiLinkIsEscaped(source: string, start: number) {
  let preceding = start;
  while (preceding > 0 && source[preceding - 1] === "\\") preceding -= 1;
  return (start - preceding) % 2 === 1;
}

/**
 * Extracts all Wiki-link matches in Markdown outside code fences and inline code.
 */
export function extractWikiLinks(markdown: string): WikiLinkMatch[] {
  if (!markdown || !markdown.includes("[[")) return [];

  const regex = new RegExp(WIKI_LINK_PATTERN.source, WIKI_LINK_PATTERN.flags);
  if (!regex.test(markdown)) return [];
  regex.lastIndex = 0;

  const source = maskHtmlAttributeValues(markdown);
  const codeFences = findCodeFenceIntervals(source);
  const inlineCodes = findInlineCodeIntervals(source, codeFences);
  let codeFenceIndex = 0;
  let inlineCodeIndex = 0;
  const isContainedIn = (
    intervals: MarkdownInterval[],
    index: number,
    start: number,
    end: number,
  ) => {
    while (index < intervals.length && intervals[index]!.end <= start) index += 1;
    const interval = intervals[index];
    return {
      index,
      contains: Boolean(interval && start >= interval.start && end <= interval.end),
    };
  };

  const matches: WikiLinkMatch[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(source)) !== null) {
    const raw = markdown.slice(match.index, match.index + match[0].length);
    const target = normalizeNoteId(match[1]!);
    const label = match[2] ? decodeWikiLinkComponent(match[2]) : undefined;
    const alias = match[3] ? decodeWikiLinkComponent(match[3]) : undefined;
    const start = match.index;
    const end = start + raw.length;

    if (wikiLinkIsEscaped(source, start)) continue;
    const fenceResult = isContainedIn(codeFences, codeFenceIndex, start, end);
    codeFenceIndex = fenceResult.index;
    const inlineResult = isContainedIn(inlineCodes, inlineCodeIndex, start, end);
    inlineCodeIndex = inlineResult.index;
    if (fenceResult.contains || inlineResult.contains) continue;

    matches.push({
      raw,
      target,
      label,
      alias: alias || undefined,
      start,
      end,
    });
  }

  return matches;
}

/**
 * Extracts a concise human-readable snippet around an index in Markdown.
 */
export function extractContextSnippet(
  markdown: string,
  matchStart: number,
  matchEnd: number,
  maxLength = 120,
): string {
  return contextSnippetWithOffset(markdown, matchStart, matchEnd, maxLength).snippet;
}

export function contextSnippetWithOffset(
  markdown: string,
  matchStart: number,
  matchEnd: number,
  maxLength = 120,
) {
  // One extra character beyond the snippet tells us whether it cuts the line.
  const beforeStart = Math.max(0, matchStart - maxLength - 1);
  const before = markdown.slice(beforeStart, matchStart);
  const after = markdown.slice(matchEnd, matchEnd + maxLength + 1);
  const lineStart = beforeStart + before.lastIndexOf("\n") + 1;
  const nextBreak = after.indexOf("\n");
  const lineEnd = matchEnd + (nextBreak === -1 ? after.length : nextBreak);

  const fits = lineEnd - lineStart <= maxLength;
  const remaining = Math.max(0, maxLength - (matchEnd - matchStart));
  const start = fits ? lineStart : Math.max(lineStart, matchStart - Math.floor(remaining / 2));
  const end = fits ? lineEnd : Math.min(lineEnd, Math.max(matchEnd, start + maxLength));
  const prefix = start > lineStart ? "…" : "";
  const suffix = end < lineEnd ? "…" : "";
  const text = markdown.slice(start, end);
  return {
    snippet: prefix + text.trim() + suffix,
    snippetOffset: prefix.length + matchStart - start - (text.length - text.trimStart().length),
  };
}

export type UnlinkedMentionMatch = {
  start: number;
  end: number;
  matchText: string;
  snippet: string;
};

type UnlinkedMentionLocation = Pick<UnlinkedMentionMatch, "start" | "end" | "matchText">;

function mentionExclusions(source: string) {
  // Intervals to exclude: code fences, inline codes, wiki links, markdown links/images
  const { code: codeBlocks, links } = LINK_MARKER.test(source)
    ? markdownBlocks(source, true)
    : { code: findCodeFenceIntervals(source), links: [] };
  const excludedIntervals: MarkdownInterval[] = [
    ...codeBlocks,
    ...links,
    ...findInlineCodeIntervals(source, codeBlocks),
  ];

  const wikiRegex = new RegExp(WIKI_LINK_PATTERN.source, WIKI_LINK_PATTERN.flags);
  let wMatch: RegExpExecArray | null;
  while ((wMatch = wikiRegex.exec(source)) !== null) {
    if (!wikiLinkIsEscaped(source, wMatch.index))
      excludedIntervals.push({ start: wMatch.index, end: wMatch.index + wMatch[0].length });
  }

  excludedIntervals.sort((a, b) => a.start - b.start);

  // Coalesce the union so each candidate can advance through exclusions once.
  const mergedIntervals: MarkdownInterval[] = [];
  for (const interval of excludedIntervals) {
    const previous = mergedIntervals[mergedIntervals.length - 1];
    if (previous && interval.start <= previous.end) {
      previous.end = Math.max(previous.end, interval.end);
    } else {
      mergedIntervals.push({ ...interval });
    }
  }

  return mergedIntervals;
}

export function createMentionMatcher(markdown: string) {
  let source: string | undefined;
  let exclusions: MarkdownInterval[] | undefined;
  return function* matches(targetTitle: string): Generator<UnlinkedMentionLocation, void> {
    const trimmed = targetTitle.trim();
    if (trimmed.length < 2) return;

    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    source ??= maskHtmlAttributeValues(markdown);
    const isIdentifier = /^[a-zA-Z0-9_-]+$/.test(trimmed);
    const regex = new RegExp(isIdentifier ? `(?<![\\w-])${escaped}(?![\\w-])` : escaped, "gi");
    let match = regex.exec(source);
    if (!match) return;

    const mergedIntervals = (exclusions ??= mentionExclusions(source));
    let excludedIndex = 0;
    for (; match; match = regex.exec(source)) {
      const start = match.index;
      const end = start + match[0].length;
      while (excludedIndex < mergedIntervals.length && mergedIntervals[excludedIndex]!.end <= start)
        excludedIndex += 1;
      const interval = mergedIntervals[excludedIndex];
      if (interval && interval.start < end && start < interval.end) continue;
      if (wikiLinkIsEscaped(markdown, start)) continue;
      yield { start, end, matchText: markdown.slice(start, end) };
    }
  };
}

export function iterateUnlinkedMentionsInMarkdown(markdown: string, targetTitle: string) {
  return createMentionMatcher(markdown)(targetTitle);
}

/** Finds mentions outside wiki links, code, images and Markdown link URLs. */
export function findUnlinkedMentionsInMarkdown(
  markdown: string,
  targetTitle: string,
): UnlinkedMentionMatch[] {
  return Array.from(iterateUnlinkedMentionsInMarkdown(markdown, targetTitle), (match) => ({
    ...match,
    snippet: extractContextSnippet(markdown, match.start, match.end),
  }));
}

export function countUnlinkedMentionsInMarkdown(
  markdown: string,
  targetTitle: string,
  limit: number,
) {
  let count = 0;
  for (const _ of iterateUnlinkedMentionsInMarkdown(markdown, targetTitle)) {
    if (count >= Math.max(1, limit)) return { count, complete: false };
    count++;
  }
  return { count, complete: true };
}

/** Converts an unlinked mention at [start, end] into a Wiki-link. */
export function linkMentionInMarkdown(
  markdown: string,
  start: number,
  end: number,
  targetId: string,
  targetTitle: string,
): string {
  const mention = markdown.slice(start, end);
  const link = formatWikiLink(targetId, targetTitle, mention === targetTitle ? undefined : mention);
  const inTable =
    markdown.includes("|") &&
    markdownBlocks(markdown).tables.some((range) => range.start <= start && end <= range.end);
  return (
    markdown.slice(0, start) + (inTable ? link.replaceAll("|", "\\|") : link) + markdown.slice(end)
  );
}
