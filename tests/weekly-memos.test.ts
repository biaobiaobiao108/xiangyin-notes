import { expect, test } from "bun:test";
import { weeklyMemos } from "../app/workspace/weekly-memos";
test("weekly memos count entries from Monday through today across years", () => {
  const days = Array.from({ length: 9 }, (_, i) => ({
    date: new Date(Date.UTC(2025, 11, 28 + i)).toISOString().slice(0, 10),
    memos: i,
    notes: 0,
    delta: null,
  }));
  expect(weeklyMemos(days.slice(0, 2))).toBe(1);
  expect(weeklyMemos(days.slice(0, 5))).toBe(10);
  expect(weeklyMemos(days.slice(0, 8))).toBe(28);
  expect(weeklyMemos(days)).toBe(8);
  expect(weeklyMemos([])).toBe(0);
});
