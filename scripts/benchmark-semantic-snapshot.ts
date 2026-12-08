import { Database } from "bun:sqlite";
import { copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { applyMigrations } from "../server/db";
import { semanticConfig, structuredSemanticConfig } from "../server/semantic-config";
import { semanticSearch, type StructuredSearchTrace } from "../server/semantic-search";

const targetSchema = z.object({
  title: z.string().trim().min(1),
  quote: z.string().trim().min(1).optional(),
});
const caseSchema = z.object({
  query: z.string().trim().min(1).max(80),
  targets: z.array(targetSchema),
});
const manifest = z.object({
  userId: z.string().trim().min(1).optional(),
  tune: z.array(caseSchema),
  holdout: z.array(caseSchema).min(1),
});
const resultSchema = z.object({
  notes: z.array(
    z.object({
      id: z.string(),
      semanticSnippet: z.string().optional(),
      semanticEvidence: z
        .object({
          anchor: z.object({ kind: z.string(), quote: z.string().optional() }).optional(),
        })
        .optional(),
    }),
  ),
  incomplete: z.literal(false),
});
const requestSchema = z.object({
  input: z.union([z.string(), z.array(z.string())]).optional(),
  query: z.string().optional(),
  texts: z.array(z.string()).optional(),
  documents: z.array(z.string()).optional(),
});

type Search = (...args: Parameters<typeof semanticSearch>) => Promise<unknown>;
type Cases = Record<
  "tune" | "holdout",
  Array<{ query: string; targets: Map<string, string | undefined> }>
>;

function resolveCases(database: Database, input: z.infer<typeof manifest>) {
  const users = database.query<{ id: string }, []>("SELECT id FROM users LIMIT 2").all();
  const userId = input.userId ?? (users.length === 1 ? users[0]?.id : undefined);
  if (!userId || !database.query("SELECT 1 FROM users WHERE id = ?").get(userId))
    throw new Error("标注需要指定快照内的 userId");
  const note = database.query<{ id: string }, [string, string]>(
    "SELECT id FROM notes WHERE user_id = ? AND title = ? AND deleted_at IS NULL LIMIT 2",
  );
  const cases: Cases = { tune: [], holdout: [] };
  const queries = new Set<string>();
  const sources = new Map<string, string>();
  for (const split of ["tune", "holdout"] as const) {
    for (const entry of input[split]) {
      if (queries.has(entry.query)) throw new Error("评测包含重复查询");
      queries.add(entry.query);
      const targets = new Map<string, string | undefined>();
      for (const { title, quote } of entry.targets) {
        const matches = note.all(userId, title);
        if (matches.length !== 1) throw new Error(`快照内找不到唯一标注笔记：${title}`);
        const id = matches[0]!.id;
        if (sources.has(id) && sources.get(id) !== split)
          throw new Error(`同一笔记只能出现在一个分组：${title}`);
        sources.set(id, split);
        targets.set(id, quote);
      }
      cases[split].push({ query: entry.query, targets });
    }
  }
  return { userId, cases };
}

function verifyIndex(database: Database, env: NodeJS.ProcessEnv, userId: string) {
  const config = semanticConfig(env);
  if (!config) throw new Error("评测需要配置原快照的嵌入端点");
  const { hash } = structuredSemanticConfig(config);
  if (
    !database
      .query("SELECT 1 FROM app_metadata WHERE key = 'semantic-structured-active' AND value = ?")
      .get(hash)
  )
    throw new Error("快照的结构化索引未启用，或嵌入配置与快照不同");
  if (
    database
      .query(
        `
    SELECT 1 FROM notes n LEFT JOIN semantic_structured_index i
      ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
    WHERE n.user_id = ? AND n.deleted_at IS NULL AND i.note_id IS NULL LIMIT 1
  `,
      )
      .get(hash, userId)
  )
    throw new Error("快照仍有待索引笔记");
  const hasher = new Bun.CryptoHasher("sha256");
  const rows = database.query<
    {
      id: number;
      embedding: Uint8Array;
      embedding_q8: Uint8Array | null;
      embedding_inv_norm: number | null;
    },
    []
  >(`
    SELECT id, embedding, embedding_q8, embedding_inv_norm
    FROM semantic_structured_chunks ORDER BY id
  `);
  for (const row of rows.iterate()) {
    hasher.update(
      JSON.stringify([
        row.id,
        row.embedding.byteLength,
        row.embedding_q8?.byteLength,
        row.embedding_inv_norm,
      ]),
    );
    hasher.update(row.embedding);
    if (row.embedding_q8) hasher.update(row.embedding_q8);
  }
  return hasher.digest("hex");
}

async function baselineSearch(directory: string, ref: string): Promise<Search> {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const git = Bun.spawnSync(
    ["git", "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    { cwd: root },
  );
  if (git.exitCode !== 0) throw new Error("基线必须是本地可解析的 Git 提交");
  const archive = Bun.spawn(["git", "archive", git.stdout.toString().trim(), "server", "shared"], {
    cwd: root,
    stdout: "pipe",
  });
  const extract = Bun.spawn(["tar", "-xf", "-", "-C", directory], { stdin: archive.stdout });
  if ((await Promise.all([archive.exited, extract.exited])).some((exit) => exit !== 0))
    throw new Error("无法解出基线源码");
  await symlink(join(root, "node_modules"), join(directory, "node_modules"));
  const module: unknown = await import(
    pathToFileURL(join(directory, "server/semantic-search.ts")).href
  );
  if (
    typeof module !== "object" ||
    !module ||
    !("semanticSearch" in module) ||
    typeof module.semanticSearch !== "function"
  )
    throw new Error("基线未提供语义搜索入口");
  const search = module.semanticSearch;
  return (...args) => search(...args);
}

function counters() {
  return { embedding: 0, rerank: 0, passages: 0, inputCharacters: 0, replayed: 0 };
}

async function compare(
  snapshot: string,
  file: string,
  ref: string,
  split: "tune" | "holdout" | "both",
) {
  const tmp = await mkdtemp(join(tmpdir(), "xiangyin-semantic-bench-"));
  const originalFetch = globalThis.fetch;
  const responses = new Map<string, string>();
  let requests = counters();
  let providerMs = 0;
  try {
    const baselineFile = join(tmp, "baseline.sqlite");
    const candidateFile = join(tmp, "candidate.sqlite");
    const source = new Database(snapshot, { readonly: true });
    try {
      source.query("VACUUM INTO ?").run(baselineFile);
    } finally {
      source.close();
    }
    await copyFile(baselineFile, candidateFile);
    const directory = join(tmp, "baseline");
    await mkdir(directory);
    const baseline = await baselineSearch(directory, ref);
    const input = manifest.parse(await Bun.file(file).json());
    const env: NodeJS.ProcessEnv = { ...process.env, XIANGYING_SEMANTIC_MODE: "hybrid" };
    const embeddingUrl = env.XIANGYING_EMBEDDING_URL?.trim();
    const rerankUrl = env.XIANGYING_RERANK_URL?.trim();
    if (!embeddingUrl || !rerankUrl || embeddingUrl === rerankUrl)
      throw new Error("对照需分别配置快照的嵌入端点和重排端点");

    globalThis.fetch = Object.assign(
      async (resource: string | URL | Request, init?: RequestInit) => {
        const url = resource instanceof Request ? resource.url : String(resource);
        if (typeof init?.body !== "string" || (url !== embeddingUrl && url !== rerankUrl))
          return originalFetch(resource, init);
        init.signal?.throwIfAborted();
        const body = requestSchema.parse(JSON.parse(init.body));
        const passages = body.documents ?? body.texts ?? [];
        requests.passages += passages.length;
        requests.inputCharacters += [
          body.query,
          ...(Array.isArray(body.input) ? body.input : [body.input]),
          ...passages,
        ].reduce<number>((total, text) => total + (text?.length ?? 0), 0);
        const key = new Bun.CryptoHasher("sha256").update(url).update(init.body).digest("hex");
        const cached = responses.get(key);
        if (cached !== undefined) {
          requests.replayed++;
          return new Response(cached, { headers: { "Content-Type": "application/json" } });
        }
        if (url === embeddingUrl) requests.embedding++;
        else requests.rerank++;
        const started = performance.now();
        try {
          const response = await originalFetch(resource, init);
          if (!response.ok) return response;
          const text = await response.text();
          responses.set(key, text);
          return new Response(text, { headers: { "Content-Type": "application/json" } });
        } finally {
          providerMs += performance.now() - started;
        }
      },
      { preconnect: originalFetch.preconnect },
    );

    const phases = split === "both" ? (["tune", "holdout"] as const) : [split];
    let indexDigest: string | undefined;
    for (const [name, path, search] of [
      ["baseline", baselineFile, baseline],
      ["candidate", candidateFile, semanticSearch],
    ] as const) {
      const database = new Database(path);
      try {
        database.exec("PRAGMA foreign_keys=ON");
        if (name === "candidate") applyMigrations(database);
        const { userId, cases } = resolveCases(database, input);
        const digest = verifyIndex(database, env, userId);
        if (indexDigest !== undefined && digest !== indexDigest)
          throw new Error("两次评测的向量索引不一致");
        indexDigest = digest;
        for (const group of phases) {
          requests = counters();
          const report = await evaluate(
            search,
            database,
            env,
            userId,
            cases[group],
            () => providerMs,
          );
          console.log(JSON.stringify({ name, split: group, ...report, requests }));
        }
      } finally {
        database.close();
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmp, { recursive: true });
  }
}

async function evaluate(
  search: Search,
  database: Database,
  env: NodeJS.ProcessEnv,
  userId: string,
  cases: Cases["holdout"],
  providerTime: () => number,
) {
  const latencies: number[] = [];
  let positive = 0,
    negative = 0,
    falseResult = 0,
    falseExcerpt = 0;
  let top1 = 0,
    top3 = 0,
    top10 = 0,
    expectedQuotes = 0,
    correctAnchor = 0;
  let traced = 0,
    recalled = 0,
    sentToRerank = 0,
    topicLocations = 0;
  for (const [index, entry] of cases.entries()) {
    const start = performance.now();
    const providerStart = providerTime();
    let trace: StructuredSearchTrace | undefined;
    const raw = await search(database, env, userId, {
      query: entry.query,
      observe: (value) => {
        trace = value;
      },
    });
    const result = resultSchema.safeParse(raw);
    if (!result.success) {
      const state = z
        .object({
          error: z.object({ code: z.string() }).optional(),
          degradedReason: z.string().optional(),
          pending: z.number().optional(),
          failed: z.number().optional(),
          truncated: z.boolean().optional(),
        })
        .safeParse(raw);
      throw new Error(
        `第 ${index + 1} 条搜索未完成${state.success ? `：${JSON.stringify(state.data)}` : ""}`,
      );
    }
    latencies.push(performance.now() - start - (providerTime() - providerStart));
    const notes = result.data.notes;
    if (!entry.targets.size) {
      negative++;
      if (notes.length) falseResult++;
      if (notes.some((note) => note.semanticSnippet || note.semanticEvidence?.anchor))
        falseExcerpt++;
      continue;
    }
    positive++;
    const match = notes.findIndex(({ id }) => entry.targets.has(id));
    if (match === 0) top1++;
    if (match >= 0 && match < 3) top3++;
    if (match >= 0) top10++;
    if ([...entry.targets.values()].some(Boolean)) {
      expectedQuotes++;
      const best = notes[0];
      const quote = best && entry.targets.get(best.id);
      const anchor = best?.semanticEvidence?.anchor;
      if (
        quote &&
        best.semanticSnippet?.includes(quote) &&
        anchor?.kind === "text" &&
        anchor.quote?.includes(quote)
      )
        correctAnchor++;
    }
    if (trace) {
      traced++;
      if ([...trace.vector, ...trace.lexical].some((id) => entry.targets.has(id))) recalled++;
      if (trace.rerank.some((id) => entry.targets.has(id))) sentToRerank++;
      if (trace.topicLocation) topicLocations++;
    }
  }
  latencies.sort((a, b) => a - b);
  return {
    positive,
    negative,
    top1,
    top3,
    top10,
    expectedQuotes,
    correctAnchor,
    falseResult,
    falseExcerpt,
    candidateStages: traced ? { traced, recalled, sentToRerank, topicLocations } : null,
    localP95Ms: latencies.length
      ? Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]!)
      : null,
  };
}

const [snapshot, labels, ref, split = "holdout"] = process.argv.slice(2);
if (!snapshot || !labels || !ref || (split !== "tune" && split !== "holdout" && split !== "both"))
  throw new Error(
    "用法：bun run bench:semantic:snapshot <快照 SQLite> <标注 JSON> <基线 Git 提交> [tune|holdout|both]",
  );
await compare(snapshot, labels, ref, split);
