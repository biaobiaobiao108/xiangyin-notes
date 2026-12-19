import { rm } from "node:fs/promises";
import { resolve } from "node:path";

// --watch 会以哈希文件名写入新产物；不清旧目录会持续堆积过期文件。
await rm(resolve("./dist/dev-client"), { recursive: true, force: true });

const build = Bun.spawn(
  [
    "bun",
    "build",
    "./app/index.html",
    "./app/editor/graph-worker.ts",
    "--outdir",
    "./dist/dev-client",
    "--target",
    "browser",
    "--format",
    "esm",
    "--splitting",
    "--entry-naming=[name].[ext]",
    "--watch",
    "--development",
  ],
  { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
);
process.exitCode = await build.exited;
