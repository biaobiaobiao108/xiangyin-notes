export const GRAPH_NODE_LIMIT = 500;
export const GRAPH_EDGE_LIMIT = 2000;

export type GraphNode = { id: string; title: string; notebookName: string };
export type GraphEdge = { source: string; target: string; count: number };
export type GraphPage = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  nextOffset: number | null;
  truncated: boolean;
};
export type GraphReference = {
  count: number;
  source: string;
  target: string;
  snippet: string;
  sourceTitle: string;
  targetTitle: string;
};
