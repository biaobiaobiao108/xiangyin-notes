import assert from "node:assert/strict";
import {
  auditAccessibility,
  createNote,
  EDITOR_SELECTOR,
  loginThroughUi,
  MEMO_SELECTOR,
  TITLE_SELECTOR,
} from "./support.mjs";

export const libraryScenario = {
  name: "搜索、随记、看板与任务",
  async run({ app, context, page, stage }) {
    stage("登录并准备搜索数据");
    await loginThroughUi(page, app);
    await createNote(context, app, {
      title: "E2E 搜索笔记",
      contentMarkdown: "远端已更新的正文内容",
    });

    stage("全局搜索定位");
    const searchInput = page.locator('aside.sidebar input[aria-label="全局搜索笔记或标签"]');
    await searchInput.fill("远端已更新的正文内容");
    await searchInput.press("Enter");
    await page.locator(".note-row", { hasText: "E2E 搜索笔记" }).waitFor();
    await page.getByRole("button", { name: "清空搜索" }).click();

    stage("随记发布与标签筛选");
    await page.getByRole("button", { name: "随记" }).click();
    const memoComposer = page.locator(MEMO_SELECTOR);
    await memoComposer.waitFor();
    await memoComposer.click();
    await page.keyboard.insertText("随记验证条目 #随记测试");
    const memoCreate = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/memos" && response.request().method() === "POST",
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    assert.equal((await memoCreate).status(), 201);
    await page.getByText("随记验证条目").waitFor();
    await page.locator('.memo-tag-section [data-tag="随记测试"]').click();
    await page.getByText("随记验证条目").waitFor();
    await auditAccessibility(page, "随记页面");

    stage("看板新建卡片与跨列拖拽");
    await page.getByRole("button", { name: "看板" }).click();
    await page.getByRole("region", { name: "看板视图" }).waitFor();
    const kanbanCreate = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/notes" && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "在收集箱新建笔记" }).click();
    const kanbanCreateResponse = await kanbanCreate;
    assert.equal(kanbanCreateResponse.status(), 201);
    const kanbanNoteId = (await kanbanCreateResponse.json()).note.id;
    const sourceCard = page.locator(`[data-kanban-note-id="${kanbanNoteId}"]`);
    const doingColumn = page.locator('[data-kanban-status="doing"]');
    await sourceCard.waitFor();
    const moveCard = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/kanban/cards/${kanbanNoteId}` &&
        response.request().method() === "PATCH",
    );
    await sourceCard.dragTo(doingColumn);
    assert.equal((await moveCard).status(), 200);
    await doingColumn.locator(`[data-kanban-note-id="${kanbanNoteId}"]`).waitFor();
    await auditAccessibility(page, "看板页面");

    const addExistingTrigger = page.getByRole("button", { name: "添加现有笔记到收集箱" });
    await addExistingTrigger.click();
    const addExistingDialog = '[role="dialog"][aria-labelledby="kanban-add-note-title"]';
    await page.locator(addExistingDialog).waitFor();
    await auditAccessibility(page, "看板添加笔记弹窗");
    await page.keyboard.press("Escape");
    await page.locator(addExistingDialog).waitFor({ state: "detached" });

    stage("任务面板勾选与编辑器联动");
    await createNote(context, app, {
      title: "E2E 任务测试笔记",
      contentMarkdown: "- [ ] E2E 任务联动验证\n",
    });
    await page.locator('aside.sidebar button:has-text("全部笔记")').click();
    const tasksLoad = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/tasks" && response.request().method() === "GET",
    );
    await page.locator('aside.sidebar button:has-text("任务")').click();
    assert.equal((await tasksLoad).status(), 200);
    await page.getByRole("checkbox", { name: "标记为已完成：E2E 任务联动验证" }).waitFor();
    await auditAccessibility(page, "任务页面");
    const taskCompleteSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/tasks/toggle" &&
        response.request().method() === "POST" &&
        response.status() === 200,
    );
    await page.getByRole("checkbox", { name: "标记为已完成：E2E 任务联动验证" }).click();
    await taskCompleteSave;
    const doneTasksLoad = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/tasks" && response.request().method() === "GET",
    );
    await page.getByRole("button", { name: "筛选任务状态" }).click();
    await page
      .locator('#tasks-status-filter-menu [role="menuitemradio"]:has-text("已完成")')
      .click();
    assert.equal((await doneTasksLoad).status(), 200);
    await page.getByRole("checkbox", { name: "标记为未完成：E2E 任务联动验证" }).waitFor();
    await page
      .getByRole("button", { name: "打开笔记 E2E 任务测试笔记 并定位任务：E2E 任务联动验证" })
      .click();
    await page.waitForFunction(
      ({ selector, expected }) => document.querySelector(selector)?.value === expected,
      { selector: TITLE_SELECTOR, expected: "E2E 任务测试笔记" },
    );
    assert.equal(
      await page.locator(EDITOR_SELECTOR).locator('input[type="checkbox"]').first().isChecked(),
      true,
    );
  },
};
