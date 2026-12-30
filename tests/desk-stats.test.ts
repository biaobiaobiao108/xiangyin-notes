import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Metrics, WordTrend } from "../app/workspace/desk-stats";
import type { Overview } from "../shared/overview";

const data: Overview = {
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
  days: Array.from({ length: 40 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, 22 + i)).toISOString().slice(0, 10),
    notes: i === 39 ? 50 : 0,
    memos: i === 39 ? 1 : 0,
    delta: i === 39 ? -30 : 10,
  })),
};

function metrics() {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(Metrics, {
      data,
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

function trend() {
  return renderToStaticMarkup(
    createElement(WordTrend, {
      data,
      close: () => {},
      expanded: true,
    }),
  );
}

test("工作台突出近期统计和待办，保留总数", () => {
  const text = metrics();
  expect(text).toContain("笔记 · 近 30 天50 篇共 112 篇");
  expect(text).toContain("任务 · 待办89 个共 257 个 · 完成 65%");
  expect(text).toContain("随记 · 本周1 条共 23 条 · 连续 1 天");
  expect(text).toContain("字数 · 近 7 天+30 字共 425,723 字");
});

test("字数展开图显示近 30 天，卡片仍汇总近 7 天", () => {
  const html = trend();
  expect(html).toContain("近 30 天净增 260 字");
  expect(html).toContain('aria-valuemax="30"');
  expect(metrics()).toContain("字数 · 近 7 天+30 字");
});
