import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";

export const MAX_SEARCH_HIGHLIGHTS = 500;

export type TextSearchMatch = {
  start: number;
  end: number;
};

export type EditorSearchMatch = {
  from: number;
  to: number;
};

export type SearchMatchSummary<TMatch> = {
  matches: TMatch[];
  totalMatchCount: number;
};

const HAN_RE = /\p{Script=Han}/u;

type CaseExpansion = {
  normalizedStart: number;
  normalizedEnd: number;
  sourceStart: number;
  sourceEnd: number;
  deltaBefore: number;
};

function createSourceOffsetMapper(source: string, normalized: string) {
  if (source.length === normalized.length) return null;

  const expansions: CaseExpansion[] = [];
  let sourceOffset = 0;
  let normalizedOffset = 0;
  for (const character of source) {
    const lowered = character.toLocaleLowerCase("zh-CN");
    if (lowered.length !== character.length) {
      expansions.push({
        normalizedStart: normalizedOffset,
        normalizedEnd: normalizedOffset + lowered.length,
        sourceStart: sourceOffset,
        sourceEnd: sourceOffset + character.length,
        deltaBefore: normalizedOffset - sourceOffset,
      });
    }
    sourceOffset += character.length;
    normalizedOffset += lowered.length;
  }

  // Lower-casing can expand a character (for example, U+0130). If offsets drift,
  // fall back to the original one-to-one mapping.
  if (normalizedOffset !== normalized.length || expansions.length === 0) return null;

  const findExpansion = (offset: number) => {
    let low = 0;
    let high = expansions.length - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const expansion = expansions[middle];
      if (offset < expansion.normalizedStart) high = middle - 1;
      else if (offset > expansion.normalizedEnd) low = middle + 1;
      else return expansion;
    }
    return null;
  };

  const toSourceStart = (offset: number) => {
    const expansion = findExpansion(offset);
    if (expansion)
      return offset === expansion.normalizedEnd ? expansion.sourceEnd : expansion.sourceStart;
    return offset - findPreviousDelta(offset);
  };

  const findPreviousDelta = (offset: number) => {
    let low = 0;
    let high = expansions.length - 1;
    let previous: CaseExpansion | null = null;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const expansion = expansions[middle];
      if (expansion.normalizedEnd <= offset) {
        previous = expansion;
        low = middle + 1;
      } else high = middle - 1;
    }
    return previous
      ? previous.deltaBefore +
          (previous.normalizedEnd - previous.normalizedStart) -
          (previous.sourceEnd - previous.sourceStart)
      : 0;
  };

  const toSourceEnd = (offset: number) => {
    const expansion = findExpansion(offset);
    if (expansion)
      return offset === expansion.normalizedStart ? expansion.sourceStart : expansion.sourceEnd;
    return offset - findPreviousDelta(offset);
  };

  return { toSourceStart, toSourceEnd };
}

export function getSearchTerms(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const normalized = trimmed.toLocaleLowerCase("zh-CN");
  if (HAN_RE.test(trimmed)) return [normalized];

  return normalized
    .split(/\s+/u)
    .map((term) => term.replace(/[^\p{L}\p{N}_-]/gu, ""))
    .filter(Boolean);
}

function collectTextMatchSummary(
  text: string,
  terms: string[],
  maxMatches: number,
): SearchMatchSummary<TextSearchMatch> {
  if (!text || !terms.length) return { matches: [], totalMatchCount: 0 };

  const normalizedText = text.toLocaleLowerCase("zh-CN");
  const offsetMapper = createSourceOffsetMapper(text, normalizedText);
  const streams: Array<{ term: string; next: number }> = [];
  const streamComesFirst = (left: (typeof streams)[number], right: (typeof streams)[number]) => {
    if (left.next !== right.next) return left.next < right.next;
    return left.term.length > right.term.length;
  };
  const pushStream = (stream: (typeof streams)[number]) => {
    let index = streams.push(stream) - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (!streamComesFirst(streams[index], streams[parent])) break;
      [streams[index], streams[parent]] = [streams[parent], streams[index]];
      index = parent;
    }
  };
  const popStream = () => {
    const first = streams[0];
    const last = streams.pop();
    if (!last || streams.length === 0) return first;
    streams[0] = last;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let firstChild = index;
      if (left < streams.length && streamComesFirst(streams[left], streams[firstChild]))
        firstChild = left;
      if (right < streams.length && streamComesFirst(streams[right], streams[firstChild]))
        firstChild = right;
      if (firstChild === index) break;
      [streams[index], streams[firstChild]] = [streams[firstChild], streams[index]];
      index = firstChild;
    }
    return first;
  };
  for (const term of terms) {
    const stream = { term, next: normalizedText.indexOf(term) };
    if (stream.next >= 0) pushStream(stream);
  }
  const matches: TextSearchMatch[] = [];
  const limit = Number.isFinite(maxMatches)
    ? Math.max(0, Math.floor(maxMatches))
    : Number.POSITIVE_INFINITY;
  let totalMatchCount = 0;
  let pendingStart = -1;
  let pendingEnd = -1;

  const flushPending = () => {
    if (pendingStart < 0) return;
    totalMatchCount += 1;
    if (matches.length < limit) {
      matches.push({
        start: offsetMapper?.toSourceStart(pendingStart) ?? pendingStart,
        end: offsetMapper?.toSourceEnd(pendingEnd) ?? pendingEnd,
      });
    }
  };

  while (streams.length) {
    const stream = popStream()!;
    const start = stream.next;
    const end = start + stream.term.length;
    stream.next = normalizedText.indexOf(stream.term, start + Math.max(stream.term.length, 1));
    if (stream.next >= 0) pushStream(stream);

    if (pendingStart < 0) {
      pendingStart = start;
      pendingEnd = end;
    } else if (start <= pendingEnd) {
      pendingEnd = Math.max(pendingEnd, end);
    } else {
      flushPending();
      pendingStart = start;
      pendingEnd = end;
    }
  }
  flushPending();

  return { matches, totalMatchCount };
}

export function findTextMatchSummary(
  text: string,
  query: string,
  maxMatches = Number.POSITIVE_INFINITY,
): SearchMatchSummary<TextSearchMatch> {
  return collectTextMatchSummary(text, getSearchTerms(query), maxMatches);
}

export function findTextMatches(text: string, query: string): TextSearchMatch[] {
  return findTextMatchSummary(text, query).matches;
}

export function findEditorSearchMatchSummaryInRange(
  doc: ProseMirrorNode,
  terms: string[],
  from: number,
  to: number,
  maxMatches: number,
): SearchMatchSummary<EditorSearchMatch> {
  const matches: EditorSearchMatch[] = [];
  let totalMatchCount = 0;
  if (!terms.length || from > to) return { matches, totalMatchCount };

  doc.nodesBetween(from, to, (node, position) => {
    if (!node.isText || !node.text) return;
    const summary = collectTextMatchSummary(node.text, terms, maxMatches - matches.length);
    totalMatchCount += summary.totalMatchCount;
    for (const match of summary.matches) {
      const candidate = { from: position + match.start, to: position + match.end };
      if (candidate.to > from && candidate.from < to) matches.push(candidate);
    }
  });
  return { matches, totalMatchCount };
}

export function findEditorSearchMatchSummary(
  doc: ProseMirrorNode,
  query: string,
  maxMatches = MAX_SEARCH_HIGHLIGHTS,
): SearchMatchSummary<EditorSearchMatch> {
  const terms = getSearchTerms(query);
  return findEditorSearchMatchSummaryInRange(doc, terms, 0, doc.content.size, maxMatches);
}

export function findEditorSearchMatches(doc: ProseMirrorNode, query: string): EditorSearchMatch[] {
  return findEditorSearchMatchSummary(doc, query).matches;
}

/** Finds case-insensitive literal matches across adjacent inline text nodes, without crossing blocks or inline atoms. */
export function findEditorReplaceMatches(doc: ProseMirrorNode, query: string): EditorSearchMatch[] {
  const term = query.toLocaleLowerCase("zh-CN");
  if (!term) return [];
  const matches: EditorSearchMatch[] = [];
  doc.descendants((block, blockPosition) => {
    if (!block.isTextblock) return;
    let chunk = "";
    let chunkStart = -1;
    let previousEnd = -1;
    const flush = () => {
      if (!chunk) return;
      const normalized = chunk.toLocaleLowerCase("zh-CN");
      const mapper = createSourceOffsetMapper(chunk, normalized);
      let offset = 0;
      let previousMatchEnd = 0;
      while (offset < normalized.length) {
        const start = normalized.indexOf(term, offset);
        if (start < 0) break;
        const end = start + term.length;
        const sourceStart = mapper?.toSourceStart(start) ?? start;
        const sourceEnd = mapper?.toSourceEnd(end) ?? end;
        if (sourceStart >= previousMatchEnd) {
          matches.push({ from: chunkStart + sourceStart, to: chunkStart + sourceEnd });
          previousMatchEnd = sourceEnd;
        }
        offset = end;
      }
      chunk = "";
      chunkStart = -1;
      previousEnd = -1;
    };
    block.forEach((child, offset) => {
      const from = blockPosition + 1 + offset;
      if (!child.isText || !child.text) {
        flush();
        return;
      }
      if (previousEnd !== from) flush();
      if (!chunk) chunkStart = from;
      chunk += child.text;
      previousEnd = from + child.nodeSize;
    });
    flush();
  });
  return matches;
}

export function replaceEditorSearchMatch(
  transaction: Transaction,
  match: EditorSearchMatch,
  replacement: string,
): Transaction {
  return transaction.insertText(replacement, match.from, match.to);
}

export function replaceEditorSearchMatches(
  state: EditorState,
  query: string,
  replacement: string,
): { transaction: Transaction; count: number } {
  const matches = findEditorReplaceMatches(state.doc, query);
  let transaction = state.tr;
  for (let index = matches.length - 1; index >= 0; index -= 1)
    transaction = replaceEditorSearchMatch(transaction, matches[index], replacement);
  return { transaction, count: matches.length };
}

export function normalizeSearchMatchIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}

export function cycleSearchMatchIndex(
  currentIndex: number,
  count: number,
  direction: -1 | 1,
): number {
  return normalizeSearchMatchIndex(currentIndex + direction, count);
}
