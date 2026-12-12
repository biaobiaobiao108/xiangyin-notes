import { test, expect } from "bun:test";
import { mergeGraph } from "../app/editor/graph-model";
import type { GraphPage } from "../shared/note-graph";

function page(root: number, start: number, size: number): GraphPage {
  const nodes = [root, ...Array.from({ length: size }, (_, i) => start + i)].map((n) => ({
    id: String(n),
    title: "同名",
    notebookName: "笔记",
  }));
  return {
    nodes,
    edges: nodes.slice(1).map((n) => ({ source: String(root), target: n.id, count: 1 })),
    nextOffset: 100,
    truncated: false,
  };
}

test("incremental expansion merges UUIDs, updates weights and preserves directed edges and paging", () => {
  const root = page(0, 1, 2);
  const branch = page(1, 2, 2);
  branch.edges.push({ source: "0", target: "1", count: 4 }, { source: "1", target: "0", count: 1 });
  branch.nextOffset = null;
  const initial = mergeGraph(null, root);
  const graph = mergeGraph(mergeGraph(initial, branch), branch);
  expect(graph.nodes.map((n) => n.id)).toEqual(["0", "1", "2", "3"]);
  expect(graph.edges).toHaveLength(5);
  expect(graph.edges).toContainEqual({ source: "0", target: "1", count: 4 });
  expect([...graph.offsets]).toEqual([
    ["0", 100],
    ["1", null],
  ]);
  expect(initial.nodes).toHaveLength(3);
});

test("dense expansions cap nodes and edges without dangling endpoints or isolated branches", () => {
  const root = page(0, 1, 399);
  for (let a = 1; a <= 4; a++)
    for (let b = 5; b <= 399; b++)
      root.edges.push({ source: String(a), target: String(b), count: 1 });
  const result = mergeGraph(mergeGraph(null, root), page(1, 400, 100));
  expect(result.limited).toBe(true);
  expect(result.nodes).toHaveLength(500);
  expect(result.edges).toHaveLength(2000);
  const ids = new Set(result.nodes.map((n) => n.id));
  expect(new Set(result.edges.flatMap((e) => [e.source, e.target]))).toEqual(ids);
  const overflow = mergeGraph(result, page(3, 500, 100));
  expect(overflow.nodes).toHaveLength(500);
  expect(overflow.edges.every((e) => ids.has(e.source) && ids.has(e.target))).toBe(true);
});
