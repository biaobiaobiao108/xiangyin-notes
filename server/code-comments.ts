type LineComment = { marker: string; boundary: "word" | "operator" | "any" };
type BlockComment = { start: string; end: string };
type CommentSyntax = {
  line: LineComment[];
  block: BlockComment[];
  quotes: string;
};

const SHELL_LANGUAGES = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "shell",
  "console",
  "shellsession",
  "powershell",
  "ps1",
]);
const HASH_LANGUAGES = new Set([
  "py",
  "python",
  "rb",
  "ruby",
  "pl",
  "perl",
  "yml",
  "yaml",
  "toml",
  "ini",
  "conf",
  "dockerfile",
  "makefile",
  "mk",
  "r",
  "julia",
  "ex",
  "exs",
  "elixir",
  "nix",
  "tf",
  "hcl",
]);
const SLASH_LANGUAGES = new Set([
  "js",
  "javascript",
  "jsx",
  "mjs",
  "cjs",
  "ts",
  "typescript",
  "tsx",
  "mts",
  "cts",
  "java",
  "c",
  "h",
  "cc",
  "cpp",
  "c++",
  "cxx",
  "hpp",
  "cs",
  "csharp",
  "go",
  "rust",
  "rs",
  "kotlin",
  "kt",
  "kts",
  "swift",
  "scala",
  "dart",
]);
const SQL_LANGUAGES = new Set([
  "sql",
  "sqlite",
  "sqlite3",
  "mysql",
  "postgres",
  "postgresql",
  "psql",
]);
const HTML_LANGUAGES = new Set(["html", "htm", "xml", "xhtml", "svg", "vue", "svelte"]);
const CSS_LANGUAGES = new Set(["css", "scss", "less"]);

const SHELL: CommentSyntax = {
  line: [{ marker: "#", boundary: "word" }],
  block: [],
  quotes: "'\"`",
};
const HASH: CommentSyntax = {
  line: [{ marker: "#", boundary: "word" }],
  block: [],
  quotes: "'\"`",
};
const SLASH: CommentSyntax = {
  line: [{ marker: "//", boundary: "operator" }],
  block: [{ start: "/*", end: "*/" }],
  quotes: "'\"`",
};
const SQL: CommentSyntax = {
  line: [{ marker: "--", boundary: "any" }],
  block: [{ start: "/*", end: "*/" }],
  quotes: "'\"`",
};
const HTML: CommentSyntax = {
  line: [],
  block: [{ start: "<!--", end: "-->" }],
  quotes: "'\"",
};
const CSS: CommentSyntax = {
  line: [],
  block: [{ start: "/*", end: "*/" }],
  quotes: "'\"",
};
const SCSS: CommentSyntax = {
  line: [{ marker: "//", boundary: "operator" }],
  block: [{ start: "/*", end: "*/" }],
  quotes: "'\"",
};
const PHP: CommentSyntax = {
  line: [
    { marker: "//", boundary: "operator" },
    { marker: "#", boundary: "word" },
  ],
  block: [{ start: "/*", end: "*/" }],
  quotes: "'\"`",
};

function syntaxFor(language: string | undefined): CommentSyntax | undefined {
  const name = language
    ?.trim()
    .toLowerCase()
    .split(/\s+/u)[0]
    ?.replace(/^language-/u, "");
  if (!name) return;
  if (SHELL_LANGUAGES.has(name)) return SHELL;
  if (HASH_LANGUAGES.has(name)) return HASH;
  if (SLASH_LANGUAGES.has(name)) return SLASH;
  if (SQL_LANGUAGES.has(name)) return SQL;
  if (HTML_LANGUAGES.has(name)) return HTML;
  if (name === "scss" || name === "less") return SCSS;
  if (CSS_LANGUAGES.has(name)) return CSS;
  if (name === "php") return PHP;
}

function startsLineComment(text: string, index: number, comment: LineComment) {
  if (!text.startsWith(comment.marker, index)) return false;
  if (index === 0 || comment.boundary === "any") return true;
  const previous = text[index - 1]!;
  if (comment.boundary === "word") return /[\s;&|(]/u.test(previous);
  return /[\s;{}()[\]=,!?&|<>+\-*/%]/u.test(previous);
}

function stripWholeLineComments(text: string) {
  return text
    .split("\n")
    .map((line) => (/^\s*(?:#|\/\/|\/\*|--\s|<!--)/u.test(line) ? "" : line))
    .join("\n");
}

function blankRange(chars: string[], start: number, end: number) {
  for (let index = start; index < end; index++) {
    if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
  }
}

function maskWholeLineComments(text: string) {
  const chars = text.split("");
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    if (index !== text.length && text[index] !== "\n") continue;
    const line = text.slice(start, index);
    if (/^\s*(?:#|\/\/|\/\*|--\s|<!--)/u.test(line)) blankRange(chars, start, index);
    start = index + 1;
  }
  return chars.join("");
}

/** Masks comments while preserving UTF-16 offsets and line boundaries. */
export function maskCodeComments(text: string, language?: string) {
  const syntax = syntaxFor(language);
  if (!syntax) return maskWholeLineComments(text);

  const chars = text.split("");
  let quote: string | undefined;
  let escaped = false;
  for (let index = 0; index < text.length;) {
    const character = text[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = undefined;
      index++;
      continue;
    }
    if (syntax.quotes.includes(character)) {
      quote = character;
      index++;
      continue;
    }
    if (character === "\\" && index + 1 < text.length) {
      index += 2;
      continue;
    }
    const block = syntax.block.find((comment) => text.startsWith(comment.start, index));
    if (block) {
      const end = text.indexOf(block.end, index + block.start.length);
      const stop = end === -1 ? text.length : end + block.end.length;
      blankRange(chars, index, stop);
      if (end === -1) break;
      index = stop;
      continue;
    }
    const line = syntax.line.find((comment) => startsLineComment(text, index, comment));
    if (line) {
      const end = text.indexOf("\n", index + line.marker.length);
      const stop = end === -1 ? text.length : end;
      blankRange(chars, index, stop);
      if (end === -1) break;
      index = end;
      continue;
    }
    index++;
  }
  return chars.join("");
}

/** Removes comments for evidence matching without changing the displayed code. */
export function stripCodeComments(text: string, language?: string) {
  const syntax = syntaxFor(language);
  if (!syntax) return stripWholeLineComments(text);

  let result = "";
  let quote: string | undefined;
  let escaped = false;
  for (let index = 0; index < text.length;) {
    const character = text[index]!;
    if (quote) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = undefined;
      index++;
      continue;
    }
    if (syntax.quotes.includes(character)) {
      quote = character;
      result += character;
      index++;
      continue;
    }
    if (character === "\\" && index + 1 < text.length) {
      result += character + text[index + 1]!;
      index += 2;
      continue;
    }
    const block = syntax.block.find((comment) => text.startsWith(comment.start, index));
    if (block) {
      const end = text.indexOf(block.end, index + block.start.length);
      if (end === -1) break;
      result += " ";
      index = end + block.end.length;
      continue;
    }
    const line = syntax.line.find((comment) => startsLineComment(text, index, comment));
    if (line) {
      const end = text.indexOf("\n", index + line.marker.length);
      if (end === -1) break;
      result += "\n";
      index = end + 1;
      continue;
    }
    result += character;
    index++;
  }
  return result;
}
