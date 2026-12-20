import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = join(import.meta.dir, "..");
// .tsx 以 JSX 为主，行数含大量标记，阈值高于纯逻辑 .ts。
const TS_BUDGET = 500;
const TSX_BUDGET = 700;

// 拆分候选：职责混杂、已确认拆分点，登记上限只许缩小，缩小到预算内即从表中删除。
const candidates = new Map<string, number>([
  ["app/editor.tsx", 977],
  ["app/services/note-save-engine.ts", 703],
  ["server/routes/auth.ts", 517],
]);

// 豁免项：单个算法或单个组件整体，拆开只会增加跨文件传参。登记时须写明理由，
// 文件降至预算内或职责变化后从表中删除。
const exempt = new Map<string, string>([
  ["app/workspace/workspace-layout.tsx", "单组件布局装配"],
  ["app/editor/table-edge-controls.tsx", "单算法：表格列宽拖拽"],
  ["server/schema-migrations.ts", "迁移字面量数组，顺序即审计线索"],
  ["app/editor/block-drag-commands.ts", "单子域：块定位与移动，共享 BlockTarget"],
  ["app/editor/graph-canvas.ts", "单算法：画布渲染循环"],
  ["app/editor/block-drag-session.ts", "单算法：一次拖拽会话"],
  ["server/semantic-evidence.ts", "单算法：证据片段选择"],
  ["app/editor-search.ts", "匹配收集与高亮状态共享同一状态类型"],
  ["server/semantic-search-evidence.ts", "单算法：结构化证据选择"],
  ["server/routes/note-backlinks.ts", "单路由：反链与提及"],
  ["server/semantic-index-store.ts", "单子域：向量索引存储"],
  ["server/routes/library-export.ts", "单路由：库导出"],
  ["app/editor/slash-command-items.ts", "数据表：斜杠命令目录与导航纯函数"],
]);

function budgetFor(path: string) {
  return path.endsWith(".tsx") ? TSX_BUDGET : TS_BUDGET;
}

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
  test("keeps files within budget unless registered as a split candidate or exempt", () => {
    const violations: string[] = [];
    const seenCandidates = new Set<string>();
    const seenExempt = new Set<string>();
    for (const directory of ["app", "server", "shared"]) {
      for (const file of walk(join(root, directory))) {
        const key = relative(root, file).split(sep).join("/");
        const lines = lineCount(readFileSync(file, "utf8"));
        const budget = budgetFor(key);
        const ceiling = candidates.get(key);
        if (ceiling !== undefined) {
          seenCandidates.add(key);
          if (lines <= budget)
            violations.push(`${key}: ${lines} 行已低于 ${budget} 行预算，请从拆分候选中删除`);
          else if (lines > ceiling)
            violations.push(
              `${key}: ${lines} 行，超过已登记上限 ${ceiling} 行；请按候选拆分点拆分`,
            );
          continue;
        }
        if (exempt.has(key)) {
          seenExempt.add(key);
          if (lines <= budget)
            violations.push(`${key}: ${lines} 行已低于 ${budget} 行预算，请从豁免表中删除`);
          continue;
        }
        if (lines > budget)
          violations.push(`${key}: ${lines} 行，超过 ${budget} 行预算，请按职责拆分或登记评审`);
      }
    }
    for (const key of candidates.keys()) {
      if (!existsSync(join(root, key)))
        violations.push(`${key}: 登记文件不存在，请从拆分候选中删除`);
      else if (!seenCandidates.has(key)) violations.push(`${key}: 登记文件未被扫描到`);
    }
    for (const [key, reason] of exempt) {
      if (!reason.trim()) violations.push(`${key}: 豁免登记缺少理由`);
      if (!existsSync(join(root, key))) violations.push(`${key}: 登记文件不存在，请从豁免表中删除`);
      else if (!seenExempt.has(key)) violations.push(`${key}: 登记文件未被扫描到`);
    }
    expect(violations).toEqual([]);
  });
});
