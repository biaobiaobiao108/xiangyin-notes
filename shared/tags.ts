import { findCodeFenceIntervals } from "./wiki-links";
import { maskHtmlAttributeValues } from "./markdown-attributes";

const TAG_CHARACTER_PATTERN = /[\p{L}\p{N}_-]/u;
const TAG_QUERY_PATTERN = /^#([\p{L}\p{N}_-]+)$/u;
const WHITESPACE_CHARACTER_PATTERN = /\s/u;
export const NOTE_TAG_MAX_LENGTH = 40;

type Fence = {
  marker: "`" | "~";
  length: number;
  markerEnd: number;
};

const LINE_BREAK_PATTERN = /[\r\n]/g;

export function normalizeTag(tag: string) {
  return tag.normalize("NFKC").toLocaleLowerCase("zh-CN");
}

function tagCharacterAt(markdown: string, index: number) {
  const codePoint = markdown.codePointAt(index);
  return codePoint === undefined ? "" : String.fromCodePoint(codePoint);
}

export type TagRange = {
  start: number;
  end: number;
  tag: string;
};

function lineBounds(markdown: string, start: number) {
  LINE_BREAK_PATTERN.lastIndex = start;
  const lineBreak = LINE_BREAK_PATTERN.exec(markdown)?.index ?? -1;
  const end = lineBreak === -1 ? markdown.length : lineBreak;
  const next =
    lineBreak === -1
      ? markdown.length
      : lineBreak + (markdown[lineBreak] === "\r" && markdown[lineBreak + 1] === "\n" ? 2 : 1);
  return { end, next, hasBreak: lineBreak !== -1 };
}

type MarkdownSegment = { start: number; end: number };
type BacktickRun = { start: number; end: number; length: number; indexForLength: number };
type EscapedTagRange = { start: number; end: number; hashIndex: number; backslashCount: number };

function collectVisibleSegments(markdown: string) {
  const codeBlocks = [
    ...findCodeFenceIntervals(markdown),
    ...findFencedCodeIntervals(markdown),
  ].sort((a, b) => a.start - b.start);
  const segments: MarkdownSegment[] = [];
  let cursor = 0;
  for (const codeBlock of codeBlocks) {
    if (cursor < codeBlock.start) segments.push({ start: cursor, end: codeBlock.start });
    cursor = Math.max(cursor, codeBlock.end);
  }
  if (cursor < markdown.length) segments.push({ start: cursor, end: markdown.length });
  return segments;
}

function lineFence(markdown: string, lineStart: number, lineEnd: number): Fence | null {
  let cursor = lineStart;
  let indentation = 0;
  while (
    cursor < lineEnd &&
    indentation < 4 &&
    (markdown[cursor] === " " || markdown[cursor] === "\t")
  ) {
    cursor += 1;
    indentation += 1;
  }
  if (indentation > 3) return null;

  while (cursor < lineEnd && markdown[cursor] === ">") {
    cursor += 1;
    if (markdown[cursor] === " " || markdown[cursor] === "\t") cursor += 1;
    indentation = 0;
    while (
      cursor < lineEnd &&
      indentation < 4 &&
      (markdown[cursor] === " " || markdown[cursor] === "\t")
    ) {
      cursor += 1;
      indentation += 1;
    }
    if (indentation > 3) return null;
  }

  const marker = markdown[cursor];
  if (marker !== "`" && marker !== "~") return null;
  let length = 0;
  while (cursor + length < lineEnd && markdown[cursor + length] === marker) length += 1;
  if (length < 3) return null;
  const markerEnd = cursor + length;
  if (marker === "`") {
    for (let index = markerEnd; index < lineEnd; index += 1) {
      if (markdown[index] === "`") return null;
    }
  }
  return { marker, length, markerEnd };
}

function isClosingFence(
  markdown: string,
  opening: Fence,
  candidate: Fence | null,
  lineEnd: number,
) {
  if (!candidate || candidate.marker !== opening.marker || candidate.length < opening.length)
    return false;
  for (let index = candidate.markerEnd; index < lineEnd; index += 1) {
    if (markdown[index] !== " " && markdown[index] !== "\t") return false;
  }
  return true;
}

function findFencedCodeIntervals(markdown: string): MarkdownSegment[] {
  if (!/[`~]/u.test(markdown)) return [];
  const intervals: MarkdownSegment[] = [];
  let fence: Fence | null = null;
  let fenceStart = 0;
  let lineStart = 0;

  while (lineStart <= markdown.length) {
    const { end: lineEnd, next: lineNext, hasBreak } = lineBounds(markdown, lineStart);
    const candidateFence = lineFence(markdown, lineStart, lineEnd);
    if (!fence && candidateFence) {
      fence = candidateFence;
      fenceStart = lineStart;
    } else if (fence && isClosingFence(markdown, fence, candidateFence, lineEnd)) {
      intervals.push({ start: fenceStart, end: lineNext });
      fence = null;
    }

    if (!hasBreak) break;
    lineStart = lineNext;
  }

  if (fence) intervals.push({ start: fenceStart, end: markdown.length });
  return intervals;
}

function collectBacktickRuns(markdown: string, segment: MarkdownSegment) {
  const runs: BacktickRun[] = [];
  const byLength = new Map<number, BacktickRun[]>();
  let cursor = segment.start;
  while (cursor < segment.end) {
    if (markdown[cursor] !== "`") {
      cursor += 1;
      continue;
    }
    const start = cursor;
    while (cursor < segment.end && markdown[cursor] === "`") cursor += 1;
    const group = byLength.get(cursor - start) ?? [];
    const run = { start, end: cursor, length: cursor - start, indexForLength: group.length };
    group.push(run);
    byLength.set(run.length, group);
    runs.push(run);
  }
  return { runs, byLength };
}

/**
 * Hashtags inside a URL or a Markdown link target are fragments, not tags:
 * `https://example.com/doc#section-2`, `//cdn.example.com/a#top`, `[摘要](#jump)`.
 * Everything back to the previous whitespace is treated as the enclosing token.
 */
function collectTagsOutsideCode(
  markdown: string,
  start: number,
  end: number,
  ranges: TagRange[],
  escapedRanges?: EscapedTagRange[],
) {
  let tokenStartsLikeUrl = false;
  let hasUrlScheme = false;
  let inMarkdownLinkDestination = false;
  const updateTokenStart = (index: number) => {
    tokenStartsLikeUrl = markdown.startsWith("//", index);
    if (!tokenStartsLikeUrl && index + 4 <= end)
      tokenStartsLikeUrl = markdown.slice(index, index + 4).toLowerCase() === "www.";
  };
  updateTokenStart(start);

  for (let index = start; index < end; index += 1) {
    const character = markdown[index]!;
    if (WHITESPACE_CHARACTER_PATTERN.test(character)) {
      updateTokenStart(index + 1);
      hasUrlScheme = false;
      inMarkdownLinkDestination = false;
      continue;
    }
    if (index >= start + 2 && markdown.slice(index - 2, index + 1) === "://") hasUrlScheme = true;
    if (character === "(" && markdown[index - 1] === "]") inMarkdownLinkDestination = true;
    if (character === ")") inMarkdownLinkDestination = false;
    if (character !== "#" || markdown[index - 1] === "#") continue;
    if (hasUrlScheme || tokenStartsLikeUrl || inMarkdownLinkDestination) continue;
    const tagStart = index + 1;
    if (!TAG_CHARACTER_PATTERN.test(tagCharacterAt(markdown, tagStart))) continue;

    let tagEnd = tagStart;
    while (tagEnd < end) {
      const character = tagCharacterAt(markdown, tagEnd);
      if (!TAG_CHARACTER_PATTERN.test(character)) break;
      tagEnd += character.length;
    }
    // Keep body-derived tags within the same bound as explicit MCP tag inputs.
    // Still skip the complete token so a long hashtag cannot expose a suffix as a tag.
    if (tagEnd - tagStart > NOTE_TAG_MAX_LENGTH) {
      index = tagEnd - 1;
      continue;
    }
    let backslashCount = 0;
    while (index - backslashCount - 1 >= start && markdown[index - backslashCount - 1] === "\\")
      backslashCount += 1;
    if (backslashCount % 2 === 1) {
      escapedRanges?.push({
        start: index - backslashCount,
        end: tagEnd,
        hashIndex: index,
        backslashCount,
      });
    } else {
      ranges.push({ start: index, end: tagEnd, tag: markdown.slice(tagStart, tagEnd) });
    }
    index = tagEnd - 1;
  }
}

function collectSegmentTagRanges(
  markdown: string,
  segment: MarkdownSegment,
  ranges: TagRange[],
  escapedRanges?: EscapedTagRange[],
) {
  const { runs, byLength } = collectBacktickRuns(markdown, segment);
  let cursor = segment.start;
  let runIndex = 0;

  while (runIndex < runs.length) {
    const run = runs[runIndex];
    if (run.start > cursor)
      collectTagsOutsideCode(markdown, cursor, run.start, ranges, escapedRanges);

    const sameLengthRuns = byLength.get(run.length) ?? [];
    const closingRun = sameLengthRuns[run.indexForLength + 1];
    if (closingRun) {
      cursor = closingRun.end;
      while (runIndex < runs.length && runs[runIndex].start < cursor) runIndex += 1;
    } else {
      cursor = run.end;
      runIndex += 1;
    }
  }

  if (cursor < segment.end)
    collectTagsOutsideCode(markdown, cursor, segment.end, ranges, escapedRanges);
}

/** Finds unescaped body hashtag ranges, excluding fenced and inline code. */
export function findTagRanges(markdown: string) {
  const source = maskHtmlAttributeValues(markdown);
  const ranges: TagRange[] = [];
  for (const segment of collectVisibleSegments(source))
    collectSegmentTagRanges(source, segment, ranges);
  return ranges;
}

/** Preserves escaped hashtag semantics when Markdown is parsed and serialized by the rich-text editor. */
export function preserveEscapedHashtagsForEditor(markdown: string) {
  if (!markdown.includes("\\#")) return markdown;
  const source = maskHtmlAttributeValues(markdown);
  const escapedRanges: EscapedTagRange[] = [];
  const ignoredRanges: TagRange[] = [];
  for (const segment of collectVisibleSegments(source))
    collectSegmentTagRanges(source, segment, ignoredRanges, escapedRanges);
  if (escapedRanges.length === 0) return markdown;

  const parts: string[] = [];
  let cursor = 0;
  for (const range of escapedRanges) {
    parts.push(markdown.slice(cursor, range.start));
    parts.push(
      `${"\\".repeat(range.backslashCount - 1)}#\u2060${markdown.slice(range.hashIndex + 1, range.end)}`,
    );
    cursor = range.end;
  }
  parts.push(markdown.slice(cursor));
  return parts.join("");
}

/** Returns the first line of trailing tag-only lines, if the note has a tag footer. */
export function findTrailingTagFooterStart(markdown: string) {
  const ranges = findTagRanges(markdown);
  if (ranges.length === 0) return null;

  const isWhitespace = (start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      if (!WHITESPACE_CHARACTER_PATTERN.test(markdown[index])) return false;
    }
    return true;
  };
  const previousLineBreak = (end: number) => {
    const lineFeed = markdown.lastIndexOf("\n", end - 1);
    const carriageReturn = markdown.lastIndexOf("\r", end - 1);
    const start = Math.max(lineFeed, carriageReturn);
    if (start < 0) return null;
    const isCrLf = markdown[start] === "\n" && markdown[start - 1] === "\r";
    return {
      start: isCrLf ? start - 1 : start,
      length: isCrLf ? 2 : 1,
    };
  };

  let lineEnd = markdown.length;
  while (lineEnd > 0 && (markdown[lineEnd - 1] === "\n" || markdown[lineEnd - 1] === "\r")) {
    lineEnd -= markdown[lineEnd - 1] === "\n" && markdown[lineEnd - 2] === "\r" ? 2 : 1;
  }

  let rangeIndex = ranges.length - 1;
  let footerStart: number | null = null;
  while (lineEnd >= 0) {
    const lineBreak = previousLineBreak(lineEnd);
    const lineStart = lineBreak ? lineBreak.start + lineBreak.length : 0;
    while (rangeIndex >= 0 && ranges[rangeIndex].start >= lineEnd) rangeIndex -= 1;

    let hasTag = false;
    let onlyTags = true;
    let cursor = lineEnd;
    while (rangeIndex >= 0 && ranges[rangeIndex].start >= lineStart) {
      const range = ranges[rangeIndex];
      hasTag = true;
      if (!isWhitespace(range.end, cursor)) onlyTags = false;
      cursor = range.start;
      rangeIndex -= 1;
    }
    if (!isWhitespace(lineStart, cursor)) onlyTags = false;

    if (isWhitespace(lineStart, lineEnd)) {
      // Ignore blank lines before or after a tag footer.
    } else if (!hasTag || !onlyTags) {
      return footerStart;
    } else {
      footerStart = lineStart;
    }

    if (!lineBreak) break;
    lineEnd = lineBreak.start;
  }
  return footerStart;
}

/** Extracts unique body hashtags in first-seen order, excluding fenced and inline code. */
export function extractTags(markdown: string) {
  if (!/#([\p{L}\p{N}_-])/u.test(markdown)) return [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const range of findTagRanges(markdown)) {
    const normalized = normalizeTag(range.tag);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push(range.tag);
  }
  return tags;
}

/** Removes visible body hashtag markers that match any normalized tag name. */
export function removeTagsFromMarkdown(markdown: string, tags: string[]) {
  const targets = new Set(tags.map(normalizeTag).filter(Boolean));
  if (targets.size === 0) return markdown;

  const ranges = findTagRanges(markdown).filter((range) => targets.has(normalizeTag(range.tag)));
  if (ranges.length === 0) return markdown;
  let result = "";
  let lineStart = 0;
  let rangeIndex = 0;

  while (lineStart <= markdown.length) {
    const { end: lineEnd, next: lineNext, hasBreak } = lineBounds(markdown, lineStart);

    while (rangeIndex < ranges.length && ranges[rangeIndex].end <= lineStart) rangeIndex += 1;
    let lineCursor = lineStart;
    let lineHasRemovedTag = false;
    let nextRangeIndex = rangeIndex;
    const removalRanges: { start: number; end: number }[] = [];
    while (nextRangeIndex < ranges.length && ranges[nextRangeIndex].start < lineEnd) {
      const range = ranges[nextRangeIndex];
      let start = range.start;
      let end = range.end;
      while (end < lineEnd && (markdown[end] === " " || markdown[end] === "\t")) end += 1;
      if (end === range.end) {
        while (start > lineStart && (markdown[start - 1] === " " || markdown[start - 1] === "\t"))
          start -= 1;
      }
      removalRanges.push({ start, end });
      lineHasRemovedTag = true;
      nextRangeIndex += 1;
    }

    if (lineHasRemovedTag) {
      let remainingLine = "";
      for (const range of removalRanges) {
        if (range.end <= lineCursor) continue;
        remainingLine += markdown.slice(lineCursor, Math.max(lineCursor, range.start));
        lineCursor = Math.max(lineCursor, range.end);
      }
      remainingLine += markdown.slice(lineCursor, lineEnd);
      const lastRemoval = removalRanges[removalRanges.length - 1];
      if (lastRemoval && /^[\t ]*$/u.test(markdown.slice(lastRemoval.end, lineEnd))) {
        remainingLine = remainingLine.replace(/[\t ]+$/u, "");
      }
      if (remainingLine.trim().length > 0)
        result += remainingLine + markdown.slice(lineEnd, lineNext);
    } else {
      result += markdown.slice(lineStart, lineNext);
    }

    rangeIndex = nextRangeIndex;
    if (!hasBreak) break;
    lineStart = lineNext;
  }
  if (!/(?:\r\n|\n|\r)$/u.test(markdown)) result = result.replace(/(?:\r\n|\n|\r)$/u, "");
  return result;
}

export function parseTagQuery(query: string) {
  const match = query.trim().match(TAG_QUERY_PATTERN);
  return match ? normalizeTag(match[1]) : null;
}

export function hasTag(markdown: string, tag: string) {
  const normalizedTarget = normalizeTag(tag);
  if (!normalizedTarget) return false;
  return extractTags(markdown).some((candidate) => normalizeTag(candidate) === normalizedTarget);
}
