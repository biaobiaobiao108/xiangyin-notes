import { auditAccessibility, createNote, loginThroughUi, TITLE_SELECTOR } from "./support.mjs";

export const mobileScenario = {
  name: "移动端导航与返回栈",
  viewport: { width: 390, height: 844 },
  async run({ app, context, page, stage }) {
    stage("移动端登录并准备笔记");
    await loginThroughUi(page, app, { waitForWorkspace: false });
    await page.locator("#mobile-notebooks-title").waitFor();
    await createNote(context, app, {
      title: "E2E 移动端笔记",
      contentMarkdown: "移动端正文",
    });

    stage("进入列表和编辑器");
    await page.locator('nav[aria-label="笔记分类"] button:has-text("全部笔记")').click();
    await page.locator('.app-shell[data-mobile-page="list"]').waitFor();
    await page.locator('.note-row:has-text("E2E 移动端笔记")').first().click();
    await page.locator('.app-shell[data-mobile-page="editor"]').waitFor();
    await page.waitForFunction(
      ({ selector, expected }) => document.querySelector(selector)?.value === expected,
      { selector: TITLE_SELECTOR, expected: "E2E 移动端笔记" },
    );
    await auditAccessibility(page, "移动端编辑器");

    stage("返回列表并验证浏览器历史");
    await page.locator("button.mobile-editor-back").click();
    await page.locator('.app-shell[data-mobile-page="list"]').waitFor();
    await page.goBack();
    await page.locator('.app-shell[data-mobile-page="home"]').waitFor();
    await page.goForward();
    await page.locator('.app-shell[data-mobile-page="list"]').waitFor();
    await page.goBack();
    await page.locator('.app-shell[data-mobile-page="home"]').waitFor();
    await page.locator("#mobile-notebooks-title").waitFor();
  },
};
