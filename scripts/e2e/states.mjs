import assert from "node:assert/strict";
import { auditAccessibility, loginThroughUi } from "./support.mjs";

const noteListRequest = "**/api/notes?*";

export const statesScenario = {
  name: "空、加载与错误状态",
  async run({ app, page, stage }) {
    stage("登录并检查空状态");
    await loginThroughUi(page, app);
    await page.locator('aside.sidebar button:has-text("回收站")').click();
    await page.getByRole("heading", { name: "回收站是空的" }).waitFor();
    await auditAccessibility(page, "空状态");

    stage("延迟请求检查加载状态");
    let releaseLoading;
    const loadingGate = new Promise((resolve) => {
      releaseLoading = resolve;
    });
    const loadingResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/notes" &&
        new URL(response.url()).searchParams.get("view") === "favorites",
    );
    await page.route(noteListRequest, async (route) => {
      await loadingGate;
      await route.continue();
    });
    await page.locator('aside.sidebar button:has-text("收藏")').click();
    await page
      .locator(".note-list-panel")
      .getByRole("status")
      .filter({ hasText: "正在加载笔记…" })
      .waitFor();
    await auditAccessibility(page, "加载状态");
    releaseLoading();
    assert.equal((await loadingResponse).status(), 200);
    await page.unroute(noteListRequest);

    stage("中断请求检查错误状态");
    await page.route(noteListRequest, (route) => route.abort("failed"));
    await page.locator('aside.sidebar button:has-text("收件箱")').click();
    await page
      .locator(".note-list-panel")
      .getByRole("alert")
      .filter({ hasText: "加载笔记失败" })
      .waitFor();
    await auditAccessibility(page, "错误状态");
    await page.unroute(noteListRequest);
    await page.locator(".note-list-panel").getByRole("button", { name: "重试" }).click();
    await page
      .locator(".note-list-panel")
      .getByRole("alert")
      .filter({ hasText: "加载笔记失败" })
      .waitFor({ state: "detached" });
  },
};
