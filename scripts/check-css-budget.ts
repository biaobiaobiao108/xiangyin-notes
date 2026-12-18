/**
 * CSS 预算检查：防止样式总量、单文件体积、!important 失控，
 * 并守住 DESIGN.md 的 token 纪律：字号只能用 --text-*（em 相对值除外）、
 * gap/padding/margin 的 px 值只能落在 4px 步进上、border-radius 大于 3px
 * 必须用 --radius-*、不允许 backdrop-filter 模糊，关键颜色对必须过 4.5:1。
 *
 * 为正常功能迭代保留适度余量，同时守住单文件行数与总体体积护栏。
 */
import { Glob } from "bun";

const MAX_TOTAL_LINES = 13_500;
const MAX_GZIP_BYTES = 48 * 1024;
const MAX_FILE_LINES = 600;
const MAX_IMPORTANT = 28;
const MAX_LITERAL_FONT_SIZES = 3;
const MAX_BACKDROP_BLUR = 0;

const SPACING_STEPS = new Set([0, 1, 2, 4, 8, 12, 16, 20, 24]);

function parseLightDark(source: string): Map<string, [string, string]> {
  const values = new Map<string, [string, string]>();
  const pattern = /--([\w-]+):\s*light-dark\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    let depth = 1;
    let splitAt = -1;
    let end = -1;
    for (let i = pattern.lastIndex; i < source.length; i++) {
      const ch = source[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      } else if (ch === "," && depth === 1 && splitAt < 0) splitAt = i;
    }
    if (splitAt < 0 || end < 0) continue;
    values.set(match[1], [
      source.slice(pattern.lastIndex, splitAt).trim(),
      source.slice(splitAt + 1, end).trim(),
    ]);
  }
  return values;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const channel = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}

function contrastRatio(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// [前景 token, 模式, 背景 token]：DESIGN.md 第 5 节要求普通文本 ≥4.5:1。
const CONTRAST_PAIRS: Array<[string, "light" | "dark", string]> = [
  ["--saved", "light", "--surface"],
  ["--saved", "light", "--surface-muted"],
  ["--muted", "light", "--surface-hover"],
  ["--code-inline-ink", "light", "--surface-code-inline"],
  ["--accent-contrast", "light", "--accent"],
  ["--focus-ring", "light", "--surface"],
  ["--danger", "light", "--surface"],
  ["--ink", "light", "--note-highlight-amber"],
  ["--saved", "dark", "--surface"],
  ["--muted", "dark", "--surface"],
  ["--code-inline-ink", "dark", "--surface-code-inline"],
  ["--accent-contrast", "dark", "--accent"],
  ["--focus-ring", "dark", "--surface-selected"],
  ["--danger", "dark", "--surface"],
  ["--tag-color", "dark", "--surface"],
  ["--accent-ink", "dark", "--surface"],
  ["--ink", "dark", "--note-highlight-amber"],
  ["--ink", "dark", "--note-highlight-lilac"],
  ["--ink", "dark", "--note-highlight-sky"],
];

const files = await Array.fromAsync(new Glob("app/**/*.css").scan({ onlyFiles: true }));
files.sort();

let totalLines = 0;
let totalBytes = 0;
let important = 0;
let offStepSpacing = 0;
let backdropBlur = 0;
let radiusOffToken = 0;
const literalFontSizes = new Set<string>();
const sources: string[] = [];
const fileLines: Array<{ file: string; lines: number }> = [];

for (const file of files) {
  const source = await Bun.file(file).text();
  const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
  totalLines += lines;
  totalBytes += new TextEncoder().encode(source).byteLength;
  important += source.match(/!important/g)?.length ?? 0;
  for (const line of source.split("\n")) {
    const font = line.match(/font-size:\s*([^;]+);/);
    if (font) {
      const value = font[1].trim();
      if (
        !value.startsWith("var(") &&
        !value.startsWith("clamp(") &&
        !value.endsWith("em") &&
        value !== "0" &&
        value !== "inherit"
      )
        literalFontSizes.add(value);
    }
    const spacing = line.match(/^\s*-?(gap|padding|margin)(-[a-z]+)?\s*:\s*([^;]+);/);
    if (spacing) {
      for (const px of spacing[3].matchAll(/(\d+)px/g)) {
        const v = Number(px[1]);
        if (v <= 24 && !SPACING_STEPS.has(v)) offStepSpacing++;
      }
    }
    if (/backdrop-filter:\s*(?!none)/.test(line)) backdropBlur++;
    const radius = line.match(/border-radius:\s*([^;]+);/);
    if (radius && !radius[1].includes("var(--radius")) {
      for (const px of radius[1].matchAll(/(\d+(?:\.\d+)?)px/g)) {
        if (Number(px[1]) > 3) radiusOffToken++;
      }
    }
  }
  sources.push(source);
  fileLines.push({ file, lines });
}

const gzipBytes = Bun.gzipSync(new TextEncoder().encode(sources.join("\n"))).byteLength;
let largest: { file: string; lines: number } | undefined;
for (const entry of fileLines) {
  if (!largest || entry.lines > largest.lines) largest = entry;
}
const failures: string[] = [];

if (totalLines > MAX_TOTAL_LINES)
  failures.push(`CSS 总行数 ${totalLines} 超过预算 ${MAX_TOTAL_LINES}`);
if (gzipBytes > MAX_GZIP_BYTES)
  failures.push(`CSS gzip 体积 ${gzipBytes} 字节超过预算 ${MAX_GZIP_BYTES}`);
if (largest && largest.lines > MAX_FILE_LINES)
  failures.push(`${largest.file} 有 ${largest.lines} 行，超过单文件预算 ${MAX_FILE_LINES}`);
if (important > MAX_IMPORTANT)
  failures.push(`!important 数量 ${important} 超过预算 ${MAX_IMPORTANT}`);
if (literalFontSizes.size > MAX_LITERAL_FONT_SIZES)
  failures.push(
    `字面量 font-size 有 ${literalFontSizes.size} 种（${[...literalFontSizes].join(", ")}），上限 ${MAX_LITERAL_FONT_SIZES}，请改用 --text-* token`,
  );
if (offStepSpacing > 0)
  failures.push(
    `gap/padding/margin 有 ${offStepSpacing} 处 px 值不在 4px 步进上（≤24px 只允许 0/1/2/4/8/12/16/20/24）`,
  );
if (backdropBlur > MAX_BACKDROP_BLUR)
  failures.push(
    `backdrop-filter 模糊有 ${backdropBlur} 处，上限 ${MAX_BACKDROP_BLUR}（DESIGN.md 第 8.4 条）`,
  );
if (radiusOffToken > 0)
  failures.push(`border-radius 有 ${radiusOffToken} 处大于 3px 未用 --radius-* token`);

const baseIndex = files.findIndex((file) => file.replaceAll("\\", "/") === "app/styles/base.css");
const baseSource = baseIndex >= 0 ? sources[baseIndex] : "";
const tokens = parseLightDark(baseSource);
for (const [fg, mode, bg] of CONTRAST_PAIRS) {
  const fgValue = tokens.get(fg.slice(2))?.[mode === "light" ? 0 : 1];
  const bgValue = tokens.get(bg.slice(2))?.[mode === "light" ? 0 : 1];
  if (!fgValue?.startsWith("#") || !bgValue?.startsWith("#")) {
    failures.push(`对比度检查无法读取 ${fg} / ${bg} 的 ${mode} 值`);
    continue;
  }
  const ratio = contrastRatio(fgValue, bgValue);
  if (ratio < 4.5)
    failures.push(`${fg} 在 ${bg}（${mode}）上对比度 ${ratio.toFixed(2)}:1，低于 4.5:1`);
}

console.log(
  `[css:budget] ${files.length} 个文件，${totalLines} 行，${(totalBytes / 1024).toFixed(1)} KB，gzip ${(gzipBytes / 1024).toFixed(1)} KB，!important ${important}`,
);
console.log(`[css:budget] 最大文件：${largest?.file ?? "无"}（${largest?.lines ?? 0} 行）`);
console.log(
  `[css:budget] 字面量字号 ${literalFontSizes.size} 种，离步进间距 ${offStepSpacing} 处，模糊 ${backdropBlur} 处，圆角离 token ${radiusOffToken} 处`,
);

if (failures.length) {
  for (const failure of failures) console.error(`[css:budget] ${failure}`);
  process.exit(1);
}
