import { dirname, resolve } from "node:path";
import { z } from "zod";
import { openDatabase } from "../server/db";
import { createNote } from "../server/routes/note-mutations";
import { projectSemanticSource } from "../server/semantic-chunks";
import { activateStructuredIndex, semanticIndexProgress } from "../server/semantic-index-store";
import { indexOneSemanticNote } from "../server/semantic-indexer";
import { semanticConfig, structuredSemanticConfig } from "../server/semantic-config";
import { semanticSearch } from "../server/semantic-search";
import { normalizeSemanticText } from "../shared/semantic-text";
import { wikiLinkDisplayText } from "../shared/wiki-links";

const label = z.tuple([z.string().trim().min(1).max(80), z.string().min(1)]);
const manifest = z.object({
  sources: z
    .array(
      z.object({
        title: z.string().min(1),
        path: z.string().min(1).optional(),
        body: z.string().min(1).optional(),
        from: z.string().optional(),
        until: z.string().optional(),
        split: z.enum(["tune", "holdout"]),
        cases: z.array(label).min(1),
      }),
    )
    .min(1),
  noAnswer: z.object({
    tune: z.array(z.string().trim().min(1).max(80)),
    holdout: z.array(z.string().trim().min(1).max(80)),
  }),
});

type Case = { query: string; id?: string; quote?: string };

async function evaluate(
  database: Awaited<ReturnType<typeof openDatabase>>,
  env: NodeJS.ProcessEnv,
  cases: Case[],
) {
  const latencies: number[] = [];
  let positive = 0;
  let negative = 0;
  let recalled = 0;
  let reciprocalRank = 0;
  let first = 0;
  let excerpt = 0;
  let anchor = 0;
  let falseAnswer = 0;
  let reranked = 0;
  const misses: number[] = [];
  for (const [index, entry] of cases.entries()) {
    const start = performance.now();
    const result = await semanticSearch(database, env, "eval", { query: entry.query });
    latencies.push(performance.now() - start);
    if (!result.notes || result.incomplete)
      throw new Error(
        `第 ${index + 1} 个查询失败或结果不完整（pending=${result.pending}，failed=${result.failed}，truncated=${result.truncated}，degraded=${result.degraded ?? false}）`,
      );
    if ("reranked" in result && result.reranked) reranked++;
    if (!entry.id || !entry.quote) {
      negative++;
      if (result.notes.some((note) => note.semanticSnippet || note.semanticEvidence?.anchor))
        falseAnswer++;
      continue;
    }
    positive++;
    const best = result.notes[0];
    const expected = entry.quote;
    const rank = result.notes.findIndex((note) => note.id === entry.id) + 1;
    if (rank > 0) {
      recalled++;
      reciprocalRank += 1 / rank;
    }
    if (best?.id === entry.id) {
      first++;
      const matches = (text: string | undefined) => text?.includes(expected);
      if (matches(best.semanticSnippet)) excerpt++;
      if (
        best.semanticEvidence?.anchor?.kind === "text" &&
        matches(best.semanticEvidence.anchor.quote)
      ) {
        anchor++;
        continue;
      }
    }
    misses.push(index + 1);
  }
  latencies.sort((left, right) => left - right);
  return {
    positive,
    negative,
    reranked,
    recallAt10: recalled / positive,
    mrrAt10: reciprocalRank / positive,
    correctTop1: first / positive,
    correctTop1Excerpt: excerpt / positive,
    correctTop1Anchor: anchor / positive,
    falseAnswerRate: negative ? falseAnswer / negative : null,
    p95Ms: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]),
    misses,
  };
}

const [file, split = "holdout", repeat] = process.argv.slice(2);
if (
  !file ||
  (repeat !== undefined && repeat !== "--warm") ||
  (split !== "holdout" && split !== "tune" && split !== "both")
)
  throw new Error("用法：bun run bench:semantic <标注 JSON> [tune|holdout|both] [--warm]");
const directory = dirname(resolve(file));
const { sources, noAnswer } = manifest.parse(await Bun.file(file).json());
const groups: ("tune" | "holdout")[] = split === "both" ? ["tune", "holdout"] : [split];
if (groups.some((group) => !sources.some((source) => source.split === group)))
  throw new Error("缺少指定分组的标注");
const queries = [
  ...sources.flatMap((source) => source.cases.map(([query]) => query)),
  ...noAnswer.tune,
  ...noAnswer.holdout,
];
if (new Set(queries).size !== queries.length) throw new Error("标注包含重复查询");
const env = process.env;
const config = semanticConfig(env);
if (!config) throw new Error("评测需要配置嵌入端点");
const structured = structuredSemanticConfig(config);
const database = await openDatabase(":memory:");
try {
  database.exec(`INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES ('eval', 'eval', 'unused', 'unused', 1);
    INSERT INTO notebooks (id, user_id, name, created_at, updated_at) VALUES ('eval', 'eval', '评测', 1, 1);`);
  const cases: Record<"tune" | "holdout", Case[]> = { tune: [], holdout: [] };
  const invalidQuotes: string[] = [];
  const splits = new Map<string, string>();
  for (const source of sources) {
    if ((source.path === undefined) === (source.body === undefined))
      throw new Error("每条标注需指定 path 或 body 其中之一");
    const path = source.path ? resolve(directory, source.path) : "inline:" + source.body;
    const previous = splits.get(path);
    if (previous && previous !== source.split) throw new Error("同一原文只能属于一个分组");
    splits.set(path, source.split);
    const lines = (source.body ?? (await Bun.file(path).text())).split("\n");
    const from = source.from ? lines.indexOf(source.from) : 0;
    const until = source.until ? lines.indexOf(source.until, from + 1) : lines.length;
    if (from < 0 || until <= from) throw new Error(`找不到原文范围：${source.title}`);
    const body = lines.slice(from, until).join("\n");
    const text = normalizeSemanticText(
      projectSemanticSource(body, (link) => wikiLinkDisplayText(link.label, link.alias), true).text,
    );
    for (const [, quote] of source.cases)
      if (!text.includes(normalizeSemanticText(quote)))
        invalidQuotes.push(`${source.title} / ${quote}`);
    const id = createNote(database, "eval", "eval", source.title, body);
    if (groups.includes(source.split))
      cases[source.split].push(
        ...source.cases.map(([query, quote]) => ({
          query,
          id,
          quote: normalizeSemanticText(quote),
        })),
      );
  }
  if (invalidQuotes.length) throw new Error(`标注引文不在原文中：\n${invalidQuotes.join("\n")}`);
  const indexGeneration = async (
    generation: typeof config,
    table: "semantic_note_chunks" | "semantic_structured_chunks",
  ) => {
    const start = performance.now();
    const deadline = Date.now() + 600_000;
    while (Date.now() < deadline) {
      try {
        if (!(await indexOneSemanticNote(database, generation))) await Bun.sleep(100);
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await Bun.sleep(1000);
        continue;
      }
      const progress = semanticIndexProgress(database, generation.hash, generation.storage);
      const jobs =
        database
          .query<{ count: number }, []>(`SELECT count(*) AS count FROM ${generation.storage.jobs}`)
          .get()?.count ?? 0;
      if (progress.pending === 0 && progress.failed === 0 && jobs === 0) break;
      if (progress.failed > 0)
        throw new Error(`索引失败：${progress.failed} 篇，${progress.total} 篇总计`);
    }
    const finalProgress = semanticIndexProgress(database, generation.hash, generation.storage);
    const finalJobs =
      database
        .query<{ count: number }, []>(`SELECT count(*) AS count FROM ${generation.storage.jobs}`)
        .get()?.count ?? 0;
    if (finalProgress.ready !== finalProgress.total || finalJobs !== 0)
      throw new Error(
        `索引未完成：${finalProgress.ready}/${finalProgress.total} 篇，${finalProgress.pending} 篇待处理，${finalProgress.failed} 篇失败，${finalJobs} 个任务`,
      );
    const row = database
      .query<{ passages: number; vectorBytes: number }, []>(
        `SELECT count(*) AS passages, coalesce(sum(length(embedding) ${table === "semantic_structured_chunks" ? "+ coalesce(length(embedding_q8),0)" : ""}), 0) AS vectorBytes FROM ${table}`,
      )
      .get();
    return { ...row, indexMs: Math.round(performance.now() - start) };
  };
  const legacyIndex = await indexGeneration(config, "semantic_note_chunks");
  const structuredIndex = await indexGeneration(structured, "semantic_structured_chunks");
  if (!activateStructuredIndex(database, structured)) throw new Error("结构化索引没有完成");
  for (const group of groups) {
    const sample = [...cases[group], ...noAnswer[group].map((query) => ({ query }))];
    const legacy = await evaluate(database, { ...env, XIANGYING_SEMANTIC_MODE: "legacy" }, sample);
    const hybridEnv = { ...env, XIANGYING_SEMANTIC_MODE: "hybrid" };
    const hybrid = await evaluate(database, hybridEnv, sample);
    const warm = repeat === "--warm" ? await evaluate(database, hybridEnv, sample) : undefined;
    console.log(
      JSON.stringify({ split: group, legacyIndex, structuredIndex, legacy, hybrid, warm }, null, 2),
    );
  }
} finally {
  database.close();
}
