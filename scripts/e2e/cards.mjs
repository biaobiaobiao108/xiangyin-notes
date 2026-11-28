import assert from "node:assert/strict";
import { auditAccessibility, createNote, loginThroughUi } from "./support.mjs";

export const cardsScenario = {
  name: "卡片分屏与回收站",
  async run({ app, context, page, stage }) {
    stage("登录并准备分屏笔记");
    await loginThroughUi(page, app);
    const primary = await createNote(context, app, {
      title: "E2E 卡片主笔记",
      contentMarkdown: "主笔记正文",
    });
    await createNote(context, app, {
      title: "E2E 分屏副笔记",
      contentMarkdown: "副笔记正文",
    });

    stage("卡片网格与双栏分屏");
    await page.locator('aside.sidebar button:has-text("全部笔记")').click();
    await page.keyboard.press("Alt+v");
    await page.locator(".app-shell.layout-cards .note-card-grid-panel").waitFor();
    await auditAccessibility(page, "卡片网格");
    await page.locator(`.note-card[data-note-id="${primary.id}"]`).click();
    const splitTrigger = page.getByRole("button", { name: "分屏显示" });
    await splitTrigger.click();
    const splitDialog = '[aria-labelledby="split-note-dialog-title"]';
    await page.locator(splitDialog).waitFor();
    await auditAccessibility(page, "分屏选择对话框");
    await page.keyboard.press("Escape");
    await page.locator(splitDialog).waitFor({ state: "detached" });
    await splitTrigger.click();
    await page.locator(splitDialog).waitFor();
    await page
      .locator(
        '[aria-labelledby="split-note-dialog-title"] [role="option"]:has-text("E2E 分屏副笔记")',
      )
      .click();
    await page.waitForFunction(
      () => document.querySelectorAll('[aria-label="笔记编辑器"]').length === 2,
    );
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('[aria-label="笔记正文"][contenteditable="true"]')).some(
        (element) => element.textContent?.includes("副笔记正文"),
      ),
    );

    stage("返回三栏视图");
    await page.keyboard.press("Escape");
    await page.locator(".app-shell.layout-cards .note-card-grid-panel").waitFor();
    await page.locator(`.note-card[data-note-id="${primary.id}"]`).focus();
    await page.keyboard.press("Alt+v");
    await page.locator(".note-list-panel").waitFor();

    stage("移入回收站与立即恢复");
    await page.locator(`.note-list-panel [data-note-id="${primary.id}"] .note-row`).click();
    const trashSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/notes/${primary.id}` &&
        response.request().method() === "PATCH" &&
        response.status() === 200,
    );
    await page.getByRole("button", { name: "移入回收站" }).click();
    await trashSave;
    await page.locator('aside.sidebar button:has-text("回收站")').click();
    await page.locator(`.note-list-panel [data-note-id="${primary.id}"] .note-row`).click();
    await page.locator(".trashed-banner").waitFor();
    await auditAccessibility(page, "回收站笔记");
    const restoreSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/notes/${primary.id}` &&
        response.request().method() === "PATCH" &&
        response.status() === 200,
    );
    await page.getByRole("button", { name: "立即恢复" }).click();
    assert.equal((await restoreSave).status(), 200);
    await page.locator(".trashed-banner").waitFor({ state: "detached" });
  },
};
