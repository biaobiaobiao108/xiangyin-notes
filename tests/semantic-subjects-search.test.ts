import { expect, test } from "bun:test";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { activateStructuredIndex } from "../server/semantic-index-store";
import { indexOneSemanticNote } from "../server/semantic-indexer";
import { semanticConfig, structuredSemanticConfig } from "../server/semantic-config";
import { semanticSearch } from "../server/semantic-search";

test("real single-product titles keep their shortcut citations", async () => {
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/rerank") {
        const { query, texts } = (await request.json()) as { query: string; texts: string[] };
        return Response.json(
          texts.map((text, index) => ({
            index,
            score:
              query.includes("标签页") && text.includes("关闭标签页")
                ? 0.99
                : query.includes("先关闭") && text.includes("关闭窗格")
                  ? 0.99
                  : query.includes("恢复") && text.includes("恢复最近关闭")
                    ? 0.98
                    : 0.1,
          })),
        );
      }
      const body = (await request.json()) as { input: string | string[] };
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        data: texts.map((_, index) => ({ index, embedding: [1, 0] })),
      });
    },
  });
  const database = await openDatabase(":memory:");
  try {
    database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('u', 'u', 'h', 's', 1);
      INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('b', 'u', 'B', 1, 1);`);
    const note = createNote(
      database,
      "u",
      "b",
      "Rex 实用操作手册：Mac、Helix、AI Agent 与远程开发",
      [
        "## 2. 快捷键",
        "",
        "| 快捷键 | 功能 |",
        "| --- | --- |",
        "| ⌘W | 关闭窗格 |",
        "| ⌘⌥W | 关闭标签页 |",
        "| ⌘⇧T | 恢复最近关闭的窗格 |",
      ].join("\n"),
    );
    const env = {
      XIANGYING_EMBEDDING_URL: String(provider.url),
      XIANGYING_EMBEDDING_MODEL: "fixture",
      XIANGYING_SEMANTIC_MODE: "hybrid",
      XIANGYING_RERANK_URL: new URL("/rerank", provider.url).href,
      XIANGYING_RERANK_MIN_SCORE: "0.5",
    };
    const config = structuredSemanticConfig(semanticConfig(env)!);
    const embed = async (input: string | string[]) =>
      (Array.isArray(input) ? input : [input]).map(() => Float32Array.of(1, 0));
    for (;;) {
      if (!(await indexOneSemanticNote(database, config, new Set(), embed))) break;
    }
    expect(activateStructuredIndex(database, config)).toBe(true);

    const tab = await semanticSearch(database, env, "u", {
      query: "Rex 怎么关闭当前标签页，不是窗格",
    });
    expect(tab.notes?.find((entry) => entry.id === note)?.semanticSnippet).toBe("⌘⌥W 关闭标签页");

    const restore = await semanticSearch(database, env, "u", {
      query: "Rex 怎么先关闭当前窗格，再恢复刚关闭的窗格",
    });
    const restored = restore.notes?.find((entry) => entry.id === note);
    expect(restored?.semanticSnippet).toBe("⌘W 关闭窗格");
    expect(
      (restored?.semanticRelatedEvidence ?? []).some((entry) =>
        entry.snippet.includes("⌘⇧T 恢复最近关闭的窗格"),
      ),
    ).toBe(true);
  } finally {
    database.close();
    await provider.stop(true);
  }
});
