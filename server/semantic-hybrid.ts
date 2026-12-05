import { z } from "zod";

const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });
const FILLER = new Set([
  "如何",
  "怎么",
  "怎样",
  "什么",
  "请问",
  "的",
  "是",
  "吗",
  "how",
  "what",
  "where",
  "do",
  "is",
  "the",
  "a",
  "an",
  "to",
  "of",
  "i",
  "in",
  "can",
]);

export function removeQueryEcho(query: string) {
  const phrase = query.trim().replace(/[。！？!?：:]+$/u, "");
  if (phrase.length < 8 || !/[\s\p{Script=Han}]/u.test(phrase)) return (text: string) => text;
  // Remove a verbatim question only when it stands on its own. The answer can follow it on the same line.
  const repeat = new RegExp(
    `(^|[。！？!?\\n])\\s*[“"「]?${RegExp.escape(phrase)}(?:[”"」]?[。！？!?：:]+[”"」]?|[”"」]?(?=$|\\n))`,
    "giu",
  );
  return (text: string) => text.replace(repeat, "$1").trim();
}

export function passageTerms(text: string) {
  const normalized = text.normalize("NFKC").toLowerCase();
  const words = new Set<string>();
  for (const word of normalized.matchAll(/[a-z0-9]+(?:[./:+_-][a-z0-9]+)+|--[a-z][\w-]*/g))
    words.add(word[0]);
  for (const { segment, isWordLike } of WORDS.segment(normalized)) {
    if (
      isWordLike &&
      !FILLER.has(segment) &&
      (segment.length > 1 || /^[a-z0-9]$/u.test(segment) || normalized === segment)
    )
      words.add(segment);
  }
  for (const line of normalized.matchAll(/\p{Script=Han}{2,}/gu)) {
    const characters = [...line[0]];
    for (let i = 1; i < characters.length; i++) {
      const word = characters[i - 1] + characters[i];
      if (!FILLER.has(word)) words.add(word);
    }
  }
  // One ASCII token per term keeps FTS syntax and punctuation out of MATCH expressions.
  return [...words].map((word) => "t" + Buffer.from(word).toString("hex"));
}

export type PassageCandidate = { id: string; ordinal: number };

export function fusePassages(dense: PassageCandidate[], lexical: PassageCandidate[]) {
  const combined = new Map<string, PassageCandidate & { fusion: number }>();
  for (const list of [dense, lexical]) {
    list.forEach((passage, rank) => {
      const key = `${passage.id}:${passage.ordinal}`;
      const score = 1 / (60 + rank + 1);
      const existing = combined.get(key);
      if (existing) existing.fusion += score;
      else combined.set(key, { id: passage.id, ordinal: passage.ordinal, fusion: score });
    });
  }
  const perNote = new Map<string, number>();
  return [...combined.values()]
    .sort((a, b) => b.fusion - a.fusion)
    .filter(({ id }) => {
      const count = perNote.get(id) ?? 0;
      perNote.set(id, count + 1);
      return count < 3;
    })
    .slice(0, 24);
}

const rankIndex = z.number().int().nonnegative();
const rankScore = z.number().min(0).max(1);
const jinaRanks = z.object({
  results: z.array(z.object({ index: rankIndex, relevance_score: rankScore })),
});
const teiRanks = z.array(z.object({ index: rankIndex, score: rankScore }));
type Environment = Record<string, string | undefined>;

export type RerankStatus = "success" | "disabled" | "invalid" | "timeout" | "http_error";

export type RerankResult = {
  scores?: Map<number, number>;
  status: RerankStatus;
  httpStatus?: number;
};

export async function rerankPassages(
  env: Environment,
  query: string,
  documents: string[],
  signal?: AbortSignal,
): Promise<RerankResult> {
  const address = env.XIANGYING_RERANK_URL?.trim();
  if (!address || !documents.length) return { status: "disabled" };
  const protocol = env.XIANGYING_RERANK_PROTOCOL?.trim() || "tei";
  if (protocol !== "tei" && protocol !== "jina") return { status: "invalid" };
  const deadline = z.coerce
    .number()
    .int()
    .min(100)
    .max(6000)
    .safeParse(env.XIANGYING_RERANK_TIMEOUT_MS?.trim() || "750");
  const timeout = AbortSignal.timeout(deadline.success ? deadline.data : 750);
  try {
    const url = new URL(address);
    if (
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      return { status: "invalid" };
    const headers = new Headers({ "Content-Type": "application/json" });
    const key = env.XIANGYING_RERANK_API_KEY?.trim();
    if (key) headers.set("Authorization", `Bearer ${key}`);
    const instruction = env.XIANGYING_RERANK_INSTRUCTION?.trim();
    const response = await fetch(url, {
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify(
        protocol === "tei"
          ? { query, texts: documents, raw_scores: false, truncate: true }
          : {
              query,
              documents,
              model: env.XIANGYING_RERANK_MODEL?.trim(),
              top_n: documents.length,
              return_documents: false,
              ...(instruction ? { instruction } : {}),
            },
      ),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return { status: "http_error", httpStatus: response.status };
    const body: unknown = await response.json();
    const jina = protocol === "jina" ? jinaRanks.safeParse(body) : undefined;
    const tei = protocol === "tei" ? teiRanks.safeParse(body) : undefined;
    const ranked = tei?.success
      ? tei.data
      : jina?.success
        ? jina.data.results.map(({ index, relevance_score }) => ({ index, score: relevance_score }))
        : undefined;
    if (ranked?.length !== documents.length) return { status: "invalid" };
    const scores = new Map(ranked.map(({ index, score }) => [index, score]));
    if (
      scores.size !== documents.length ||
      [...scores.keys()].some((index) => index >= documents.length)
    )
      return { status: "invalid" };
    return { scores, status: "success" };
  } catch (error) {
    // Protocol, availability, and deadline failures all fall back to the fused order.
    const name = error instanceof Error ? error.name : "";
    return { status: name === "TimeoutError" || name === "AbortError" ? "timeout" : "invalid" };
  }
}
