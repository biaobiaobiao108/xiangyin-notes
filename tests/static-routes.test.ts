import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type SqliteDatabase } from "../server/db";
import { handleRequest } from "../server/index";

let database: SqliteDatabase;
let clientRoot: string;

beforeEach(async () => {
  database = await openDatabase(":memory:");
  clientRoot = await mkdtemp(join(tmpdir(), "xiangying-static-routes-"));
  await Bun.write(join(clientRoot, "index.html"), "<html><body>app</body></html>");
});

afterEach(async () => {
  database.close();
  await rm(clientRoot, { recursive: true, force: true });
});

for (const pathname of ["/app", "/app/", "/login", "/login/"]) {
  test(`serves the SPA shell at ${pathname}`, async () => {
    const response = await handleRequest(new Request(`http://xiangying.test${pathname}`), {
      database,
      clientRoot,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("app");
  });
}

test("still rejects unknown extensionless routes", async () => {
  const response = await handleRequest(new Request("http://xiangying.test/unknown/"), {
    database,
    clientRoot,
  });
  expect(response.status).toBe(404);
});

test("does not cache a missing production static file", async () => {
  const requestStatic = () =>
    handleRequest(new Request("http://xiangying.test/later.js"), {
      database,
      clientRoot,
      environment: { NODE_ENV: "production" },
    });

  expect((await requestStatic()).status).toBe(404);
  await Bun.write(join(clientRoot, "later.js"), "console.log('later');");

  const response = await requestStatic();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("later");
});

test("bounds the production static file cache", async () => {
  const environment = { NODE_ENV: "production" };
  const requestStatic = (file: string) =>
    handleRequest(new Request(`http://xiangying.test/${file}`), {
      database,
      clientRoot,
      environment,
    });
  const victim = "cache-victim.js";
  await Bun.write(join(clientRoot, victim), "old");
  const initial = await requestStatic(victim);
  await initial.text();
  const initialEtag = initial.headers.get("ETag");

  await Bun.write(join(clientRoot, victim), "new content that changes the file size");
  for (let index = 0; index < 513; index += 1) {
    const file = `uncached-${index}.js`;
    await Bun.write(join(clientRoot, file), `export const value = ${index};`);
    const response = await requestStatic(file);
    await response.text();
    expect(response.status).toBe(200);
  }

  const refreshed = await requestStatic(victim);
  await refreshed.text();
  expect(refreshed.headers.get("ETag")).not.toBe(initialEtag);
});
