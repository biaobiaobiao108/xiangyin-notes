import assert from "node:assert/strict";
import { loadPlaywright, startApp } from "./browser-support.mjs";
const minutes = Number(process.argv[2] ?? 0);
assert.ok(Number.isFinite(minutes) && minutes >= 0);
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const app = await startApp();
try {
  const page = await browser.newPage({ serviceWorkers: "block", reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const api = page.request;
  const login = await api.post(app.url + "/api/auth/login", {
    data: { username: app.username, password: app.password },
  });
  assert.ok(login.ok());
  await page.addInitScript(() => {
    const urls = new Set();
    const create = URL.createObjectURL.bind(URL),
      revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      urls.delete(url);
      revoke(url);
    };
    window.activeBlobs = () => urls.size;
  });
  const upload = await api.post(app.url + "/api/assets", {
    multipart: {
      file: {
        name: "sample.png",
        mimeType: "image/png",
        buffer: Buffer.from(await Bun.file("app/icon-192.png").arrayBuffer()),
      },
    },
  });
  assert.ok(upload.ok(), await upload.text());
  const { asset } = await upload.json();
  const ids = [];
  for (const title of ["基准甲", "基准乙"]) {
    const result = await api.post(app.url + "/api/notes", {
      data: {
        title,
        contentMarkdown:
          title +
          "正文\n\n" +
          ("编辑与内存测试。".repeat(40) + "\n\n").repeat(50) +
          (ids.length ? "" : "![示例](" + asset.url + ")\n\n") +
          "~~~js\nconst a = 1;\n~~~",
      },
    });
    assert.ok(result.ok(), await result.text());
    ids.push((await result.json()).note.id);
  }
  await page.goto(app.url + "/app?note=" + ids[0]);
  const editor = page.locator('[aria-label="笔记正文"][contenteditable="true"]');
  await editor.waitFor();
  const initialImage = editor.locator("img.note-image").first();
  await initialImage.waitFor({ state: "attached" });
  assert.equal(await initialImage.getAttribute("loading"), "eager");
  await initialImage.evaluate((image) => image.decode());
  const sessionRequests = await page.evaluate(
    () =>
      performance.getEntriesByName(
        new URL("/api/bootstrap?session=1", location.href).href,
        "resource",
      ).length,
  );
  assert.equal(sessionRequests, 1);
  const client = await page.context().newCDPSession(page);
  async function memory(stage) {
    await client.send("HeapProfiler.collectGarbage");
    const { usedSize } = await client.send("Runtime.getHeapUsage");
    const counters = await client.send("Memory.getDOMCounters");
    console.log({
      stage,
      heapMB: +(usedSize / 1048576).toFixed(2),
      ...counters,
      workers: page.workers().length,
    });
  }
  if (minutes) {
    await editor.locator("p").first().click();
    await page.keyboard.press("Home");
    const start = performance.now();
    let typed = 0;
    while (performance.now() - start < minutes * 60000) {
      await page.keyboard.insertText("测");
      typed++;
      if (typed % 300 === 1) await memory("input " + typed);
      await page.waitForTimeout(1000);
    }
    const first = await editor.locator("p").first().innerText();
    assert.equal(first.match(/测/g)?.length, typed);
    await page.waitForFunction(
      async ({ url, first }) => {
        const saved = await fetch(url);
        return saved.ok && (await saved.json()).note.contentMarkdown.includes(first);
      },
      { url: "/api/notes/" + ids[0], first },
      { polling: 500, timeout: 10000 },
    );
    await memory("saved " + typed);
  } else {
    for (let i = 1; i <= 100; i++) {
      const title = i % 2 ? "基准乙" : "基准甲";
      await page
        .locator(".note-row-title-text")
        .filter({ hasText: title })
        .click({ timeout: 4000 });
      await editor
        .locator("p")
        .first()
        .filter({ hasText: title + "正文" })
        .waitFor({ timeout: 4000 });
      if (i % 20 === 0) {
        await page.waitForTimeout(500);
        await memory("switch " + i);
      }
    }
    const code = editor.locator("pre code").first();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(ids[0]),
    );
    await code.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" //中文");
    await page.context().grantPermissions(["clipboard-write", "clipboard-read"]);
    await editor.locator("pre").first().hover();
    await editor.locator("button.code-block-copy-button").first().click();
    await page.getByRole("button", { name: "代码已复制" }).waitFor({ timeout: 3000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "const a = 1; //中文");
    assert.equal((await saved).status(), 200);
    const updated = await api.get(app.url + "/api/notes/" + ids[0]);
    assert.ok((await updated.json()).note.contentMarkdown.includes("const a = 1; //中文"));
    const image = editor.locator("img.note-image").first();
    const initial = await page.evaluate(() => window.activeBlobs());
    for (let i = 0; i < 30; i++) {
      await image.dispatchEvent("contextmenu", { button: 2, clientX: 700, clientY: 300 });
      await page.getByText("展开显示", { exact: true }).click({ timeout: 4000 });
      const close = page.getByRole("button", { name: "关闭图片预览" });
      await close.click({ timeout: 4000 });
      await close.waitFor({ state: "hidden" });
    }
    await memory("images closed");
    assert.equal(await page.evaluate(() => window.activeBlobs()), initial);
    let workerUrl = "";
    page.on("worker", (worker) => {
      if (worker.url().includes("graph-worker")) workerUrl = worker.url();
    });
    const open = page.getByRole("button", { name: /^关系图谱/ }).first();
    const close = page.getByRole("button", { name: "关闭关系图谱" });
    for (let i = 0; i < 30; i++) {
      await open.click({ timeout: 5000 });
      if (i === 0) await page.locator(".note-graph canvas").waitFor({ timeout: 5000 });
      await close.click({ timeout: 5000 });
      await close.waitFor({ state: "hidden" });
    }
    await page.waitForTimeout(1000);
    await memory("graph closed");
    assert.equal(page.workers().length, 0);
    assert.ok(workerUrl);
    for (const size of [100, 500, 1000, 2000]) {
      const elapsed = await page.evaluate(
        async ({ workerUrl, size }) => {
          const worker = new Worker(workerUrl, { type: "module" });
          let timer;
          try {
            const ids = Array.from({ length: size }, (_, i) => String(i));
            const edges = ids.slice(1).map((_, i) => [Math.floor(i / 3), i + 1]);
            const start = performance.now();
            const frame = await new Promise((resolve, reject) => {
              timer = setTimeout(() => reject(new Error("图谱布局超时")), 30000);
              worker.onerror = (e) => reject(new Error(e.message));
              worker.onmessage = (e) => resolve(e.data);
              worker.postMessage({ type: "layout", ids, edges, anchor: 0, reduced: true });
            });
            if (
              !frame.done ||
              frame.positions.length !== size * 2 ||
              !frame.positions.every(Number.isFinite)
            )
              throw new Error("图谱布局结果无效");
            return Math.round(performance.now() - start);
          } finally {
            clearTimeout(timer);
            worker.terminate();
          }
        },
        { workerUrl, size },
      );
      console.log({ size, layoutMs: elapsed });
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await app.close();
}
