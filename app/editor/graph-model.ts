import {
  GRAPH_NODE_LIMIT,
  GRAPH_EDGE_LIMIT,
  type GraphPage,
  type GraphNode,
  type GraphEdge,
} from "../../shared/note-graph";
import type {
  NoteBacklinksResponse,
  OutgoingUnlinkedMention,
  UnlinkedMention,
} from "../../shared/types";

export type MentionPoint = UnlinkedMention & {
  target: string;
  ordinal: number;
  targetTitle?: string;
};
export type DisplayNode = GraphNode & { mention?: MentionPoint };
const edgeKey = (edge: GraphEdge) => edge.source + ":" + edge.target;
export const noteIds = (graph: GraphData) =>
  graph.nodes.filter((n) => !n.mention && !n.tagKey).map((n) => n.id);
export const sourceId = (node: DisplayNode) => node.mention?.sourceNoteId ?? node.id;
export type GraphData = {
  nodes: DisplayNode[];
  edges: GraphEdge[];
  offsets: Map<string, number | null>;
  mentions: Map<string, string>;
  mentionPages: Map<string, number>;
  nodesFull: boolean;
  edgesTruncated: boolean;
};
function boundEdges(nodes: Map<string, DisplayNode>, all: GraphEdge[]) {
  const edges = new Map<string, GraphEdge>();
  // 超过边数上限时，优先保留每个节点到展开中心的第一条连线。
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
  const bounded = boundEdges(nodes, [...(previous?.edges ?? []), ...page.edges]);
  return {
    nodes: [...nodes.values()],
    edges: bounded.edges,
    offsets,
    mentionPages: previous?.mentionPages ?? new Map(),
    mentions: previous?.mentions ?? new Map(),
    nodesFull: nodes.size >= GRAPH_NODE_LIMIT,
    edgesTruncated: page.truncated || bounded.truncated || !!previous?.edgesTruncated,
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
  const edges = [...graph.edges];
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
    edges.push({ source: id, target, count: 1 });
  }
  const bounded = boundEdges(nodes, edges);
  return {
    ...graph,
    nodes: [...nodes.values()],
    edges: bounded.edges,
    mentions,
    mentionPages,
    nodesFull: nodes.size >= GRAPH_NODE_LIMIT,
    edgesTruncated: graph.edgesTruncated || bounded.truncated,
  };
}

export function mergeOutgoingMentions(
  graph: GraphData,
  centerId: string,
  items: readonly OutgoingUnlinkedMention[],
): GraphData {
  if (!items.length) return graph;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const edges = [...graph.edges];
  // ordinal 按目标分别编号，种子取已有的同目标出链提及序号，接续时不跳号。
  const seed = new Map<string, number>();
  for (const { mention } of graph.nodes) {
    if (mention?.sourceNoteId === centerId)
      seed.set(mention.target, Math.max(seed.get(mention.target) ?? 0, mention.ordinal));
  }
  const counts = new Map(seed);
  for (const item of items) {
    if (nodes.size >= GRAPH_NODE_LIMIT) break;
    const id = ["mention", item.targetNoteId, centerId, item.sourceVersion, item.matchIndex].join(
      ":",
    );
    if (nodes.has(id)) continue;
    const ordinal = (counts.get(item.targetNoteId) ?? 0) + 1;
    counts.set(item.targetNoteId, ordinal);
    nodes.set(id, {
      id,
      title: item.targetNoteTitle,
      notebookName: item.targetNotebookName,
      mention: { ...item, target: item.targetNoteId, targetTitle: item.targetNoteTitle, ordinal },
    });
    edges.push({ source: centerId, target: id, count: 1 });
  }
  const bounded = boundEdges(nodes, edges);
  return {
    ...graph,
    nodes: [...nodes.values()],
    edges: bounded.edges,
    nodesFull: nodes.size >= GRAPH_NODE_LIMIT,
    edgesTruncated: graph.edgesTruncated || bounded.truncated,
  };
}

export type Point = { x: number; y: number };
export type LayoutInput =
  | { type: "visibility"; hidden: boolean }
  | { type: "layout"; ids: string[]; edges: [number, number][]; anchor: number; reduced: boolean }
  | { type: "drag"; index: number; point: Point | null };
export type LayoutFrame = { positions: Float32Array; done: boolean };

export function withoutTags(graph: GraphData): GraphData {
  const neighbors = new Map<string, string[]>();
  for (const n of graph.nodes) if (!n.tagKey) neighbors.set(n.id, []);
  for (const { source, target } of graph.edges) {
    if (!neighbors.has(source) || !neighbors.has(target)) continue;
    neighbors.get(source)!.push(target);
    neighbors.get(target)!.push(source);
  }
  const ids = new Set([graph.nodes[0].id]);
  for (const id of ids) for (const other of neighbors.get(id) ?? []) ids.add(other);
  const nodes = graph.nodes.filter((n) => ids.has(n.id));
  return {
    ...graph,
    nodes,
    edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    offsets: new Map([...graph.offsets].filter(([id]) => ids.has(id))),
    mentions: new Map([...graph.mentions].filter(([id]) => ids.has(id))),
    mentionPages: new Map([...graph.mentionPages].filter(([id]) => ids.has(id))),
    nodesFull: nodes.length >= GRAPH_NODE_LIMIT,
  };
}
