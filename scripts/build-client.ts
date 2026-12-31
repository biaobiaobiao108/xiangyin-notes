import { rm } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";

await rm(resolve("./dist/client"), { recursive: true, force: true });

const graphWorker = await Bun.build({
  entrypoints: ["./app/editor/graph-worker.ts"],
  outdir: "./dist/client",
  target: "browser",
  format: "esm",
  minify: true,
  naming: "[name]-[hash].[ext]",
});
if (!graphWorker.success) throw new AggregateError(graphWorker.logs, "Graph worker build failed");
const clientBuild = await Bun.build({
  entrypoints: ["./app/index.html"],
  outdir: "./dist/client",
  target: "browser",
  format: "esm",
  splitting: true,
  minify: true,
  define: {
    GRAPH_WORKER_URL: JSON.stringify("/" + basename(graphWorker.outputs[0].path)),
    "process.env.NODE_ENV": '"production"',
  },
});
if (!clientBuild.success) throw new AggregateError(clientBuild.logs, "Client build failed");

await Bun.write("./dist/client/pele-license.txt", Bun.file("./node_modules/pele/LICENSE"));

const indexPath = "./dist/client/index.html";
let indexHtml = await Bun.file(indexPath).text();
indexHtml = indexHtml
  .replace(/href="[^"]*manifest(?:-[^"]+)?\.webmanifest"/, 'href="/manifest.webmanifest"')
  .replace(
    /(<link\b[^>]*\brel="apple-touch-icon"[^>]*\bhref=")[^"]*(")/,
    "$1/apple-touch-icon.png?v=rounded-1$2",
  );
await Bun.write(indexPath, indexHtml);

for (const file of [
  "manifest.webmanifest",
  "favicon.png",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "icon-maskable-1024.png",
  "apple-touch-icon.png",
  "sw.js",
]) {
  await Bun.write(`./dist/client/${file}`, Bun.file(`./app/${file}`));
}

const clientRoot = resolve("./dist/client");
for await (const generatedFile of new Bun.Glob("icon-192-*.png").scan({
  cwd: clientRoot,
  onlyFiles: true,
})) {
  await rm(resolve(clientRoot, generatedFile), { force: true });
}
for await (const generatedFile of new Bun.Glob("apple-touch-icon-*.png").scan({
  cwd: clientRoot,
  onlyFiles: true,
})) {
  await rm(resolve(clientRoot, generatedFile), { force: true });
}
for await (const generatedFile of new Bun.Glob("manifest-*.webmanifest").scan({
  cwd: clientRoot,
  onlyFiles: true,
})) {
  await rm(resolve(clientRoot, generatedFile), { force: true });
}

for await (const file of new Bun.Glob("**/*").scan({ cwd: clientRoot, onlyFiles: true })) {
  if (!/\.(?:css|html|js|json|webmanifest)$/u.test(file)) continue;
  const sourcePath = resolve(clientRoot, file);
  const source = new Uint8Array(await Bun.file(sourcePath).arrayBuffer());
  await Bun.write(`${sourcePath}.gz`, Bun.gzipSync(source));
  await Bun.write(
    `${sourcePath}.br`,
    brotliCompressSync(source, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      },
    }),
  );
}

export {};
