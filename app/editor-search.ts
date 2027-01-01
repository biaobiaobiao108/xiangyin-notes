import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { changedDocumentRange, expandRangeToTextNodes } from "./editor/changed-range";
import {
  findEditorReplaceMatches,
  findEditorSearchMatchSummary,
  findEditorSearchMatchSummaryInRange,
  getSearchTerms,
  MAX_SEARCH_HIGHLIGHTS,
  normalizeSearchMatchIndex,
  type EditorSearchMatch,
  type SearchMatchSummary,
} from "./editor-search-matches";

export {
  cycleSearchMatchIndex,
  findEditorReplaceMatches,
  findEditorSearchMatchSummary,
  findEditorSearchMatches,
  findTextMatchSummary,
  findTextMatches,
  getSearchTerms,
  normalizeSearchMatchIndex,
  replaceEditorSearchMatch,
  replaceEditorSearchMatches,
  MAX_SEARCH_HIGHLIGHTS,
  type EditorSearchMatch,
  type SearchMatchSummary,
  type TextSearchMatch,
} from "./editor-search-matches";

export type SearchHighlightState = SearchMatchSummary<EditorSearchMatch> & {
  query: string;
  literal: boolean;
  activeIndex: number;
  decorations: DecorationSet;
};

export type SearchHighlightMeta =
  | { type: "query"; query: string; activeIndex?: number; literal?: boolean }
  | { type: "activeIndex"; index: number }
  | { type: "semanticRange"; match: EditorSearchMatch };

export const searchHighlightPluginKey = new PluginKey<SearchHighlightState>(
  "editorSearchHighlight",
);

function createSearchHighlightState(
  doc: ProseMirrorNode,
  query: string,
  requestedIndex = 0,
  literal = false,
): SearchHighlightState {
  const literalMatches = literal ? findEditorReplaceMatches(doc, query) : null;
  const summary = literal
    ? {
        matches: literalMatches!.slice(0, MAX_SEARCH_HIGHLIGHTS),
        totalMatchCount: literalMatches!.length,
      }
    : findEditorSearchMatchSummary(doc, query);
  return createSearchHighlightStateFromMatches(
    doc,
    query,
    summary.matches,
    summary.totalMatchCount,
    requestedIndex,
    literal,
  );
}

function createSearchHighlightStateFromMatches(
  doc: ProseMirrorNode,
  query: string,
  matches: EditorSearchMatch[],
  totalMatchCount: number,
  requestedIndex = 0,
  literal = false,
): SearchHighlightState {
  const activeIndex = normalizeSearchMatchIndex(requestedIndex, matches.length);
  const decorations = DecorationSet.create(
    doc,
    matches.map((match, index) => createSearchMatchDecoration(match, index === activeIndex)),
  );
  return { query, literal, matches, totalMatchCount, activeIndex, decorations };
}

function createSearchMatchDecoration(match: EditorSearchMatch, active: boolean) {
  return Decoration.inline(match.from, match.to, {
    class: active ? "editor-search-match editor-search-match--active" : "editor-search-match",
  });
}

function updateActiveSearchMatch(
  doc: ProseMirrorNode,
  previous: SearchHighlightState,
  requestedIndex: number,
): SearchHighlightState {
  const activeIndex = normalizeSearchMatchIndex(requestedIndex, previous.matches.length);
  if (activeIndex === previous.activeIndex) return previous;

  const previousMatch = previous.matches[previous.activeIndex];
  const nextMatch = previous.matches[activeIndex];
  const remove: Decoration[] = [];
  const add: Decoration[] = [];
  if (previousMatch) {
    remove.push(createSearchMatchDecoration(previousMatch, true));
    add.push(createSearchMatchDecoration(previousMatch, false));
  }
  if (nextMatch) {
    remove.push(createSearchMatchDecoration(nextMatch, false));
    add.push(createSearchMatchDecoration(nextMatch, true));
  }

  return {
    query: previous.query,
    literal: previous.literal,
    matches: previous.matches,
    totalMatchCount: previous.totalMatchCount,
    activeIndex,
    decorations: previous.decorations.remove(remove).add(doc, add),
  };
}

function searchPadding(terms: string[]) {
  return Math.max(2, ...terms.map((term) => term.length + 2));
}

function mapSearchMatch(transaction: Transaction, match: EditorSearchMatch) {
  const from = transaction.mapping.map(match.from, 1);
  const to = transaction.mapping.map(match.to, -1);
  return from < to ? { from, to } : null;
}

function mergeSearchMatches(matches: EditorSearchMatch[]) {
  matches.sort((left, right) => left.from - right.from || left.to - right.to);
  const merged: EditorSearchMatch[] = [];
  for (const match of matches) {
    const previous = merged[merged.length - 1];
    if (!previous || match.from > previous.to) merged.push(match);
    else if (match.to > previous.to) previous.to = match.to;
  }
  return merged.length > MAX_SEARCH_HIGHLIGHTS ? merged.slice(0, MAX_SEARCH_HIGHLIGHTS) : merged;
}

function findEditorSearchMatchesInRange(
  doc: ProseMirrorNode,
  terms: string[],
  from: number,
  to: number,
  maxMatches = MAX_SEARCH_HIGHLIGHTS,
) {
  return findEditorSearchMatchSummaryInRange(doc, terms, from, to, maxMatches);
}

function updateSearchHighlightState(transaction: Transaction, previous: SearchHighlightState) {
  if (previous.literal)
    return createSearchHighlightState(transaction.doc, previous.query, previous.activeIndex, true);
  const terms = getSearchTerms(previous.query);
  const rawRange = changedDocumentRange(transaction, searchPadding(terms));
  if (!rawRange)
    return createSearchHighlightState(transaction.doc, previous.query, previous.activeIndex);
  const range = expandRangeToTextNodes(transaction.doc, rawRange);
  const inverse = transaction.mapping.invert();
  const oldFrom = Math.max(
    0,
    Math.min(transaction.before.content.size, inverse.map(range.from, -1)),
  );
  const oldTo = Math.max(
    oldFrom,
    Math.min(transaction.before.content.size, inverse.map(range.to, 1)),
  );
  const oldRange = expandRangeToTextNodes(transaction.before, { from: oldFrom, to: oldTo });
  const oldSummary = findEditorSearchMatchesInRange(
    transaction.before,
    terms,
    oldRange.from,
    oldRange.to,
    0,
  );
  const addedSummary = findEditorSearchMatchesInRange(transaction.doc, terms, range.from, range.to);
  let totalMatchCount = Math.max(
    0,
    previous.totalMatchCount - oldSummary.totalMatchCount + addedSummary.totalMatchCount,
  );

  const mappedMatches = previous.matches
    .map((match) => mapSearchMatch(transaction, match))
    .filter((match): match is EditorSearchMatch => Boolean(match));
  const keptMatches = mappedMatches.filter(
    (match) => match.to <= range.from || match.from >= range.to,
  );
  const matches = mergeSearchMatches([...keptMatches, ...addedSummary.matches]);
  const expectedVisibleCount = Math.min(totalMatchCount, MAX_SEARCH_HIGHLIGHTS);
  const previousWindowEnd = previous.matches[previous.matches.length - 1]?.to ?? -1;
  const changedInsideVisibleWindow =
    previous.matches.length === MAX_SEARCH_HIGHLIGHTS &&
    totalMatchCount > MAX_SEARCH_HIGHLIGHTS &&
    range.from < previousWindowEnd;
  let visibleMatches = matches;
  if (matches.length < expectedVisibleCount || changedInsideVisibleWindow) {
    const summary = findEditorSearchMatchSummary(
      transaction.doc,
      previous.query,
      MAX_SEARCH_HIGHLIGHTS,
    );
    visibleMatches = summary.matches;
    totalMatchCount = summary.totalMatchCount;
  }
  const previousActive = previous.matches[previous.activeIndex];
  const mappedActive = previousActive ? mapSearchMatch(transaction, previousActive) : null;
  const activeIndex = mappedActive
    ? Math.max(
        0,
        visibleMatches.findIndex(
          (match) => match.from === mappedActive.from && match.to === mappedActive.to,
        ),
      )
    : normalizeSearchMatchIndex(previous.activeIndex, visibleMatches.length);
  return createSearchHighlightStateFromMatches(
    transaction.doc,
    previous.query,
    visibleMatches,
    totalMatchCount,
    activeIndex,
  );
}

export function createSearchHighlightPlugin() {
  return new Plugin<SearchHighlightState>({
    key: searchHighlightPluginKey,
    state: {
      init: () => ({
        query: "",
        literal: false,
        matches: [],
        totalMatchCount: 0,
        activeIndex: 0,
        decorations: DecorationSet.empty,
      }),
      apply: (transaction, previous) => {
        const meta = transaction.getMeta(searchHighlightPluginKey) as
          SearchHighlightMeta | undefined;
        if (meta?.type === "query")
          return createSearchHighlightState(
            transaction.doc,
            meta.query,
            meta.activeIndex,
            meta.literal,
          );
        if (meta?.type === "semanticRange")
          return createSearchHighlightStateFromMatches(transaction.doc, "", [meta.match], 1);
        if (transaction.docChanged && !previous.query && previous.matches.length)
          return createSearchHighlightState(transaction.doc, "");
        if (meta?.type === "activeIndex")
          return updateActiveSearchMatch(transaction.doc, previous, meta.index);
        if (transaction.docChanged && previous.query)
          return updateSearchHighlightState(transaction, previous);
        return previous;
      },
    },
    props: {
      decorations: (state) =>
        searchHighlightPluginKey.getState(state)?.decorations ?? DecorationSet.empty,
    },
  });
}

export const SearchHighlightExtension = Extension.create({
  name: "editorSearchHighlight",

  addProseMirrorPlugins() {
    return [createSearchHighlightPlugin()];
  },
});
