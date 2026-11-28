import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve("axe-core/axe.min.js"), "utf8");

export const TITLE_SELECTOR = '[aria-label="笔记标题"]';
export const EDITOR_SELECTOR = '[aria-label="笔记正文"][contenteditable="true"]';
export const MEMO_SELECTOR = '[contenteditable="true"][aria-label="新建随记"]';

function expectedConsoleError(text) {
  return text.includes("status of 401 (Unauthorized)");
}

function isFetchCancelledByNavigation(error) {
  const message = error instanceof Error ? error.message : String(error);
  // WebKit 把所有 outgoing-document fetch 取消都上报成 pageerror，即使 Promise
  // 已被业务代码 catch；等上游 WebKit 329152 修复后可以删除这里的兼容。
  return message.includes("/api/") && message.endsWith("due to access control checks.");
}

export async function createScenarioContext(browser, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 900 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  await context.addInitScript({ content: axeSource });
  await context.tracing.start({ screenshots: true, snapshots: true });

  const errors = { page: [], console: [], http: [] };
  const page = await context.newPage();
  let navigationInProgress = false;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      navigationInProgress = true;
    }
  });
  page.on("load", () => {
    navigationInProgress = false;
  });
  page.on("pageerror", (error) => {
    if (navigationInProgress && isFetchCancelledByNavigation(error)) return;
    errors.page.push(String(error));
  });
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource") &&
      !expectedConsoleError(message.text())
    ) {
      errors.console.push(message.text());
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      errors.http.push(`${response.status()} ${response.url()}`);
    }
  });
  return { context, page, errors };
}

export async function loginThroughUi(page, app, { waitForWorkspace = true } = {}) {
  await page.goto(`${app.url}/app`);
  await page.waitForURL(/\/login/);
  await page.getByLabel("用户名").fill(app.username);
  await page.getByLabel("密码", { exact: true }).fill(app.password);
  await page.getByRole("button", { name: "进入笔记" }).click();
  await page.waitForURL(/\/app/);
  if (waitForWorkspace) {
    await page.getByRole("complementary", { name: "主导航" }).waitFor();
  }
}

export async function createInboxNote(page) {
  const createPromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/notes" && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "在收件箱中新建笔记" }).click();
  const response = await createPromise;
  assert.equal(response.status(), 201);
  const note = (await response.json()).note;
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="笔记编辑器"]')?.getAttribute("aria-busy") === "false" &&
      document.activeElement?.getAttribute("aria-label") === "笔记正文",
  );
  return note;
}

export async function createNote(context, app, data) {
  const response = await context.request.post(`${app.url}/api/notes`, { data });
  if (response.status() !== 201) {
    throw new Error(`创建测试笔记失败：${response.status()} ${await response.text()}`);
  }
  return (await response.json()).note;
}

export async function auditAccessibility(page, label) {
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const violations = await page.evaluate(async () => {
    const result = await globalThis.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 5).flatMap((node) => node.target),
    }));
  });
  assert.deepEqual(violations, [], `${label} 存在 axe WCAG 2.2 A/AA 问题`);
}

export function assertNoBrowserErrors(errors) {
  assert.deepEqual(errors.page, [], `Uncaught page errors: ${errors.page.join("; ")}`);
  assert.deepEqual(errors.console, [], `Console errors: ${errors.console.join("; ")}`);
  assert.deepEqual(errors.http, [], `HTTP 5xx responses: ${errors.http.join("; ")}`);
}
