import { Link2, Loader2 } from "lucide-react";
import { api } from "../api";
import { cleanSnippetForDisplay, cleanDisplayTitle } from "./backlink-display";
import {
  mergeGraph,
  mergeMentions,
  mergeOutgoingMentions,
  noteIds,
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
export async function refreshGraphAfterLink(
  graph: GraphData,
  match: MentionPoint,
  signal: AbortSignal,
) {
  const { target, sourceNoteId: source } = match;
  const targets = new Set([target]);
  for (const { mention } of graph.nodes)
    if (mention?.sourceNoteId === source) targets.add(mention.target);
  const visible = [...new Set([...noteIds(graph), source])];
  const page = await api.getGraph(target, 0, visible, signal);
  const nodes = graph.nodes.filter((n) => !n.mention || !targets.has(n.mention.target));
  const sourceNode = page.nodes.find((n) => n.id === source) ?? {
    id: source,
    title: match.sourceNoteTitle,
    notebookName: match.sourceNotebookName,
  };
  const mentionPages = new Map(graph.mentionPages);
  for (const id of targets) mentionPages.delete(id);
  let result = mergeGraph(
    { ...graph, nodes, mentionPages },
    { ...page, nodes: [page.nodes[0], sourceNode] },
  );
  // 刷新可见节点间的边不应把已经翻过的链接页回退到第一页。
  result.offsets = graph.offsets;
  for (const id of targets) {
    let cursor: string | undefined;
    const depth = graph.mentionPages.get(id) ?? 1;
    for (let i = 0; i < depth; i++) {
      const refreshed = await api.getGraphMentions(id, signal, cursor);
      result = mergeMentions(result, id, refreshed);
      cursor = refreshed.nextCursor ?? undefined;
      if (!cursor || result.nodesFull) break;
    }
  }
  if (!result.nodesFull) {
    const outgoing = await api.getGraphMentions(source, signal);
    if (outgoing.outgoingMentions?.length)
      result = mergeOutgoingMentions(result, source, outgoing.outgoingMentions);
  }
  return result;
}
