import { test, expect } from "bun:test";
import { mergeGraph, mergeMentions } from "../app/editor/graph-model";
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

function mention(sourceNoteId: string, matchIndex = 0) {
  return {
    sourceNoteId,
    sourceNoteTitle: "同名",
    sourceNotebookName: "笔记",
    snippet: "提及片段" + matchIndex,
    matchIndex,
    matchText: "目标",
    sourceVersion: 1,
    updatedAt: 1,
  };
}

test("mentions keep separate dashed edges for linked notes and aggregate matches across pages", () => {
  const root = page(0, 1, 1);
  root.edges.push({ source: "1", target: "0", count: 2 });
  const first = mergeMentions(mergeGraph(null, root), "0", {
    unlinkedMentions: [mention("1"), mention("2")],
    nextCursor: "more",
  });
  expect(first.nodes.map((n) => n.id)).toEqual(["0", "1", "2"]);
  expect(first.mentions.get("0")).toBe("more");
  const second = mergeMentions(first, "0", {
    unlinkedMentions: [mention("1", 15), mention("2", 30)],
    nextCursor: null,
  });
  const expanded = mergeGraph(second, page(2, 3, 1));
  expect(expanded.edges).toContainEqual({ source: "1", target: "0", count: 2 });
  for (const source of ["1", "2"])
    expect(expanded.edges).toContainEqual({
      source,
      target: "0",
      count: 2,
      mentionSnippet: "提及片段0",
    });
  expect(expanded.edges).toHaveLength(5);
  expect(expanded.mentions.has("0")).toBe(false);
  expect(first.edges.at(-1)?.count).toBe(1);
});

test("a mention-only graph stays connected and respects the node limit", () => {
  const root = mergeGraph(null, page(0, 1, 0));
  const graph = mergeMentions(root, "0", {
    unlinkedMentions: Array.from({ length: 501 }, (_, i) => mention(String(i + 1))),
  });
  expect(graph.nodes).toHaveLength(500);
  expect(graph.edges).toHaveLength(499);
  expect(graph.limited).toBe(true);
});
