import type { SqliteDatabase } from "./core";
import { normalizeNoteId } from "../shared/note-id";

import { projectMarkdownText } from "./search-text";
import type { WikiLinkMatch } from "../shared/wiki-links";

export type WikiLinkText = (link: WikiLinkMatch) => string;

type ChunkOptions = {
  chunkSize: number;
  chunkStrategy: "fixed" | "paragraph";
  documentPrefix: string;
  mergeShortChunks?: boolean;
};

type GraphemeSegmenter = {
  segment(input: string): Iterable<{ segment: string; index: number }>;
};

const SegmenterConstructor = (
  Intl as unknown as {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity: "grapheme" },
    ) => GraphemeSegmenter;
  }
).Segmenter;
const graphemeSegmenter = SegmenterConstructor
  ? new SegmenterConstructor(undefined, { granularity: "grapheme" })
  : undefined;

export function textCharacters(text: string) {
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), (part) => part.segment)
    : Array.from(text);
}

function fittedTitle(title: string, maxCharacters: number) {
  const characters = textCharacters(title);
  if (characters.length <= maxCharacters) return title;
  if (maxCharacters === 1) return characters[0];
  return characters.slice(0, maxCharacters - 1).join("") + "…";
}

function chunkPrefix(title: string, config: ChunkOptions) {
  const fullTitle = title.trim() || "未命名笔记";
  const availableTitleCharacters =
    config.chunkSize - textCharacters(config.documentPrefix).length - 2;
  const maxTitleCharacters =
    textCharacters(fullTitle).length <= availableTitleCharacters
      ? availableTitleCharacters
      : Math.max(1, Math.min(availableTitleCharacters, Math.floor(config.chunkSize / 2)));
  return config.documentPrefix + fittedTitle(fullTitle, maxTitleCharacters) + "\n";
}

export function projectSemanticSource(
  markdown: string,
  wikiLinkText: WikiLinkText,
  collectSpans: boolean,
) {
  const { text, spans } = projectMarkdownText(markdown, wikiLinkText, collectSpans);
  let spanIndex = 0;
  let boundary: "start" | "end" = "start";
  let removed = 0;
  const mapThrough = (limit: number, map: (position: number) => number) => {
    for (let span = spans[spanIndex]; span && span[boundary] <= limit; span = spans[spanIndex]) {
      span[boundary] = map(span[boundary]);
      if (boundary === "end") spanIndex++;
      boundary = boundary === "start" ? "end" : "start";
    }
  };
  // Keep the paragraph strategy's line separators. The fixed strategy replaces them with spaces.
  const normalized = text.replace(/\s+/gu, (whitespace: string, start: number) => {
    const end = start + whitespace.length;
    const separator =
      start === 0 || end === text.length ? "" : whitespace.includes("\n") ? "\n" : " ";
    mapThrough(start, (position) => position - removed);
    mapThrough(end, () => start - removed + separator.length);
    removed += whitespace.length - separator.length;
    return separator;
  });
  mapThrough(text.length, (position) => position - removed);
  return { text: normalized, spans };
}

type ChunkRange = { start: number; end: number };

function characterOffsets(text: string) {
  // The normalized stream has no CRLF pairs. Each ASCII or basic Han character
  // and the punctuation listed here occupies its own grapheme and UTF-16 slot.
  if (/^[\x00-\x7f\u4e00-\u9fff。！？、，；：“”《》（）]*$/u.test(text)) return;
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), (part) => part.index)
    : Array.from(text.matchAll(/./gsu), (part) => part.index);
}

function* splitLine(text: string, start: number, budget: number, offsets: number[] | undefined) {
  const length = offsets?.length ?? text.length;
  const offsetAt = (index: number) => start + (offsets ? (offsets[index] ?? text.length) : index);
  const overlap = Math.min(40, Math.floor(budget / 10));
  for (let index = 0; index < length; index += Math.max(1, budget - overlap)) {
    const end = Math.min(index + budget, length);
    yield { start: offsetAt(index), end: offsetAt(end) };
    if (end === length) break;
  }
}

function* paragraphRanges(text: string, budget: number): Generator<ChunkRange> {
  let group: ChunkRange | undefined;
  let size = 0;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(start, end);
    const offsets = characterOffsets(line);
    const length = offsets?.length ?? line.length;
    if (group && size + length + 1 > budget) {
      yield group;
      group = undefined;
      size = 0;
    }
    if (length > budget) {
      yield* splitLine(line, start, budget, offsets);
    } else {
      group = { start: group?.start ?? start, end };
      size += length + (size ? 1 : 0);
    }
    start = end + 1;
  }
  if (group) yield group;
}

export function* semanticChunks(title: string, source: string, config: ChunkOptions) {
  const prefix = chunkPrefix(title, config);
  const budget = config.chunkSize - textCharacters(prefix).length;
  if (budget < 1) throw new Error("笔记标题和文档前缀超过分段长度");
  if (!source) {
    yield { start: 0, end: 0, text: prefix.trim() };
    return;
  }
  const text = config.chunkStrategy === "fixed" ? source.replaceAll("\n", " ") : source;
  const ranges =
    config.chunkStrategy === "fixed"
      ? splitLine(text, 0, budget, characterOffsets(text))
      : paragraphRanges(text, budget);
  for (const range of ranges) yield { ...range, text: prefix + text.slice(range.start, range.end) };
}

export function* structuredSemanticChunks(
  title: string,
  source: ReturnType<typeof projectSemanticSource>,
  config: ChunkOptions,
) {
  type StructuredChunk = {
    start: number;
    end: number;
    heading: string[];
    contextPrefix: string;
    body: string;
    text: string;
  };
  const prefix = chunkPrefix(title, config);
  const budget = config.chunkSize - textCharacters(prefix).length;
  const minimumCharacters = 60;
  const headings: { depth: number; name: string }[] = [];
  let tableHeader = "";
  let group: ChunkRange | undefined;
  let emitted = false;
  const raw: StructuredChunk[] = [];

  function emit(range: ChunkRange, header = "") {
    const heading = headings.map(({ name }) => name);
    const context = [heading.join(" / "), header].filter(Boolean).join("\n");
    const contextLimit = Math.floor(budget / 3) - 1;
    const contextPrefix =
      context && contextLimit > 0 ? fittedTitle(context, contextLimit) + "\n" : "";
    const value = source.text.slice(range.start, range.end).trimEnd();
    if (!value) return [];
    emitted = true;
    const chunks: StructuredChunk[] = [];
    for (const part of splitLine(
      value,
      range.start,
      budget - textCharacters(contextPrefix).length,
      characterOffsets(value),
    )) {
      chunks.push({
        ...part,
        heading: [...heading],
        contextPrefix,
        body: source.text.slice(part.start, part.end),
        text: prefix + contextPrefix + source.text.slice(part.start, part.end),
      });
    }
    return chunks;
  }

  for (const span of source.spans) {
    if (
      group &&
      (span.kind !== "prose" ||
        textCharacters(source.text.slice(group.start, span.end)).length >
          Math.ceil((budget * 2) / 3))
    ) {
      const chunks = emit(group);
      if (config.mergeShortChunks) raw.push(...chunks);
      else yield* chunks;
      group = undefined;
    }
    if (span.kind === "heading") {
      const depth = span.depth ?? 1;
      while (headings.length && headings.at(-1)!.depth >= depth) headings.pop();
      const name = source.text.slice(span.start, span.end).trim();
      if (name) headings.push({ depth, name });
    }
    if (span.kind !== "table") tableHeader = "";
    if (span.kind === "table" && span.tableHeader) {
      tableHeader = source.text.slice(span.start, span.end).trim();
      continue;
    }
    if (span.kind === "prose") {
      if (group) group.end = span.end;
      else group = { start: span.start, end: span.end };
    } else if (span.kind !== "heading") {
      const chunks = emit(span, span.kind === "table" ? tableHeader : "");
      if (config.mergeShortChunks) raw.push(...chunks);
      else yield* chunks;
    }
  }
  if (group) {
    const chunks = emit(group);
    if (config.mergeShortChunks) raw.push(...chunks);
    else yield* chunks;
  }
  if (!emitted) {
    for (const part of semanticChunks(title, source.text, {
      ...config,
      chunkStrategy: "paragraph",
    }))
      yield { ...part, heading: [] };
    return;
  }

  if (!config.mergeShortChunks) return;

  const merged: typeof raw = [];
  for (const chunk of raw) {
    const previous = merged.at(-1);
    if (previous) {
      const previousLength = textCharacters(previous.body).length;
      const nextLength = textCharacters(chunk.body).length;
      const gap = source.text.slice(previous.end, chunk.start);
      const limit = budget - textCharacters(previous.contextPrefix).length;
      if (
        previous.contextPrefix === chunk.contextPrefix &&
        JSON.stringify(previous.heading) === JSON.stringify(chunk.heading) &&
        previousLength < minimumCharacters &&
        nextLength < minimumCharacters &&
        previousLength + nextLength + (gap.trim() ? 1 : 0) <= Math.floor(limit * 0.5)
      ) {
        previous.end = chunk.end;
        previous.body = source.text.slice(previous.start, previous.end).trimEnd();
        previous.text = prefix + previous.contextPrefix + previous.body;
        continue;
      }
    }
    merged.push({ ...chunk });
  }
  for (const chunk of merged) yield chunk;
}

export function wikiLinkTextForUser(database: SqliteDatabase, userId: string): WikiLinkText {
  const lookup = database.query<{ title: string }, [string, string]>(
    "SELECT title FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
  );
  const cache = new Map<string, string | null>();
  return (link) => {
    if (link.alias) return link.alias;
    const target = normalizeNoteId(link.target);
    let title = cache.get(target);
    if (!cache.has(target)) {
      title = lookup.get(target, userId)?.title.trim() || null;
      cache.set(target, title);
    }
    return title || link.label || " ";
  };
}
