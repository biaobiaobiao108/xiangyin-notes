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

function asciiWord(c: number) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

/** Non-whitespace graphemes; Han and emoji count individually, other letters/numbers form runs. */
export function countTextStats(text: string): TextStats {
  let wordCount = 0;
  let characterCount = 0;
  let inWord = false;
  const countSimple = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const c = text.charCodeAt(i);
      if (c > 32) characterCount++;
      const word = asciiWord(c);
      if ((word && !inWord) || (c >= 0x4e00 && c <= 0x9fff)) wordCount++;
      inWord = word;
    }
  };
  if (!/[^\t\r\n -~一-鿿，。！？、；：“”‘’（）《》]/u.test(text)) {
    countSimple(0, text.length);
    return { wordCount, characterCount };
  }
  const visit = (grapheme: string) => {
    if (grapheme.length === 1) {
      const code = grapheme.charCodeAt(0);
      if (code === 0x2060) return;
      if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 32 && code < 127)) {
        if (code > 32) characterCount++;
        const word = asciiWord(code);
        if ((word && !inWord) || code >= 0x4e00) wordCount++;
        inWord = word;
        return;
      }
    }
    if (/\s/u.test(grapheme)) {
      inWord = false;
      return;
    }
    characterCount++;
    const individual = HAN_RE.test(grapheme) || EMOJI_RE.test(grapheme);
    const word = !individual && LETTER_OR_NUMBER_RE.test(grapheme);
    if (individual || (word && !inWord)) wordCount++;
    inWord = word;
  };
  const countComplex = (value: string) => {
    if (graphemeSegmenter) {
      for (const { segment } of graphemeSegmenter.segment(value)) visit(segment);
    } else {
      for (const grapheme of value) visit(grapheme);
    }
  };
  // Keep short runs together to avoid repeated Segmenter setup in dense mixed text.
  // Only split between simple characters. The first and last can join
  // adjacent Unicode prepend characters, combining marks or keycaps.
  const simple = /[\t\r\n -~一-鿿，。！？、；：“”‘’（）《》]{8,}/g;
  let offset = 0;
  for (let run; (run = simple.exec(text));) {
    const start = run.index === 0 ? 0 : run.index + 1;
    const end = simple.lastIndex === text.length ? text.length : simple.lastIndex - 1;
    if (start > offset) countComplex(text.slice(offset, start));
    countSimple(start, end);
    offset = end;
  }
  if (offset < text.length) countComplex(text.slice(offset));
  return { wordCount, characterCount };
}
