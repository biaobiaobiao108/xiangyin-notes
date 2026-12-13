import {
  GRAPH_NODE_LIMIT,
  GRAPH_EDGE_LIMIT,
  type GraphPage,
  type GraphNode,
  type GraphEdge,
} from "../../shared/note-graph";
import type { NoteBacklinksResponse, UnlinkedMention } from "../../shared/types";

export type MentionPoint = UnlinkedMention & { target: string; ordinal: number };
export type DisplayNode = GraphNode & { mention?: MentionPoint };
const edgeKey = (edge: GraphEdge) => edge.source + ":" + edge.target;
export const noteIds = (graph: GraphData) => graph.nodes.filter((n) => !n.mention).map((n) => n.id);
export const sourceId = (node: DisplayNode) => node.mention?.sourceNoteId ?? node.id;
export type GraphData = {
  nodes: DisplayNode[];
  edges: GraphEdge[];
  offsets: Map<string, number | null>;
  mentions: Map<string, string>;
  mentionPages: Map<string, number>;
  nodeLimitReached: boolean;
  edgesTruncated: boolean;
};
function mergeDisplayEdges(nodes: ReadonlyMap<string, DisplayNode>, all: GraphEdge[]) {
  const edges = new Map<string, GraphEdge>();
  // 先保留覆盖各节点的连线，再填充额外连线，避免分页加入的节点掉线。
  const connected = new Set<string>();
  for (const edge of all) {
    if (!nodes.has(edge.source) || !nodes.has(edge.target)) continue;
    if (!connected.has(edge.source) || !connected.has(edge.target)) {
      edges.set(edgeKey(edge), edge);
      connected.add(edge.source);
      connected.add(edge.target);
    }
  }
  for (const edge of all) {
    if (nodes.has(edge.source) && nodes.has(edge.target)) edges.set(edgeKey(edge), edge);
  }
  return {
    edges: [...edges.values()].slice(0, GRAPH_EDGE_LIMIT),
    truncated: edges.size > GRAPH_EDGE_LIMIT,
  };
}

export function mergeGraph(previous: GraphData | null, page: GraphPage): GraphData {
  const nodes = new Map(previous?.nodes.map((n) => [n.id, n]));
  const [center] = page.nodes;
  const offsets = new Map(previous?.offsets);
  offsets.set(center.id, page.nextOffset);
  for (const n of page.nodes)
    if (nodes.has(n.id) || nodes.size < GRAPH_NODE_LIMIT) nodes.set(n.id, n);
  const previousEdges = previous?.edges ?? [];
  const { edges, truncated } = mergeDisplayEdges(nodes, [...previousEdges, ...page.edges]);
  return {
    nodes: [...nodes.values()],
    edges,
    offsets,
    mentionPages: previous?.mentionPages ?? new Map(),
    mentions: previous?.mentions ?? new Map(),
    nodeLimitReached: nodes.size >= GRAPH_NODE_LIMIT,
    edgesTruncated: !!previous?.edgesTruncated || page.truncated || truncated,
  };
}

export function mergeMentions(
  graph: GraphData,
  target: string,
  page: Pick<NoteBacklinksResponse, "unlinkedMentions" | "nextCursor">,
): GraphData {
  const mentionPages = new Map(graph.mentionPages);
  mentionPages.set(target, (mentionPages.get(target) ?? 0) + 1);
  const mentions = new Map(graph.mentions);
  if (page.nextCursor) mentions.set(target, page.nextCursor);
  else mentions.delete(target);
  if (!page.unlinkedMentions.length) return { ...graph, mentions, mentionPages };
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const mentionEdges: GraphEdge[] = [];
  const ordinals = new Map<string, number>();
  for (const { mention } of graph.nodes) {
    if (mention?.target === target) ordinals.set(mention.sourceNoteId, mention.ordinal);
  }
  for (const item of page.unlinkedMentions) {
    if (nodes.size >= GRAPH_NODE_LIMIT) break;
    const id = ["mention", target, item.sourceNoteId, item.sourceVersion, item.matchIndex].join(
      ":",
    );
    if (nodes.has(id)) continue;
    const ordinal = (ordinals.get(item.sourceNoteId) ?? 0) + 1;
    ordinals.set(item.sourceNoteId, ordinal);
    nodes.set(id, {
      id,
      title: item.sourceNoteTitle,
      notebookName: item.sourceNotebookName,
      mention: { ...item, target, ordinal },
    });
    mentionEdges.push({ source: id, target, count: 1 });
  }
  const { edges, truncated } = mergeDisplayEdges(nodes, [...graph.edges, ...mentionEdges]);
  return {
    ...graph,
    nodes: [...nodes.values()],
    edges,
    mentions,
    mentionPages,
    nodeLimitReached: nodes.size >= GRAPH_NODE_LIMIT,
    edgesTruncated: graph.edgesTruncated || truncated,
  };
}

export type Point = { x: number; y: number };
export type LayoutInput =
  | { type: "layout"; ids: string[]; edges: [number, number][]; anchor: number; reduced: boolean }
  | { type: "drag"; index: number; point: Point | null };
export type LayoutFrame = { positions: Float32Array; done: boolean };
