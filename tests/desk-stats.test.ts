import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Metrics } from "../app/workspace/desk-stats";

function metrics() {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(Metrics, {
      data: {
        notes: 112,
        counted: 112,
        words: 425723,
        failed: false,
        tasks: 257,
        done: 168,
        memos: 23,
        streak: 1,
        longest: 5,
        started: "2026-12-01",
        days: Array.from({ length: 8 }, (_, i) => ({
          date: "2026-12-" + (14 + i),
          notes: i === 0 ? 50 : 0,
          memos: i === 7 ? 1 : 0,
          delta: i === 7 ? -30 : 10,
        })),
      },
      failed: false,
      retrying: false,
      retry: noop,
      expanded: false,
      toggle: noop,
      notes: noop,
      tasks: noop,
      memos: noop,
    }),
  ).replaceAll(/<[^>]*>/g, "");
}

test("工作台突出近期统计和待办，保留总数", () => {
  const text = metrics();
  expect(text).toContain("笔记 · 近 30 天50 篇共 112 篇");
  expect(text).toContain("任务 · 待办89 个共 257 个 · 完成 65%");
  expect(text).toContain("随记 · 本周1 条共 23 条 · 连续 1 天");
  expect(text).toContain("字数 · 近 7 天+30 字共 425,723 字");
});
