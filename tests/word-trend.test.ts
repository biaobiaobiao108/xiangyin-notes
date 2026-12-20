import { expect, test } from "bun:test";
import { trendModel } from "../app/workspace/word-trend";

function chart(...values: (number | null)[]) {
  return trendModel(values.map((delta, i) => ({ date: String(i), delta, notes: 0, memos: 0 })));
}
test("trend ignores unknown days and retains recorded zeroes", () => {
  expect(chart(null, null, 1234).summary).toBe("今日净增 1,234 字");
  const zero = chart(null, 0, 0);
  expect(zero.summary).toBe("近 2 天净增 0 字");
  expect(zero.y(0)).toBe(100);
  expect(chart(...Array(30).fill(1)).summary).toBe("近 30 天净增 30 字");
});
test("trend bounds signed changes and keeps zero on a tick", () => {
  expect(chart(30, -50).summary).toBe("近 2 天净减 20 字");
  for (const values of [[1], [-1], [-40, -20], [-1, 10000000], [20, -700]]) {
    const { ticks, y } = chart(...values);
    expect(ticks).toContain(0);
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks.length).toBeLessThanOrEqual(5);
    for (const v of values) {
      expect(y(v)).toBeGreaterThanOrEqual(0);
      expect(y(v)).toBeLessThanOrEqual(100);
    }
  }
});
