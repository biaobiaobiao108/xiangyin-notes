import {
  GRAPH_NODE_LIMIT,
  GRAPH_EDGE_LIMIT,
  type GraphPage,
  type GraphNode,
  type GraphEdge,
} from "../../shared/note-graph";

export type GraphData = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  offsets: Map<string, number | null>;
  limited: boolean;
};
export function mergeGraph(previous: GraphData | null, page: GraphPage): GraphData {
  const nodes = new Map(previous?.nodes.map((n) => [n.id, n]));
  const [center] = page.nodes;
  const offsets = new Map(previous?.offsets);
  offsets.set(center.id, page.nextOffset);
  for (const n of page.nodes)
    if (nodes.has(n.id) || nodes.size < GRAPH_NODE_LIMIT) nodes.set(n.id, n);
  const edges = new Map<string, GraphEdge>();
  // 超过边数上限时，优先保留每个节点到展开中心的第一条连线。
  const connected = new Set<string>();
  const all = [...(previous?.edges ?? []), ...page.edges];
  for (const edge of all) {
    if (!nodes.has(edge.source) || !nodes.has(edge.target)) continue;
    if (!connected.has(edge.source) || !connected.has(edge.target)) {
      edges.set(edge.source + ":" + edge.target, edge);
      connected.add(edge.source);
      connected.add(edge.target);
    }
  }
  for (const edge of all) {
    if (nodes.has(edge.source) && nodes.has(edge.target))
      edges.set(edge.source + ":" + edge.target, edge);
  }
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()].slice(0, GRAPH_EDGE_LIMIT),
    offsets,
    limited: page.truncated || nodes.size >= GRAPH_NODE_LIMIT || edges.size >= GRAPH_EDGE_LIMIT,
  };
}

export type Point = { x: number; y: number };
export type LayoutInput =
  | { type: "layout"; ids: string[]; edges: [number, number][]; anchor: number; reduced: boolean }
  | { type: "drag"; index: number; point: Point | null };
export type LayoutFrame = { positions: Float32Array; done: boolean };
