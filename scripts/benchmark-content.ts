import { buildShortSearchTokens } from "../server/note-search";
import { squaredNorm, quantizeVector } from "../server/semantic-vector";
import { countMarkdownStats } from "../shared/markdown-stats";
import { countTextStats } from "../shared/text-stats";
import { calendarDayFormatter } from "../server/routes/memo-list";
import { createXiangyingMarked } from "../shared/markdown-lexer";

const marked = createXiangyingMarked();
const PARAGRAPH =
  "## 标题\n\n这是一段中文正文，包含 **加粗** 和 [链接](https://example.com) 以及 `code`。\n\n- 项目一\n- 项目二\n\n";

function markdownFixture(length: number) {
  return PARAGRAPH.repeat(Math.ceil(length / PARAGRAPH.length)).slice(0, length);
}

function measure(label: string, operation: () => void) {
  const startedAt = performance.now();
  operation();
  console.log(`${label}: ${Math.round(performance.now() - startedAt)}ms`);
}

console.log("Markdown preview");
for (const length of [50_000, 200_000, 500_000, 1_000_000]) {
  const markdown = markdownFixture(length);
  measure(`${length.toLocaleString("en-US")} chars`, () => {
    marked.parse(markdown);
  });
}

const inline = "中文**强调**文字 ".repeat(30000);
const lateCallout = "这是一段话。\n\n".repeat(40000) + "> [!TIP]\n> 提示";
measure("330k inline emphasis", () => marked.parse(inline));
measure("40k paragraphs before callout", () => countMarkdownStats(lateCallout));

console.log("Memo facets");
const formatDay = calendarDayFormatter("Asia/Shanghai");
for (const rows of [1_000, 10_000, 50_000]) {
  measure(`${rows.toLocaleString("en-US")} rows`, () => {
    const counts = new Map<string, number>();
    for (let index = 0; index < rows; index += 1) {
      const date = formatDay(1_767_225_600_000 + index * 60_000);
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
  });
}

function sample(label: string, operation: () => void) {
  const samples: number[] = [];
  for (let run = -6; run < 21; run++) {
    const start = performance.now();
    operation();
    if (run >= 0) samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(label, { p50Ms: +samples[10].toFixed(3), p95Ms: +samples[19].toFixed(3) });
}

const plain = "一段中文，测试 Apple 42。".repeat(6000);
for (const text of [plain, plain + "✨", "👨‍👩‍👦中文café".repeat(1000)]) {
  sample(`Text stats (${text.length} chars)`, () => countTextStats(text));
}
const repeated = plain.slice(0, 40000);
const varied = Array.from({ length: 40000 }, (_, i) =>
  String.fromCharCode(0x4e00 + (i % 2400)),
).join("");
sample("Short index (40k repeated)", () => buildShortSearchTokens("", repeated));
sample("Short index (40k varied)", () => buildShortSearchTokens("", varied));

const vector = Float32Array.from({ length: 16384 }, (_, i) => Math.sin(i));
sample("Squared norm (64 × 16384)", () => {
  for (let i = 0; i < 64; i++) squaredNorm(vector);
});
sample("Quantize (64 × 16384)", () => {
  for (let i = 0; i < 64; i++) quantizeVector(vector);
});
