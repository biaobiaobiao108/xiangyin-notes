export const GRAPH_NODE_LIMIT = 1000;
export const GRAPH_EDGE_LIMIT = 4000;

export type GraphNode = { id: string; title: string; notebookName: string; tagKey?: string };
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

export type GraphReferencesPage = {
  references: GraphReference[];
  more: boolean;
  version: string;
};

export type GraphMatches = {
  version?: string;
  notes: (GraphNode & { tags?: string[] })[];
  nextOffset: number | null;
};
