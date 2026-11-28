import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadPlaywright, startApp } from "./browser-support.mjs";
import { cardsScenario } from "./e2e/cards.mjs";
import { editorScenario } from "./e2e/editor.mjs";
import { libraryScenario } from "./e2e/library.mjs";
import { mobileScenario } from "./e2e/mobile.mjs";
import { sessionScenario } from "./e2e/session.mjs";
import { statesScenario } from "./e2e/states.mjs";
import { assertNoBrowserErrors, createScenarioContext } from "./e2e/support.mjs";

const playwright = await loadPlaywright();
const browserEngine = (process.env.BROWSER_ENGINE ?? "chromium").trim().toLowerCase();
const browserType =
  browserEngine === "chromium" || browserEngine === "webkit" ? playwright[browserEngine] : null;
if (!browserType || typeof browserType.launch !== "function") {
  throw new Error(`不支持的 BROWSER_ENGINE: ${browserEngine}（仅支持 chromium / webkit）`);
}

const scenarios = [
  sessionScenario,
  statesScenario,
  editorScenario,
  libraryScenario,
  cardsScenario,
  mobileScenario,
];
const app = await startApp({ clientRoot: resolve(process.argv[2] ?? "dist/client") });
const browserChannel = process.env.BROWSER_CHANNEL?.trim();
const browser = await browserType.launch(browserChannel ? { channel: browserChannel } : {});
const artifactRoot = resolve("test-results/e2e", browserEngine);
const failures = [];

try {
  for (const [index, scenario] of scenarios.entries()) {
    const { context, page, errors } = await createScenarioContext(browser, {
      viewport: scenario.viewport,
    });
    let stage = "初始化";
    const reportStage = (next) => {
      stage = next;
    };
    try {
      await scenario.run({ app, context, page, stage: reportStage });
      assertNoBrowserErrors(errors);
      await context.tracing.stop();
      console.log(`E2E ${browserEngine}: ${scenario.name} 通过`);
    } catch (error) {
      const prefix = join(artifactRoot, `${index + 1}-${browserEngine}`);
      await mkdir(artifactRoot, { recursive: true });
      await page.screenshot({ path: `${prefix}.png`, fullPage: true }).catch(() => undefined);
      await context.tracing.stop({ path: `${prefix}-trace.zip` }).catch(() => undefined);
      const failure = new Error(`E2E ${browserEngine} 阶段「${stage}」失败：${scenario.name}`, {
        cause: error,
      });
      failures.push(failure);
      console.error(failure);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  await app.close();
}

if (failures.length) {
  throw new AggregateError(failures, `${failures.length} 个浏览器 E2E 场景失败`);
}
console.log(
  `Browser E2E (${browserEngine}) passed (${scenarios.length} isolated scenarios, 0 errors).`,
);
