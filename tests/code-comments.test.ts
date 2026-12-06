import { expect, test } from "bun:test";
import { maskCodeComments, stripCodeComments } from "../server/code-comments";

test("masks comments without changing offsets or line boundaries", () => {
  const shell = ['echo "准备开始" # 初始化', "bun install"].join("\n");
  const maskedShell = maskCodeComments(shell, "sh");
  expect(maskedShell).toHaveLength(shell.length);
  expect(maskedShell.split("\n")[1]).toBe("bun install");
  expect(maskedShell).not.toContain("初始化");

  const javascript = ["/* 注释", "更多 */", 'console.log("ok")'].join("\n");
  const maskedJavascript = maskCodeComments(javascript, "js");
  expect(maskedJavascript).toHaveLength(javascript.length);
  expect(maskedJavascript.split("\n")[2]).toBe('console.log("ok")');
  expect(maskedJavascript).not.toContain("注释");
});

test("strips shell comments without touching quoted values or parameters", () => {
  const source = [
    'echo "done" # 如何验证导出压缩包',
    'echo "https://example.test/#fragment"',
    "echo ${value#prefix} $# \\#keep",
    "echo foo#bar",
  ].join("\n");
  expect(stripCodeComments(source, "sh")).toBe(
    [
      'echo "done" ',
      'echo "https://example.test/#fragment"',
      "echo ${value#prefix} $# \\#keep",
      "echo foo#bar",
    ].join("\n"),
  );
});

test("strips JavaScript line and block comments outside strings", () => {
  const source = [
    'const url = "https://example.test/#fragment";',
    'console.log("hello"); // 如何验证导出压缩包',
    "/* 如何验证导出压缩包 */",
    "const template = `// not a comment`;",
    "const pattern = /a\\/\\/b/;",
  ].join("\n");
  expect(stripCodeComments(source, "js")).toBe(
    [
      'const url = "https://example.test/#fragment";',
      'console.log("hello"); ',
      " ",
      "const template = `// not a comment`;",
      "const pattern = /a\\/\\/b/;",
    ].join("\n"),
  );
});

test("strips SQL and HTML comments without changing quoted text", () => {
  expect(
    stripCodeComments(
      "SELECT '-- not a comment';\nSELECT 1; -- 注释\n/* block */ SELECT 2;",
      "sql",
    ),
  ).toBe("SELECT '-- not a comment';\nSELECT 1; \n  SELECT 2;");
  expect(stripCodeComments("<div><!-- 注释 --></div>", "html")).toBe("<div> </div>");
});

test("only removes whole-line comments for unknown languages", () => {
  expect(stripCodeComments('# 注释\necho "done" # 行尾注释', undefined)).toBe(
    '\necho "done" # 行尾注释',
  );
});
