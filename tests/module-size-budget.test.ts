import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = join(import.meta.dir, "..");
const budget = 500;
// 已登记上限：存量大模块只允许缩小，新增文件超过预算必须先拆分或在此登记评审后的上限。
const registeredCeilings = new Map<string, number>([
  ["app/editor.tsx", 977],
  ["app/services/note-save-engine.ts", 786],
  ["app/workspace/workspace-layout.tsx", 724],
  ["app/editor/auto-reading-hud.tsx", 713],
  ["server/schema-migrations.ts", 706],
  ["app/editor/table-edge-controls.tsx", 702],
  ["app/workspace/panels/note-list-panel.tsx", 694],
  ["app/editor/block-drag-commands.ts", 685],
  ["app/editor/graph-canvas.ts", 683],
  ["app/editor/block-drag-session.ts", 678],
  ["server/routes/auth.ts", 678],
  ["app/editor/block-drag-handle.tsx", 657],
  ["app/memos/memo-workspace.tsx", 624],
  ["app/memos/memo-page.tsx", 595],
  ["app/command-menu.tsx", 594],
  ["server/semantic-evidence.ts", 581],
  ["app/editor-search.ts", 580],
  ["server/semantic-search-evidence.ts", 573],
  ["server/routes/note-backlinks.ts", 556],
  ["server/semantic-index-store.ts", 554],
  ["app/workspace/panels/tasks-panel.tsx", 551],
  ["server/core.ts", 551],
  ["app/editor/note-graph.tsx", 547],
  ["app/workspace/note-card-grid.tsx", 541],
  ["app/editor/slash-command-menu.tsx", 523],
  ["app/memos/memo-composer.tsx", 521],
  ["server/routes/library-export.ts", 512],
  ["app/editor/wiki-link-suggestion.tsx", 505],
  ["app/editor/slash-command-items.ts", 505],
]);

function walk(directory: string, files: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) walk(fullPath, files);
    else if (/\.tsx?$/.test(entry.name)) files.push(fullPath);
  }
  return files;
}

function lineCount(source: string) {
  return source.replace(/\n$/, "").split("\n").length;
}

describe("module size budget", () => {
  test("keeps files at or below 500 lines unless registered with a ceiling", () => {
    const violations: string[] = [];
    const seen = new Set<string>();
    for (const directory of ["app", "server", "shared"]) {
      for (const file of walk(join(root, directory))) {
        const key = relative(root, file).split(sep).join("/");
        const lines = lineCount(readFileSync(file, "utf8"));
        const ceiling = registeredCeilings.get(key);
        if (ceiling !== undefined) seen.add(key);
        if (lines <= budget) {
          if (ceiling !== undefined)
            violations.push(`${key}: ${lines} 行，已低于预算，请从登记上限中删除`);
          continue;
        }
        if (ceiling === undefined) {
          violations.push(`${key}: ${lines} 行，超过 ${budget} 行预算，请按职责拆分`);
        } else if (lines > ceiling) {
          violations.push(
            `${key}: ${lines} 行，超过已登记上限 ${ceiling} 行；请拆分或明确上调预算`,
          );
        }
      }
    }
    for (const key of registeredCeilings.keys()) {
      if (!existsSync(join(root, key)))
        violations.push(`${key}: 登记文件不存在，请从登记上限中删除`);
      else if (!seen.has(key)) violations.push(`${key}: 登记文件未被扫描到`);
    }
    expect(violations).toEqual([]);
  });
});
