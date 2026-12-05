import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { findEditorReplaceMatches } from "../editor-search";

export function findSemanticNavigationMatch(doc: ProseMirrorNode, snippet: string, position = 0) {
  const text = snippet.trim();
  if (!text) return null;
  const minimum = Math.min(8, text.length);
  const expected = Math.max(0, Math.min(1, position)) * doc.content.size;
  let best: { from: number; to: number; query: string; count: number } | null = null;
  for (const size of new Set([Math.min(32, text.length), Math.min(16, text.length), minimum])) {
    const starts = new Set<number>([text.length - size]);
    for (let start = 0; start + size <= text.length; start += Math.max(1, Math.floor(size / 2)))
      starts.add(start);
    for (const start of starts) {
      const query = text.slice(start, start + size).trim();
      if (query.length < minimum) continue;
      const matches = findEditorReplaceMatches(doc, query);
      const match = matches.reduce<(typeof matches)[number] | undefined>(
        (current, candidate) =>
          !current || Math.abs(candidate.from - expected) < Math.abs(current.from - expected)
            ? candidate
            : current,
        undefined,
      );
      if (!match) continue;
      if (
        !best ||
        matches.length < best.count ||
        (matches.length === best.count && query.length > best.query.length)
      )
        best = { ...match, query, count: matches.length };
      if (best.count === 1 && best.query.length === Math.min(32, text.length)) return best;
    }
  }
  return best;
}
