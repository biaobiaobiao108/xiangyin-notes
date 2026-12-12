import {
  GRAPH_NODE_LIMIT,
  GRAPH_EDGE_LIMIT,
  type GraphPage,
  type GraphNode,
  type GraphEdge,
} from "../../shared/note-graph";
import type { NoteBacklinksResponse } from "../../shared/types";

type DisplayEdge = GraphEdge & { mentionSnippet?: string };
const edgeKey = (edge: DisplayEdge) =>
  edge.source + ":" + edge.target + (edge.mentionSnippet !== undefined ? ":mention" : "");
export type GraphData = {
  nodes: GraphNode[];
  edges: DisplayEdge[];
  offsets: Map<string, number | null>;
  mentions: Map<string, string>;
  limited: boolean;
};
export function mergeGraph(previous: GraphData | null, page: GraphPage): GraphData {
  const nodes = new Map(previous?.nodes.map((n) => [n.id, n]));
  const [center] = page.nodes;
  const offsets = new Map(previous?.offsets);
  offsets.set(center.id, page.nextOffset);
  for (const n of page.nodes)
    if (nodes.has(n.id) || nodes.size < GRAPH_NODE_LIMIT) nodes.set(n.id, n);
  const edges = new Map<string, DisplayEdge>();
  // 超过边数上限时，优先保留每个节点到展开中心的第一条连线。
  const connected = new Set<string>();
  const all = [...(previous?.edges ?? []), ...page.edges];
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
    nodes: [...nodes.values()],
    edges: [...edges.values()].slice(0, GRAPH_EDGE_LIMIT),
    offsets,
    mentions: previous?.mentions ?? new Map(),
    limited: page.truncated || nodes.size >= GRAPH_NODE_LIMIT || edges.size >= GRAPH_EDGE_LIMIT,
  };
}

export function mergeMentions(
  graph: GraphData,
  target: string,
  page: Pick<NoteBacklinksResponse, "unlinkedMentions" | "nextCursor">,
): GraphData {
  const mentions = new Map(graph.mentions);
  if (page.nextCursor) mentions.set(target, page.nextCursor);
  else mentions.delete(target);
  if (!page.unlinkedMentions.length) return { ...graph, mentions };
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const edges = new Map(graph.edges.map((edge) => [edgeKey(edge), edge]));
  for (const item of page.unlinkedMentions) {
    const source = item.sourceNoteId;
    if (!nodes.has(source) && nodes.size >= GRAPH_NODE_LIMIT) continue;
    const edge = { source, target, count: 1, mentionSnippet: item.snippet };
    const key = edgeKey(edge);
    const previous = edges.get(key);
    if (previous) edges.set(key, { ...previous, count: previous.count + 1 });
    else if (edges.size < GRAPH_EDGE_LIMIT) {
      edges.set(key, edge);
      if (!nodes.has(source))
        nodes.set(source, {
          id: source,
          title: item.sourceNoteTitle,
          notebookName: item.sourceNotebookName,
        });
    }
  }
  return {
    ...graph,
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    mentions,
    limited: graph.limited || nodes.size >= GRAPH_NODE_LIMIT || edges.size >= GRAPH_EDGE_LIMIT,
  };
}

export type Point = { x: number; y: number };
export type LayoutInput =
  | { type: "layout"; ids: string[]; edges: [number, number][]; anchor: number; reduced: boolean }
  | { type: "drag"; index: number; point: Point | null };
export type LayoutFrame = { positions: Float32Array; done: boolean };
