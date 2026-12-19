import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const root = join(import.meta.dir, "..");
const BUSINESS_DOMAINS = ["app/workspace", "app/editor", "app/memos", "app/image-export"];

function walk(directory: string, files: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) walk(fullPath, files);
    else if (/\.tsx?$/.test(entry.name)) files.push(fullPath);
  }
  return files;
}

function posix(path: string) {
  return relative(root, path).split(sep).join("/");
}

function isUnder(path: string, prefix: string) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function specifiers(source: string) {
  const values: string[] = [];
  const pattern =
    /(?:\bfrom\s*|\bimport\s+|\bexport\s+[^"']*?\bfrom\s*|\bimport\s*\(\s*)["']([^"']+)["']/gu;
  for (const match of source.matchAll(pattern)) values.push(match[1]!);
  return values;
}

describe("import boundaries", () => {
  test("keeps app, server and shared domains independent", () => {
    const violations: string[] = [];
    const files = ["app", "server", "shared"].flatMap((directory) => walk(join(root, directory)));
    for (const file of files) {
      const sourcePath = posix(file);
      const targets = specifiers(readFileSync(file, "utf8")).map((specifier) =>
        specifier.startsWith(".")
          ? posix(resolve(join(root, ...sourcePath.split("/").slice(0, -1)), specifier))
          : specifier,
      );
      const record = (rule: string, specifier: string) =>
        violations.push(`${sourcePath}: ${specifier} (${rule})`);
      const check = (rule: string, predicate: (target: string) => boolean) => {
        for (const target of targets) {
          if (predicate(target)) record(rule, target);
        }
      };

      if (sourcePath.startsWith("app/")) check("前端不得依赖服务端", (t) => isUnder(t, "server"));
      if (sourcePath === "app/editor.tsx" || isUnder(sourcePath, "app/editor"))
        check("编辑器不得依赖工作区", (t) => isUnder(t, "app/workspace"));
      if (sourcePath === "app/workspace.tsx" || isUnder(sourcePath, "app/workspace"))
        check("工作区不得依赖编辑器", (t) => isUnder(t, "app/editor"));
      if (isUnder(sourcePath, "app/memos"))
        check("随记不得依赖工作区", (t) => isUnder(t, "app/workspace"));
      if (isUnder(sourcePath, "app/core"))
        check("core 不得依赖具体业务域", (t) => BUSINESS_DOMAINS.some((d) => isUnder(t, d)));
      if (isUnder(sourcePath, "app/services")) {
        check(
          "服务层不得依赖具体业务域或服务端",
          (t) => BUSINESS_DOMAINS.some((d) => isUnder(t, d)) || isUnder(t, "server"),
        );
        check(
          "服务层不得依赖 React 或界面组件",
          (t) =>
            t === "react" ||
            t.startsWith("react/") ||
            t === "react-dom" ||
            t.startsWith("react-dom/") ||
            t === "lucide-react",
        );
      }
      if (isUnder(sourcePath, "app/ui"))
        check("通用 UI 不得依赖业务域、core 或服务层", (t) =>
          [...BUSINESS_DOMAINS, "app/core", "app/services"].some((d) => isUnder(t, d)),
        );
      if (sourcePath.startsWith("shared/"))
        check("shared 不得依赖 app 或 server", (t) => isUnder(t, "app") || isUnder(t, "server"));
      if (sourcePath.startsWith("server/")) check("服务端不得依赖前端", (t) => isUnder(t, "app"));
    }
    expect(violations).toEqual([]);
  });
});
