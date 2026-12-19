import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const workspaceRoot = join(import.meta.dir, "../app/workspace");
const lineBudget = 250;

// All workspace use-* hooks must stay within the 250-line budget.
const overBudget = new Map<string, number>();

function walk(directory: string, files: string[] = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) walk(fullPath, files);
    else files.push(fullPath);
  }
  return files;
}

function lineCount(source: string) {
  return source.replace(/\n$/, "").split("\n").length;
}

function exportsHook(source: string) {
  return (
    /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|const)\s+use[A-Z]\w*/.test(source) ||
    /\bexport\s*\{[^}]*\buse[A-Z]\w*/.test(source)
  );
}

describe("workspace hook module budget", () => {
  test("keeps use-* modules focused and prevents unreviewed growth", () => {
    const violations: string[] = [];
    for (const file of walk(workspaceRoot)) {
      const key = relative(workspaceRoot, file).split(sep).join("/");
      if (!/(^|\/)use-[^/]+\.(?:ts|tsx)$/.test(key)) continue;
      const source = readFileSync(file, "utf8");
      const lines = lineCount(source);
      if (!exportsHook(source)) {
        violations.push(`${key}: use-* 文件必须导出 use 开头的 hook`);
      }
      if (lines <= lineBudget) continue;
      const accepted = overBudget.get(key);
      if (accepted === undefined) {
        violations.push(`${key}: ${lines} 行，超过 ${lineBudget} 行预算，请按职责拆分`);
      } else if (lines > accepted) {
        violations.push(`${key}: ${lines} 行，超过已登记上限 ${accepted} 行；请拆分或明确上调预算`);
      }
    }
    expect(violations).toEqual([]);
  });
});
