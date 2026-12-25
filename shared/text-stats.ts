export type TextStats = { wordCount: number; characterCount: number };

type Segmenter = { segment(input: string): Iterable<{ segment: string }> };
type SegmenterConstructor = new (
  locales?: string | string[],
  options?: { granularity: "grapheme" },
) => Segmenter;

export const HAN_RE = /\p{Script=Han}/u;
const LETTER_OR_NUMBER_RE = /[\p{Letter}\p{Number}]/u;
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
const IntlSegmenter = (Intl as unknown as { Segmenter?: SegmenterConstructor }).Segmenter;
const graphemeSegmenter = IntlSegmenter
  ? new IntlSegmenter(undefined, { granularity: "grapheme" })
  : null;

/** Non-whitespace graphemes; Han and emoji count individually, other letters/numbers form runs. */
export function countTextStats(text: string): TextStats {
  let wordCount = 0;
  let characterCount = 0;
  // 常用中英文字符没有组合字形，直接按码元统计，避开逐字 Unicode 正则。
  if (!/[^\t\r\n -~一-鿿，。！？、；：“”‘’（）《》]/u.test(text)) {
    let inWord = false;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c > 32) characterCount++;
      const word = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
      if ((word && !inWord) || (c >= 0x4e00 && c <= 0x9fff)) wordCount++;
      inWord = word;
    }
    return { wordCount, characterCount };
  }
  let hasWordRun = false;
  const flushWordRun = () => {
    if (hasWordRun) wordCount += 1;
    hasWordRun = false;
  };
  const visit = (grapheme: string) => {
    // Markdown hashtag escaping uses WORD JOINER as an internal marker.
    if (grapheme === "\u2060") return;
    if (/\s/u.test(grapheme)) {
      flushWordRun();
      return;
    }
    characterCount += 1;
    if (HAN_RE.test(grapheme) || EMOJI_RE.test(grapheme)) {
      flushWordRun();
      wordCount += 1;
      return;
    }
    if (LETTER_OR_NUMBER_RE.test(grapheme)) {
      hasWordRun = true;
      return;
    }
    flushWordRun();
  };
  if (graphemeSegmenter) {
    for (const { segment } of graphemeSegmenter.segment(text)) visit(segment);
  } else {
    for (const grapheme of text) visit(grapheme);
  }
  flushWordRun();
  return { wordCount, characterCount };
}
