import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MobileCollectionHeader } from "../app/workspace/panels/mobile-collection-header";
import { semanticSearchNotice } from "../app/workspace/helpers";
import { semanticSearchPollInterval } from "../app/workspace/notes/notes-query";
import type { SemanticSearchResponse } from "../shared/types";

test("shows the search result total in the collection header", () => {
  const html = renderToStaticMarkup(
    React.createElement(MobileCollectionHeader, {
      heading: "搜索结果",
      total: 6,
      shown: 6,
      query: "良子",
      onBack: () => {},
    }),
  );

  expect(html).toContain("包含“良子”的笔记 · 共 6 篇");
  expect(html).not.toContain("已显示");
  // 计数在标题之后、右侧按钮区第一位，不再占用标题副行。
  expect(html.indexOf("包含")).toBeGreaterThan(html.indexOf("搜索结果"));
  expect(html).toContain("list-header-count");
});

test("shows loaded progress when search results are truncated", () => {
  const html = renderToStaticMarkup(
    React.createElement(MobileCollectionHeader, {
      heading: "搜索结果",
      total: 120,
      shown: 100,
      query: "良子",
      onBack: () => {},
    }),
  );

  expect(html).toContain("包含“良子”的笔记 · 共 120 篇");
  expect(html).toContain("已显示 100 篇");
});

test("offers manual retry for degraded results while healthy indexing keeps polling", () => {
  const pending: SemanticSearchResponse = {
    notes: [],
    total: 0,
    pending: 1,
    failed: 0,
    truncated: false,
    incomplete: true,
  };
  const degraded: SemanticSearchResponse = {
    ...pending,
    degraded: true,
    degradedReason: "embedding_timeout",
  };
  expect(semanticSearchPollInterval(pending)).toBe(15_000);
  expect(semanticSearchPollInterval({ ...pending, pending: 0, incomplete: true })).toBe(15_000);
  expect(semanticSearchPollInterval({ ...pending, pending: 0, incomplete: false })).toBe(false);
  // failed 是终态计数：仍有 pending 时必须继续刷新，只剩 failed 时才停。
  expect(semanticSearchPollInterval({ ...pending, failed: 2 })).toBe(15_000);
  expect(semanticSearchPollInterval({ ...pending, pending: 0, failed: 2, incomplete: true })).toBe(
    false,
  );
  expect(semanticSearchPollInterval(degraded)).toBe(false);
  expect(semanticSearchPollInterval({ ...degraded, pending: 0 })).toBe(false);
  expect(semanticSearchPollInterval({ ...pending, lexicalStatus: "error" })).toBe(false);

  const html = renderToStaticMarkup(
    React.createElement(MobileCollectionHeader, {
      heading: "搜索结果",
      total: 0,
      shown: 0,
      query: "良子",
      semanticSearch: true,
      semanticNotice: semanticSearchNotice(degraded),
      onBack: () => {},
      onRetrySearch: () => {},
    }),
  );
  expect(html).toContain("1 篇待索引，语义服务超时，结果不完整");
  expect(html).toContain("重试搜索");
  expect(html).not.toContain("索引状态更新中");
  expect(html.indexOf("重试搜索")).toBeGreaterThan(html.indexOf("1 篇待索引"));
  expect(html).toContain('role="status"');
});

test("omits the count when showCount is false", () => {
  const html = renderToStaticMarkup(
    React.createElement(MobileCollectionHeader, {
      heading: "收件箱",
      total: 3,
      shown: 3,
      showCount: false,
      query: "",
      onBack: () => {},
    }),
  );
  expect(html).toContain("收件箱");
  expect(html).not.toContain("list-header-count");
  expect(html).not.toContain("篇笔记");
});
