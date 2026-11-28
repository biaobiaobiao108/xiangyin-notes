import { auditAccessibility, loginThroughUi } from "./support.mjs";

export const sessionScenario = {
  name: "会话转换与核心无障碍",
  async run({ app, context, page, stage }) {
    stage("打开未登录页面");
    await page.goto(`${app.url}/app`);
    await page.waitForURL(/\/login/);
    await page.getByRole("button", { name: "进入笔记" }).waitFor();
    await auditAccessibility(page, "登录页");

    stage("首次登录");
    await page.getByLabel("用户名").fill(app.username);
    await page.getByLabel("密码", { exact: true }).fill(app.password);
    await page.getByRole("button", { name: "进入笔记" }).click();
    await page.waitForURL(/\/app/);
    await page.getByRole("complementary", { name: "主导航" }).waitFor();
    await auditAccessibility(page, "工作区");

    stage("命令菜单键盘关闭");
    await page.keyboard.press("ControlOrMeta+k");
    const commandDialog = 'dialog[aria-labelledby="command-menu-title"]';
    await page.locator(commandDialog).waitFor();
    await auditAccessibility(page, "命令菜单");
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      (selector) => !document.querySelector(selector)?.hasAttribute("open"),
      commandDialog,
    );

    stage("刷新已登录工作区");
    await page.reload();
    await page.getByRole("complementary", { name: "主导航" }).waitFor();

    stage("退出后重新登录");
    const logout = await context.request.post(`${app.url}/api/auth/logout`);
    if (!logout.ok()) throw new Error(`退出登录失败：${logout.status()} ${await logout.text()}`);
    await page.goto(`${app.url}/app`);
    await page.waitForURL(/\/login/);
    await loginThroughUi(page, app);

    stage("再次刷新已登录工作区");
    await page.reload();
    await page.getByRole("complementary", { name: "主导航" }).waitFor();
  },
};
