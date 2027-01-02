import type { Lexer } from "marked";
import type { SqliteDatabase } from "./db";
import { searchableTextFromMarkdown } from "./search-text";

// The short index only stores unique unigrams and bigrams per note, keeping
// one- and two-character searches indexed without duplicating the note body.
export const MAX_SHORT_INDEX_CONTENT_CHARACTERS = 40_000;
export const MAX_SHORT_INDEX_TOKENS = 12_000;

function isSingleCodePoint(value: string) {
  return value.length === (value.codePointAt(0)! > 0xffff ? 2 : 1);
}

// Use Unicode simple case folding, matching JavaScript's case-insensitive /u regex.
function foldCodePoint(code: number) {
  if (code < 128) return code >= 65 && code <= 90 ? code + 32 : code;
  if (code >= 0x4e00 && code <= 0x9fff) return code;
  const character = String.fromCodePoint(code);
  // Unicode simple case folding does not equate dotless i with ASCII I.
  if (character === "ı") return code;
  const upper = character.toUpperCase();
  const folded = isSingleCodePoint(upper) ? upper.toLowerCase() : character.toLowerCase();
  const normalized = isSingleCodePoint(folded) ? folded : character;
  return normalized.codePointAt(0)!;
}

function encodeCodePoint(code: number) {
  return code.toString(16).padStart(6, "0");
}

export function shortSearchToken(term: string) {
  const characters = Array.from(term);
  const encoded = characters.map((c) => encodeCodePoint(foldCodePoint(c.codePointAt(0)!)));
  return (characters.length === 1 ? "u" : "b") + encoded.join("");
}

export function buildShortSearchTokens(title: string, contentMarkdown: string) {
  const unigrams = new Map<number, string>();
  const pairs = new Set<number>();
  const tokens: string[] = [];
  // Pair keys fit exactly in 41 bits.
  const radix = 0x110000;
  let truncated = false;
  for (const [text, limit] of [
    [title, Number.POSITIVE_INFINITY],
    [contentMarkdown, MAX_SHORT_INDEX_CONTENT_CHARACTERS],
  ] as const) {
    let previous = -1;
    let previousHex = "";
    let count = 0;
    for (let i = 0; i < text.length;) {
      if (tokens.length >= MAX_SHORT_INDEX_TOKENS || count++ >= limit) {
        truncated = true;
        break;
      }
      const code = text.codePointAt(i)!;
      i += code > 0xffff ? 2 : 1;
      const current = foldCodePoint(code);
      let hex = unigrams.get(current);
      if (hex === undefined) {
        hex = encodeCodePoint(current);
        unigrams.set(current, hex);
        tokens.push("u" + hex);
      }
      if (previous >= 0) {
        const pair = previous * radix + current;
        if (!pairs.has(pair)) {
          pairs.add(pair);
          tokens.push("b" + previousHex + hex);
        }
      }
      previous = current;
      previousHex = hex;
    }
  }
  return { tokens: tokens.join(" "), truncated };
}

export function syncNoteContentShortSearchTerms(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  searchText: string,
) {
  const { tokens, truncated } = buildShortSearchTokens("", searchText);
  database
    .query(
      "INSERT OR REPLACE INTO notes_short_fts(rowid, terms) SELECT rowid, ? FROM notes WHERE id = ? AND user_id = ?",
    )
    .run(tokens, noteId, userId);
  if (truncated) {
    database
      .query("INSERT OR IGNORE INTO notes_short_overflow(note_id, user_id) VALUES (?, ?)")
      .run(noteId, userId);
  } else {
    database
      .query("DELETE FROM notes_short_overflow WHERE note_id = ? AND user_id = ?")
      .run(noteId, userId);
  }
}

export function searchableNoteTextFromMarkdown(
  markdown: string,
  parsedTokens?: ReturnType<Lexer["lex"]>,
  wikiLinkText?: Parameters<typeof searchableTextFromMarkdown>[2],
) {
  // Live link titles are looked up at query time. Keep aliases in full-text search.
  return searchableTextFromMarkdown(
    markdown,
    parsedTokens,
    wikiLinkText ?? ((link) => link.alias || " "),
  );
}

export function syncNoteTitleShortSearchTerms(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  title: string,
) {
  const { tokens } = buildShortSearchTokens(title, "");
  database
    .query(
      "INSERT OR REPLACE INTO notes_title_short_fts(rowid, terms) SELECT rowid, ? FROM notes WHERE id = ? AND user_id = ?",
    )
    .run(tokens, noteId, userId);
}

/** Updates indexes for a newly seeded note. */
export function syncNoteSearchIndexes(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  title: string,
  contentMarkdown: string,
) {
  const searchText = searchableNoteTextFromMarkdown(contentMarkdown);
  database
    .query("UPDATE notes SET search_text = ? WHERE id = ? AND user_id = ?")
    .run(searchText, noteId, userId);
  syncNoteContentShortSearchTerms(database, userId, noteId, searchText);
  syncNoteTitleShortSearchTerms(database, userId, noteId, title);
}

export function rebuildActiveNoteFts(database: SqliteDatabase) {
  // FTS5 rebuild 会读取整个外部内容表，包括回收站。
  database.exec(`
    INSERT INTO notes_fts(notes_fts) VALUES('delete-all');
    INSERT INTO notes_fts(rowid, title, search_text)
      SELECT rowid, title, COALESCE(search_text, content_markdown)
      FROM notes WHERE deleted_at IS NULL ORDER BY rowid;
  `);
}

export function rebuildNoteShortSearchIndex(database: SqliteDatabase) {
  database.exec(
    "DELETE FROM notes_short_fts; DELETE FROM notes_short_overflow; DELETE FROM notes_title_short_fts;",
  );
  const notes = database
    .query(
      "SELECT id, user_id, title, COALESCE(search_text, content_markdown) AS content_markdown FROM notes WHERE deleted_at IS NULL ORDER BY rowid",
    )
    .iterate() as IterableIterator<{
    id: string;
    user_id: string;
    title: string;
    content_markdown: string;
  }>;
  for (const note of notes) {
    syncNoteContentShortSearchTerms(database, note.user_id, note.id, note.content_markdown);
    syncNoteTitleShortSearchTerms(database, note.user_id, note.id, note.title);
  }
}
