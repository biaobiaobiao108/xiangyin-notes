import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const workspaceRoot = join(import.meta.dir, "../app/workspace");
const lineBudget = 250;

// Existing debt: keep these from growing. Split by responsibility when touched,
// then remove the entry in the same change.
const overBudget = new Map<string, number>([
  ["actions/use-trash-actions.ts", 549],
  ["split/use-workspace-split.ts", 443],
  ["use-virtual-note-list.ts", 425],
  ["panels/use-virtual-task-list.ts", 418],
  ["use-virtual-card-masonry.ts", 395],
  ["notes/use-workspace-note-sync.ts", 384],
  ["actions/use-workspace-collection-actions.ts", 361],
  ["notes/use-workspace-note-runtime.ts", 328],
  ["use-notebook-reorder.ts", 325],
  ["actions/use-workspace-ui-actions.ts", 321],
  ["actions/use-workspace-shortcuts.ts", 300],
  ["commands/use-workspace-navigation.ts", 295],
  ["actions/use-workspace-content-actions.ts", 289],
  ["actions/use-workspace-ui-bindings.ts", 279],
  ["commands/use-workspace-commands.ts", 256],
]);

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
      if (!/\/use-[^/]+\.(?:ts|tsx)$/.test(file)) continue;
      const key = relative(workspaceRoot, file).split("\\").join("/");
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
