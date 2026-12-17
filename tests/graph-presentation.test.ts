import { expect, test } from "bun:test";
import { parseCssTime } from "../app/animation";
import { GraphFade } from "../app/editor/graph-fade";
import { hitGraphNode } from "../app/editor/graph-canvas";
import { focusGraphLabel, placeGraphLabels } from "../app/editor/graph-labels";

test("a pan keeps the visible labels and their sides, including a title above its node", () => {
  const screen = Array.from({ length: 135 }, (_, i) => ({
    x: 50 + (i % 15) * 70,
    y: 50 + Math.floor(i / 15) * 68,
  }));
  const layout = {
    width: 1080,
    height: 680,
    scale: 1,
    screen,
    order: screen.map((_, i) => i),
    radius: () => 5,
    halfWidth: () => 20,
    previous: new Set([-2]),
  };
  const first = placeGraphLabels(layout);
  expect(first.size).toBeGreaterThan(50);
  expect(first.has(-2)).toBe(true);
  const shifted = screen.map(({ x, y }) => ({ x: x + 10, y: y + 8 }));
  expect(placeGraphLabels({ ...layout, screen: shifted, previous: first })).toEqual(first);
});

test("overlapping labels give way to the center, then appear when separated", () => {
  const layout = {
    width: 500,
    height: 400,
    scale: 1,
    screen: [
      { x: 200, y: 100 },
      { x: 202, y: 100 },
      { x: 204, y: 100 },
    ],
    order: [0, 1, 2],
    radius: () => 5,
    halfWidth: () => 30,
    previous: new Set<number>(),
  };
  const first = placeGraphLabels(layout);
  expect(first).toEqual(new Set([1, -2]));
  layout.screen[2].x = 330;
  expect(placeGraphLabels({ ...layout, previous: first })).toEqual(new Set([1, -2, 3]));
});

test("default placement excludes mention points, which keep only their focus label", () => {
  const screen = [
    { x: 250, y: 200 },
    { x: 350, y: 200 },
    { x: 450, y: 200 },
    { x: 550, y: 200 },
  ];
  const layout = {
    width: 800,
    height: 400,
    scale: 1,
    screen,
    order: [0, 1, 2, 3],
    radius: () => 5,
    halfWidth: () => 24,
    previous: new Set<number>([3, -4]),
    unlabeled: [false, true, false, true],
  };
  const placed = placeGraphLabels(layout);
  expect(placed.has(2)).toBe(false);
  expect(placed.has(-2)).toBe(false);
  expect(placed.has(4)).toBe(false);
  expect(placed.has(-4)).toBe(false);
  expect(placed.has(1) || placed.has(-1)).toBe(true);
  expect(placed.has(3) || placed.has(-3)).toBe(true);
});

test("focus crossfades from the visible weights and stops scheduling at rest", () => {
  const fade = new GraphFade();
  fade.set(new Set([1]), 0);
  expect(fade.advance(80, 160)).toBe(true);
  expect(fade.weights.get(1)).toBe(0.5);
  fade.set(new Set([2]), 80);
  fade.advance(80, 160);
  expect(fade.weights.get(1)).toBe(0.5);
  fade.advance(160, 160);
  expect(fade.weights.get(1)).toBe(0.25);
  expect(fade.weights.get(2)).toBe(0.5);
  expect(fade.advance(240, 160)).toBe(false);
  expect(fade.weights).toEqual(new Map([[2, 1]]));
  fade.set(new Set([2]), 250);
  expect(fade.advance(260, 160)).toBe(false);
  fade.set(new Set(), 270);
  expect(fade.advance(270, 0)).toBe(false);
  expect(fade.weights.size).toBe(0);
});

test("graph motion uses the same milliseconds with production CSS minification", () => {
  expect(parseCssTime("160ms", 0)).toBe(160);
  expect(parseCssTime(".16s", 0)).toBe(160);
  expect(parseCssTime("0s", 160)).toBe(0);
});

test("a closer node wins inside the previous hover margin for both hover and click", () => {
  const screen = [
    { x: 10, y: 20 },
    { x: 22.5, y: 20 },
  ];
  const grid = new Map([[0, [0, 1]]]);
  const atSecond = { x: 22, y: 20 };
  expect(hitGraphNode(atSecond, screen, grid, 0)).toBe(1);
  expect(hitGraphNode(atSecond, screen, grid, -1)).toBe(1);
  expect(hitGraphNode({ x: 38, y: 20 }, screen, grid, 1)).toBe(1);
  expect(hitGraphNode({ x: 40, y: 20 }, screen, grid, 1)).toBe(-1);
});

test("a hidden title prefers free space and otherwise displaces only intersecting labels", () => {
  const layout = {
    width: 1080,
    height: 680,
    screen: [
      { x: 540, y: 340 },
      { x: 640, y: 340 },
      { x: 660, y: 340 },
      { x: 680, y: 340 },
    ],
    radius: () => 6,
    halfWidth: () => 44,
  };
  const visible = new Set([1, 2]);
  expect(focusGraphLabel(3, layout, visible)).toEqual({ side: -1, conflicts: new Set(), y: 319 });
  visible.add(-3);
  const focus = focusGraphLabel(3, layout, visible);
  expect(focus?.side).toBe(1);
  expect(focus?.conflicts).toEqual(new Set([2]));
  expect([...visible]).toEqual([1, 2, -3]);
});
