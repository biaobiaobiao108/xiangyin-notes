import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { normalizeNoteId } from "../../shared/note-id";
import { normalizeSemanticText, semanticDiagramFingerprint } from "../../shared/semantic-text";
import type { SemanticEvidence } from "../../shared/types";
import { wikiLinkDisplayText } from "../../shared/wiki-links";
import { isMermaidLanguage } from "../mermaid/protocol";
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

type EditorSpan = { from: number; to: number; text: string; atom?: boolean };
type EditorPassage = {
  position: number;
  heading: string[];
  text: string;
  spans: EditorSpan[];
  diagram: boolean;
};
type EvidenceTarget = { kind: "text"; from: number; to: number } | { kind: "block"; from: number };

function editorPassage(
  node: ProseMirrorNode,
  position: number,
  titles: ReadonlyMap<string, string>,
) {
  const spans: EditorSpan[] = [];
  node.descendants((child, offset) => {
    const from = position + 1 + offset;
    const to = from + child.nodeSize;
    if (child.isTextblock && spans.length) spans.push({ from, to: from, text: " " });
    if (child.isText && child.text) spans.push({ from, to, text: child.text });
    else if (child.type.name === "hardBreak") spans.push({ from, to, text: " ", atom: true });
    else if (child.type.name === "wikiLink") {
      const { target, label, alias } = child.attrs;
      const title = typeof target === "string" ? titles.get(normalizeNoteId(target)) : undefined;
      const text = wikiLinkDisplayText(title ?? label, alias);
      if (text) spans.push({ from, to, text, atom: true });
    } else if (typeof child.attrs.alt === "string" && child.attrs.alt) {
      spans.push({ from, to, text: child.attrs.alt, atom: true });
    }
  });
  return { spans, text: normalizeSemanticText(spans.map((span) => span.text).join("")) };
}

function passagePosition(spans: EditorSpan[], offset: number, end: boolean) {
  const raw = spans.map((span) => span.text).join("");
  let removed = 0;
  for (const match of raw.matchAll(/\s+/gu)) {
    const start = match.index;
    const boundary = start + match[0].length;
    if (offset < start - removed) break;
    if (boundary === raw.length && start > 0) break;
    if (start === 0) removed += match[0].length;
    else {
      if (offset === start - removed && end) break;
      removed += match[0].length - 1;
    }
  }
  let remaining = offset + removed;
  for (const span of spans) {
    if (remaining < span.text.length || (end && remaining === span.text.length)) {
      return span.atom ? (end ? span.to : span.from) : span.from + remaining;
    }
    remaining -= span.text.length;
  }
  return spans.at(-1)?.to;
}

function sameHeading(left: string[], right: string[]) {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

export function findSemanticEvidenceTarget(
  doc: ProseMirrorNode,
  evidence: SemanticEvidence,
  titles: ReadonlyMap<string, string>,
): EvidenceTarget | null {
  if (evidence.version !== 1) return null;
  const headingPath: { depth: number; text: string }[] = [];
  const sections: number[] = [];
  const passages: EditorPassage[] = [];
  doc.descendants((node, position) => {
    if (!node.isTextblock && node.type.name !== "tableRow") return;
    const { text, spans } = editorPassage(node, position, titles);
    if (node.type.name === "heading") {
      const depth = Number(node.attrs.level) || 1;
      while (headingPath.length && headingPath.at(-1)!.depth >= depth) headingPath.pop();
      headingPath.push({ depth, text });
    }
    const heading = headingPath.map((part) => part.text);
    if (node.type.name === "heading" && evidence.heading && sameHeading(heading, evidence.heading))
      sections.push(position);
    if (text)
      passages.push({
        text,
        spans,
        heading,
        position,
        diagram: node.type.name === "codeBlock" && isMermaidLanguage(node.attrs.language),
      });
    return false;
  });

  const anchor = evidence.anchor;
  const targets: EvidenceTarget[] = [];
  for (const [index, passage] of passages.entries()) {
    if (!anchor || (evidence.heading && !sameHeading(passage.heading, evidence.heading))) continue;
    if (anchor.kind === "diagram") {
      if (passage.diagram && semanticDiagramFingerprint(passage.text) === anchor.fingerprint)
        targets.push({ kind: "block", from: passage.position });
    } else if (!passage.diagram && anchor.quote) {
      for (
        let start = passage.text.indexOf(anchor.quote);
        start !== -1;
        start = passage.text.indexOf(anchor.quote, start + 1)
      ) {
        const end = start + anchor.quote.length;
        const previous = passages[index - 1];
        const next = passages[index + 1];
        const before =
          passage.text.slice(0, start).trimEnd() ||
          (previous && !previous.diagram ? previous.text : "");
        const after =
          passage.text.slice(end).trimStart() || (next && !next.diagram ? next.text : "");
        if (anchor.before && !before.endsWith(anchor.before)) continue;
        if (anchor.after && !after.startsWith(anchor.after)) continue;
        const from = passagePosition(passage.spans, start, false);
        const to = passagePosition(passage.spans, end, true);
        if (from !== undefined && to !== undefined && from < to)
          targets.push({ kind: "text", from, to });
      }
    }
    if (targets.length > 1) break;
  }
  if (targets.length === 1) return targets[0];
  if (!anchor && sections.length === 1) {
    const node = doc.nodeAt(sections[0]);
    if (node) return { kind: "text", from: sections[0] + 1, to: sections[0] + node.nodeSize - 1 };
  }
  return sections.length === 1 ? { kind: "block", from: sections[0] } : null;
}
