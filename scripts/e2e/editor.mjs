import assert from "node:assert/strict";
import {
  auditAccessibility,
  createInboxNote,
  EDITOR_SELECTOR,
  loginThroughUi,
  TITLE_SELECTOR,
} from "./support.mjs";

export const editorScenario = {
  name: "编辑、离线恢复与版本冲突",
  async run({ app, context, page, stage }) {
    stage("登录并创建笔记");
    await loginThroughUi(page, app);
    const created = await createInboxNote(page);
    const titleField = page.locator(TITLE_SELECTOR);
    const editor = page.locator(EDITOR_SELECTOR);

    stage("中文输入法组合编辑与自动保存");
    await titleField.fill("E2E 端到端测试笔记");
    await editor.click();
    await editor.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      element.dispatchEvent(
        new CompositionEvent("compositionupdate", { bubbles: true, data: "zhongwen" }),
      );
      element.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "中文" }),
      );
    });
    const savePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/notes/${created.id}` &&
        response.request().method() === "PATCH" &&
        response.status() === 200 &&
        (response.request().postDataJSON()?.contentMarkdown ?? "").includes("输入法保存验证"),
    );
    await page.keyboard.insertText("输入法保存验证 #端到端");
    await savePromise;
    await auditAccessibility(page, "笔记编辑器");

    stage("刷新后验证持久化");
    await page.goto(`${app.url}/app?note=${created.id}`);
    await page.waitForFunction(
      ({ selector, expected }) => document.querySelector(selector)?.value === expected,
      { selector: TITLE_SELECTOR, expected: "E2E 端到端测试笔记" },
    );
    await page.waitForFunction(
      ({ selector }) => document.querySelector(selector)?.textContent?.includes("输入法保存验证"),
      { selector: EDITOR_SELECTOR },
    );

    stage("离线草稿恢复与重新同步");
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.locator(".toast--offline").waitFor();
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" 离线草稿内容");
    await page.getByRole("button", { name: "重试保存" }).waitFor();
    await auditAccessibility(page, "离线保存状态");
    const recoverySave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/notes/${created.id}` &&
        response.request().method() === "PATCH" &&
        response.status() === 200,
    );
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    assert.equal((await recoverySave).status(), 200);
    await page.locator(".toast--offline").waitFor({ state: "detached" });

    stage("版本冲突检测与确认重载");
    const latestResponse = await context.request.get(`${app.url}/api/notes/${created.id}`);
    assert.equal(latestResponse.status(), 200);
    const latestNote = (await latestResponse.json()).note;
    await editor.click();
    const conflictSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/notes/${created.id}` &&
        response.request().method() === "PATCH" &&
        response.status() === 409,
    );
    await page.keyboard.insertText(" 本地冲突内容");
    const remoteUpdate = await context.request.patch(`${app.url}/api/notes/${created.id}`, {
      data: {
        version: latestNote.version,
        contentMarkdown: "远端已更新的正文内容",
      },
    });
    assert.equal(remoteUpdate.status(), 200);
    assert.equal((await conflictSave).status(), 409);
    const conflictTrigger = page.getByRole("button", { name: "重新载入最新版本" });
    await conflictTrigger.click();
    const conflictDialog = 'dialog[aria-labelledby="confirm-dialog-title"]';
    await page.locator(conflictDialog).waitFor();
    await auditAccessibility(page, "版本冲突确认框");
    await page.keyboard.press("Escape");
    await page.locator(conflictDialog).waitFor({ state: "detached" });
    await conflictTrigger.click();
    await page.locator(conflictDialog).waitFor();
    const reloadNoteResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/notes/${created.id}` &&
        response.request().method() === "GET" &&
        response.status() === 200,
    );
    await page.getByRole("button", { name: "重新载入", exact: true }).click();
    assert.equal((await reloadNoteResponse).status(), 200);
    await page.waitForFunction(
      ({ selector }) =>
        document.querySelector(selector)?.textContent?.includes("远端已更新的正文内容"),
      { selector: EDITOR_SELECTOR },
    );
  },
};
