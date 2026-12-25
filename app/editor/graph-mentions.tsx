import { Link2, Loader2 } from "lucide-react";
import { api } from "../api";
import { cleanSnippetForDisplay, cleanDisplayTitle } from "./backlink-display";
import {
  graphSnapshot,
  mergeMentions,
  mergeOutgoingMentions,
  type GraphData,
  type MentionPoint,
} from "./graph-model";

export function GraphMention({
  match,
  title,
  disabled,
  busy,
  onLink,
}: {
  match: MentionPoint;
  title?: string;
  disabled: boolean;
  busy: boolean;
  onLink: () => void;
}) {
  const { snippet, snippetOffset, matchText } = match;
  return (
    <article>
      <div className="graph-mention-head">
        <strong>提及 · {cleanDisplayTitle(title)}</strong>
        <button
          className="graph-icon-button graph-mention-link-button"
          type="button"
          aria-label="添加链接"
          disabled={disabled}
          aria-busy={busy}
          onClick={onLink}
        >
          {busy ? (
            <Loader2 size={14} strokeWidth={1.8} className="spin-icon" />
          ) : (
            <Link2 size={14} strokeWidth={1.8} />
          )}
        </button>
      </div>
      <p>
        {cleanSnippetForDisplay(snippet.slice(0, snippetOffset))}
        <mark className="backlink-snippet-mark">{matchText}</mark>
        {cleanSnippetForDisplay(snippet.slice(snippetOffset + matchText.length))}
      </p>
    </article>
  );
}

// 补链会改变来源笔记的版本、后续字符偏移及候选排序。按原分页深度重新读取受影响的提及。
export async function refreshGraphAfterLink(graph: GraphData, signal: AbortSignal) {
  const center = graph.nodes[0].id;
  const offset = graph.loadedOffset ?? 0;
  const page = await api.getGraph(center, offset, signal);
  let result: GraphData = graphSnapshot(page, offset, null);
  let cursor: string | undefined;
  const depth = graph.mentionPages.get(center) ?? 1;
  for (let i = 0; i < depth && !result.nodesFull; i++) {
    const refreshed = await api.getGraphMentions(center, signal, cursor);
    result = mergeMentions(result, center, refreshed);
    if (refreshed.outgoingMentions?.length)
      result = mergeOutgoingMentions(result, center, refreshed.outgoingMentions);
    cursor = refreshed.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return result;
}
