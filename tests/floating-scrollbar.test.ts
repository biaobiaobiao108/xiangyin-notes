import { describe, expect, test } from "bun:test";
import { getScrollbarWheelDelta } from "../app/floating-scrollbar";

describe("floating scrollbar wheel input", () => {
  test("converts vertical pixel, line and page deltas", () => {
    expect(getScrollbarWheelDelta(12, 24, 0, 600, "vertical")).toBe(24);
    expect(getScrollbarWheelDelta(12, 3, 1, 600, "vertical")).toBe(48);
    expect(getScrollbarWheelDelta(12, 1, 2, 600, "vertical")).toBe(600);
  });

  test("uses horizontal trackpad motion or vertical mouse-wheel motion", () => {
    expect(getScrollbarWheelDelta(18, 24, 0, 400, "horizontal")).toBe(18);
    expect(getScrollbarWheelDelta(0, 24, 0, 400, "horizontal")).toBe(24);
  });
});
