import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

describe("release version", () => {
  test("package.json 版本存在对应的 CHANGELOG 版本条目", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      version: string;
    };
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain(`## ${pkg.version} —`);
  });

  test("CHANGELOG 版本条目按发布顺序排列且不重复", () => {
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    const versions = [...changelog.matchAll(/^## (\d+\.\d+\.\d+) —/gmu)].map((m) => m[1]!);
    expect(new Set(versions).size).toBe(versions.length);
    const descending = [...versions].sort((a, b) => {
      const pa = a.split(".").map(Number);
      const pb = b.split(".").map(Number);
      return pb[0]! - pa[0]! || pb[1]! - pa[1]! || pb[2]! - pa[2]!;
    });
    expect(versions).toEqual(descending);
  });
});
