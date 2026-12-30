import { test, expect } from "bun:test";
import {
  clearGraphMentions,
  graphEdgeKind,
  graphSnapshot,
  mergeGraph,
  mergeMentions,
  mergeOutgoingMentions,
  noteIds,
  sourceId,
  type DisplayNode,
} from "../app/editor/graph-model";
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
  const root = page(0, 1, 899);
  for (let a = 1; a <= 4; a++)
    for (let b = 5; b <= 899; b++)
      root.edges.push({ source: String(a), target: String(b), count: 1 });
  const result = mergeGraph(mergeGraph(null, root), page(1, 900, 100));
  expect(result.nodesFull).toBe(true);
  expect(result.nodes).toHaveLength(1000);
  expect(result.edges).toHaveLength(4000);
  const ids = new Set(result.nodes.map((n) => n.id));
  expect(new Set(result.edges.flatMap((e) => [e.source, e.target]))).toEqual(ids);
  const overflow = mergeGraph(result, page(3, 1000, 100));
  expect(overflow.nodes).toHaveLength(1000);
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

test("edge kind is decided by both endpoints so outgoing mentions are not links", () => {
  const note = (id: string): DisplayNode => ({ id, title: id, notebookName: "笔记" });
  const mentionNode: DisplayNode = {
    id: "mention:1",
    title: "来源",
    notebookName: "笔记",
    mention: { ...mention("1"), target: "0", ordinal: 1 },
  };
  const tagNode: DisplayNode = { id: "tag:x", title: "#x", notebookName: "标签", tagKey: "x" };
  const center = note("0");
  expect(graphEdgeKind(mentionNode, center)).toBe("mention");
  expect(graphEdgeKind(center, mentionNode)).toBe("mention");
  expect(graphEdgeKind(tagNode, center)).toBe("tag");
  expect(graphEdgeKind(center, tagNode)).toBe("tag");
  expect(graphEdgeKind(center, note("1"))).toBe("link");
});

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

test("a mention-only graph stays connected and respects the node limit", () => {
  const root = mergeGraph(null, page(0, 1, 0));
  const graph = mergeMentions(root, "0", {
    unlinkedMentions: Array.from({ length: 1001 }, (_, i) => mention("1", i * 3)),
  });
  expect(graph.nodes).toHaveLength(1000);
  expect(graph.edges).toHaveLength(999);
  expect(graph.nodesFull).toBe(true);
});

test("edge truncation still admits both neighbors and mentions with connecting edges", () => {
  const dense = page(0, 1, 70);
  dense.truncated = true;
  for (let i = 1; i <= 70; i++)
    for (let j = 1; j <= 70; j++)
      if (i !== j) dense.edges.push({ source: String(i), target: String(j), count: 1 });
  const full = mergeGraph(null, dense);
  expect(full.edgesTruncated).toBe(true);
  expect(full.nodesFull).toBe(false);
  const expanded = mergeGraph(full, page(0, 71, 1));
  const result = mergeMentions(expanded, "0", {
    unlinkedMentions: [mention("72", 0)],
    nextCursor: "more",
  });
  expect(result.nodes).toHaveLength(73);
  expect(result.edges).toHaveLength(4000);
  expect(result.mentions.get("0")).toBe("more");
  expect(new Set(result.edges.flatMap((e) => [e.source, e.target])).size).toBe(73);
});

function outgoing(targetNoteId: string, matchIndex: number) {
  return {
    ...mention("0", matchIndex),
    targetNoteId,
    targetNoteTitle: "目标" + targetNoteId,
    targetNotebookName: "笔记",
  };
}

test("outgoing mentions link from the center with per-target ordinals and dedupe", () => {
  const root = mergeGraph(null, page(0, 1, 0));
  const graph = mergeOutgoingMentions(root, "0", [
    outgoing("9", 0),
    outgoing("9", 10),
    outgoing("8", 20),
  ]);
  const points = graph.nodes.filter((n) => n.mention);
  expect(points).toHaveLength(3);
  expect(points.map((n) => n.title)).toEqual(["目标9", "目标9", "目标8"]);
  expect(points.map((n) => n.mention?.ordinal)).toEqual([1, 2, 1]);
  expect(points.map((n) => n.mention?.target)).toEqual(["9", "9", "8"]);
  expect(points.map((n) => n.mention?.targetTitle)).toEqual(["目标9", "目标9", "目标8"]);
  expect(points.map(sourceId)).toEqual(["0", "0", "0"]);
  for (const point of points)
    expect(graph.edges).toContainEqual({ source: "0", target: point.id, count: 1 });
  const repeated = mergeOutgoingMentions(graph, "0", [outgoing("9", 10)]);
  expect(repeated.nodes).toHaveLength(graph.nodes.length);
  const continued = mergeOutgoingMentions(graph, "0", [outgoing("9", 30)]);
  expect(continued.nodes.at(-1)?.mention?.ordinal).toBe(3);
});

test("center tags do not enter visible note IDs or inflate note counts", () => {
  const center = page(0, 1, 0).nodes[0];
  const tag = { id: "tag:x", tagKey: "x", title: "#x", notebookName: "标签" };
  const batch = {
    nodes: [center, tag],
    edges: [{ source: tag.id, target: center.id, count: 1 }],
    nextOffset: null,
    truncated: false,
  };
  const graph = mergeGraph(mergeGraph(null, batch), batch);
  expect(graph.nodes).toHaveLength(2);
  expect(graph.edges).toHaveLength(1);
  expect(noteIds(graph)).toEqual(["0"]);
});

test("a cumulative neighborhood replaces stale second-level nodes but retains center mentions", () => {
  const first = mergeOutgoingMentions(graphSnapshot(page(0, 1, 2), 0, null), "0", [
    outgoing("8", 1),
  ]);
  const second = graphSnapshot(page(0, 2, 3), 100, first);
  expect(noteIds(second)).toEqual(["0", "2", "3", "4"]);
  expect(second.loadedOffset).toBe(100);
  expect(second.nodes.at(-1)?.mention?.target).toBe("8");
  expect(second.edges).toHaveLength(4);
});

test("stale cursors clear both directions before replacing the center's mentions", () => {
  const root = mergeGraph(null, page(0, 1, 1));
  const incoming = mergeMentions(root, "0", {
    unlinkedMentions: [mention("2", 3)],
    nextCursor: "old",
  });
  const graph = mergeOutgoingMentions(incoming, "0", [outgoing("9", 8)]);
  const cleared = clearGraphMentions(graph, "0");
  expect(cleared).toEqual(root);
  expect(graph.mentions.get("0")).toBe("old");
  const refreshed = mergeOutgoingMentions(cleared, "0", [outgoing("9", 12)]);
  expect(refreshed.nodes.at(-1)?.mention?.ordinal).toBe(1);
  expect(refreshed.edges).toHaveLength(2);
});
