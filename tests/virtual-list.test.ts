import { describe, expect, test } from "bun:test";
import {
  buildVisibleVirtualRows,
  pruneRetainedVirtualRows,
  getOrCreateVirtualRefCallback,
  indexAtVirtualOffset,
} from "../app/core/virtual-list";

describe("virtual list primitives", () => {
  test("finds rows at boundaries, including zero-height rows and the end", () => {
    const offsets = [0, 0, 100, 220];
    expect([-1, 0, 99, 100, 220, 500].map((top) => indexAtVirtualOffset(offsets, top))).toEqual([
      0, 1, 1, 2, 3, 3,
    ]);
    expect(indexAtVirtualOffset([0], 0)).toBe(0);
  });

  test("keeps ref callbacks stable and transfers observation when elements change", () => {
    const observed: HTMLElement[] = [];
    const unobserved: HTMLElement[] = [];
    const observer = {
      observe: (element: HTMLElement) => observed.push(element),
      unobserve: (element: HTMLElement) => unobserved.push(element),
    } as unknown as ResizeObserver;
    const callbacks = new Map<string, (element: HTMLElement | null) => void>();
    const elements = new Map<string, HTMLElement>();
    const ref = { current: observer };
    const first = {} as HTMLElement;
    const second = {} as HTMLElement;
    const callback = getOrCreateVirtualRefCallback("a", callbacks, elements, ref);
    expect(getOrCreateVirtualRefCallback("a", callbacks, elements, ref)).toBe(callback);
    callback(first);
    callback(second);
    callback(null);
    expect(observed).toEqual([first, second]);
    expect(unobserved).toEqual([first, second]);
    expect(elements.size).toBe(0);
  });
});

test("card starts without a terminal offset clamp to the last card", () => {
  expect(indexAtVirtualOffset([], 0)).toBe(0);
  expect([0, 145, 146, 500].map((top) => indexAtVirtualOffset([0, 146], top))).toEqual([
    0, 0, 1, 1,
  ]);
});

test("prunes detached callbacks even when the row is already unmounted", () => {
  const callbacks = new Map([
    ["gone", () => {}],
    ["kept", () => {}],
  ]);
  const heights = new Map([["gone", 42]]);
  pruneRetainedVirtualRows(new Set(["kept"]), heights, callbacks, new Map(), null);
  expect([...callbacks.keys()]).toEqual(["kept"]);
  expect(heights.size).toBe(0);
});

test("pinned rows are sorted and never duplicated", () => {
  const visible = (pin: number) =>
    buildVisibleVirtualRows(["a", "b", "c"], 1, 3, pin, [0, 10, 20, 30]).map((item) => item.top);
  expect(visible(0)).toEqual([0, 10, 20]);
  expect(visible(2)).toEqual([10, 20]);
  expect(visible(3)).toEqual([10, 20]);
});
