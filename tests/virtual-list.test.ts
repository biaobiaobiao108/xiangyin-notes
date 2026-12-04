import { describe, expect, test } from "bun:test";
import { getOrCreateVirtualRefCallback, indexAtVirtualOffset } from "../app/core/virtual-list";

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
