import { test, expect } from "bun:test";
import { mergeGraph, mergeMentions, noteIds, sourceId } from "../app/editor/graph-model";
import { GRAPH_EDGE_LIMIT, type GraphPage } from "../shared/note-graph";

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
  expect(result.nodeLimitReached).toBe(true);
  expect(result.edgesTruncated).toBe(true);
  expect(result.nodes).toHaveLength(500);
  expect(result.edges).toHaveLength(2000);
  const ids = new Set(result.nodes.map((n) => n.id));
  expect(new Set(result.edges.flatMap((e) => [e.source, e.target]))).toEqual(ids);
  const overflow = mergeGraph(result, page(3, 500, 100));
  expect(overflow.nodes).toHaveLength(500);
  expect(overflow.edges.every((e) => ids.has(e.source) && ids.has(e.target))).toBe(true);
});

function mention(sourceNoteId: string, matchIndex = 0) {
  return {
    sourceNoteId,
    sourceNoteTitle: "同名",
    sourceNotebookName: "笔记",
    snippet: "提及片段" + matchIndex,
    snippetOffset: 0,
    matchIndex,
    matchText: "目标",
    sourceVersion: 1,
    updatedAt: 1,
  };
}

test("every occurrence has a separate point even when the source already links to its target", () => {
  const root = page(0, 1, 1);
  root.edges.push({ source: "1", target: "0", count: 2 });
  const first = mergeMentions(mergeGraph(null, root), "0", {
    unlinkedMentions: [mention("1"), mention("2")],
    nextCursor: "more",
  });
  const second = mergeMentions(first, "0", {
    unlinkedMentions: [mention("1", 15), mention("2", 30)],
    nextCursor: null,
  });
  const expanded = mergeGraph(second, page(1, 3, 1));
  const points = expanded.nodes.filter((n) => n.mention);
  expect(points.map(sourceId)).toEqual(["1", "2", "1", "2"]);
  expect(points.map((n) => n.mention?.ordinal)).toEqual([1, 1, 2, 2]);
  expect(points.map((n) => n.mention?.matchIndex)).toEqual([0, 0, 15, 30]);
  expect(new Set(points.map((n) => n.id)).size).toBe(4);
  expect(noteIds(expanded)).toEqual(["0", "1", "3"]);
  expect(expanded.edges).toContainEqual({ source: "1", target: "0", count: 2 });
  for (const point of points)
    expect(expanded.edges).toContainEqual({ source: point.id, target: "0", count: 1 });
  expect(expanded.mentions.has("0")).toBe(false);
  expect(first.mentions.get("0")).toBe("more");
  const repeated = mergeMentions(expanded, "0", { unlinkedMentions: [mention("1", 15)] });
  expect(repeated.nodes).toHaveLength(expanded.nodes.length);
  const other = mergeMentions(expanded, "3", { unlinkedMentions: [mention("1", 15)] });
  expect(other.nodes).toHaveLength(expanded.nodes.length + 1);
});

test("truncated edges do not stop pagination or hide new mention connections", () => {
  const root = page(0, 1, 100);
  for (let source = 1; source <= 20 && root.edges.length < GRAPH_EDGE_LIMIT; source++) {
    for (let target = 1; target <= 100 && root.edges.length < GRAPH_EDGE_LIMIT; target++) {
      if (source !== target)
        root.edges.push({ source: String(source), target: String(target), count: 1 });
    }
  }
  root.truncated = true;
  const first = mergeGraph(null, root);
  expect(first.edges).toHaveLength(GRAPH_EDGE_LIMIT);
  expect(first.edgesTruncated).toBe(true);
  expect(first.nodeLimitReached).toBe(false);
  expect(first.offsets.get("0")).toBe(100);

  const next = mergeGraph(first, { ...page(0, 101, 1), nextOffset: null });
  expect(next.nodeLimitReached).toBe(false);
  expect(next.offsets.get("0")).toBeNull();
  expect(noteIds(next)).toContain("101");
  expect(next.edges).toContainEqual({ source: "0", target: "101", count: 1 });

  const withMention = mergeMentions(next, "0", {
    unlinkedMentions: [mention("101", 10)],
    nextCursor: "more",
  });
  const point = withMention.nodes.find((node) => node.mention);
  if (!point) throw new Error("expected a mention point");
  expect(point.mention?.sourceNoteId).toBe("101");
  expect(withMention.edges).toContainEqual({ source: point.id, target: "0", count: 1 });
  expect(withMention.edges).toHaveLength(GRAPH_EDGE_LIMIT);
  expect(withMention.mentions.get("0")).toBe("more");
  expect(withMention.nodeLimitReached).toBe(false);
  expect(withMention.edgesTruncated).toBe(true);
});

test("a mention-only graph stays connected and respects the node limit", () => {
  const root = mergeGraph(null, page(0, 1, 0));
  const graph = mergeMentions(root, "0", {
    unlinkedMentions: Array.from({ length: 501 }, (_, i) => mention("1", i * 3)),
  });
  expect(graph.nodes).toHaveLength(500);
  expect(graph.edges).toHaveLength(499);
  expect(graph.nodeLimitReached).toBe(true);
});
