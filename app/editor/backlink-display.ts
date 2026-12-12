import {
  decodeWikiLinkComponent,
  WIKI_LINK_PATTERN,
  wikiLinkDisplayText,
} from "../../shared/wiki-links";

export function cleanDisplayTitle(title: string | null | undefined): string {
  return title?.trim() || "未命名笔记";
}

export function cleanSnippetForDisplay(
  snippet: string,
  targetId?: string,
  targetTitle?: string,
): string {
  return snippet
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(WIKI_LINK_PATTERN, (_match, id: string, label?: string, alias?: string) =>
      wikiLinkDisplayText(
        id === targetId ? targetTitle : label && decodeWikiLinkComponent(label),
        alias && decodeWikiLinkComponent(alias),
      ),
    )
    .replace(/^#{1,6}\s+/, "");
}

export type SnippetHighlightPart = { text: string; highlighted: boolean };

export function highlightSnippetParts(
  snippet: string,
  highlight: string,
  targetId?: string,
): SnippetHighlightPart[] {
  const cleanHighlight = highlight.trim();
  const candidates = new Set<string>([cleanHighlight]);

  if (targetId) {
    for (const match of snippet.matchAll(WIKI_LINK_PATTERN)) {
      if (match[1] === targetId && match[3]) candidates.add(decodeWikiLinkComponent(match[3]));
    }
  }

  const cleaned = cleanSnippetForDisplay(snippet, targetId, cleanHighlight);
  const sortedCandidates = Array.from(candidates)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  if (!sortedCandidates.length) return [{ text: cleaned, highlighted: false }];

  const pattern = sortedCandidates.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const regex = new RegExp(`(${pattern})`, "i");
  const parts = cleaned.split(regex);
  return parts.map((text, index) => ({ text, highlighted: index % 2 === 1 }));
}
