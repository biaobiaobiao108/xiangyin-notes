import { expect, test } from "bun:test";
import {
  evidenceMatchesTargets,
  headingSubjects,
  subjectTargets,
  subjectTokens,
} from "../server/semantic-subjects";

test("keeps product-like words available as subjects", () => {
  expect(subjectTokens("Terminal Window Editor Shell Screen Layout Buffer Session")).toEqual([
    "terminal",
    "window",
    "editor",
    "shell",
    "screen",
    "layout",
    "buffer",
    "session",
  ]);
});

test("derives query targets from candidate note titles", () => {
  const notes = [
    { title: "Terminal Guide" },
    { title: "Rex Configuration Guide" },
    { title: "Quick Start Guide" },
  ];
  expect(subjectTargets("Terminal 如何配置", notes)).toEqual(new Set(["terminal"]));
  expect(subjectTargets("Rex Configuration", notes)).toEqual(new Set(["rex"]));
  expect(subjectTargets("How do I configure window", notes)).toEqual(new Set());
});

test("recognizes generic heading variants without dropping real subjects", () => {
  expect(headingSubjects(JSON.stringify(["Quick Start Guide"]))).toEqual(new Set());
  expect(headingSubjects(JSON.stringify(["Getting Started Guide"]))).toEqual(new Set());
  expect(headingSubjects(JSON.stringify(["Configuration Guide"]))).toEqual(new Set());
  expect(headingSubjects(JSON.stringify(["Rex Configuration"]))).toEqual(new Set(["rex"]));
});

test("keeps multi-product notes out of a single-product query", () => {
  const rex = new Set(["rex"]);
  expect(evidenceMatchesTargets("Rex Guide", JSON.stringify(["Overview"]), rex)).toBe(true);
  expect(evidenceMatchesTargets("Rex 与 Helix 对照", JSON.stringify(["Overview"]), rex)).toBe(
    false,
  );
  expect(evidenceMatchesTargets("Rex 与 Helix 对照", JSON.stringify(["Rex 快捷键"]), rex)).toBe(
    true,
  );
});
