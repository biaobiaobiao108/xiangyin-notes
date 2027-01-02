import type { TextSerializer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { changedDocumentRange } from "./editor/changed-range";
import { countEditorText, type EditorStats } from "./editor-metrics";

export type EditorTextStatsSnapshot = {
  doc: ProseMirrorNode;
  stats: EditorStats;
};

export type EditorTextBlockStatsCache = WeakMap<ProseMirrorNode, EditorStats>;

function getEditorTextBlockContent(node: ProseMirrorNode): string {
  let text = "";
  const range = { from: 0, to: node.content.size };
  node.descendants((child, pos, parent, index) => {
    const serializer = child.type.spec.toText as TextSerializer | undefined;
    if (serializer) {
      if (parent) text += serializer({ node: child, pos, parent, index, range });
      return false;
    }
    if (child.isText) text += child.text ?? "";
  });
  return text;
}

function getEditorTextBlockStats(node: ProseMirrorNode, cache: EditorTextBlockStatsCache) {
  let stats = cache.get(node);
  if (!stats) {
    stats = countEditorText(getEditorTextBlockContent(node));
    cache.set(node, stats);
  }
  return stats;
}

export function countEditorDocumentText(
  doc: ProseMirrorNode,
  cache: EditorTextBlockStatsCache,
): EditorStats {
  let wordCount = 0;
  let characterCount = 0;
  doc.descendants((node) => {
    if (!node.isTextblock) return;
    const stats = getEditorTextBlockStats(node, cache);
    wordCount += stats.wordCount;
    characterCount += stats.characterCount;
  });
  return { wordCount, characterCount };
}

export function updateEditorDocumentText(
  transaction: Transaction,
  previous: EditorTextStatsSnapshot | null,
  cache: EditorTextBlockStatsCache,
): EditorTextStatsSnapshot {
  if (!transaction.docChanged) {
    if (previous?.doc === transaction.doc) return previous;
    return { doc: transaction.doc, stats: countEditorDocumentText(transaction.doc, cache) };
  }
  if (!previous || previous.doc !== transaction.before) {
    return { doc: transaction.doc, stats: countEditorDocumentText(transaction.doc, cache) };
  }

  const changedRange = changedDocumentRange(transaction);
  if (!changedRange)
    return { doc: transaction.doc, stats: countEditorDocumentText(transaction.doc, cache) };

  const { from, to } = changedRange;
  let { wordCount, characterCount } = previous.stats;
  // A collapsed range inside a paragraph still visits it. At a block boundary
  // neither neighbour changed. Count positions, since nodes may be shared.
  function applyRange(doc: ProseMirrorNode, start: number, end: number, sign: number) {
    doc.nodesBetween(start, end, (node) => {
      if (!node.isTextblock) return;
      const stats = getEditorTextBlockStats(node, cache);
      wordCount += sign * stats.wordCount;
      characterCount += sign * stats.characterCount;
      return false;
    });
  }
  const inverse = transaction.mapping.invert();
  applyRange(transaction.before, inverse.map(from, -1), inverse.map(to, 1), -1);
  applyRange(transaction.doc, from, to, 1);
  return { doc: transaction.doc, stats: { wordCount, characterCount } };
}

export function getEditorDocumentTextSnapshot(
  doc: ProseMirrorNode,
  previous: EditorTextStatsSnapshot | null,
  cache: EditorTextBlockStatsCache,
) {
  return previous?.doc === doc ? previous : { doc, stats: countEditorDocumentText(doc, cache) };
}
