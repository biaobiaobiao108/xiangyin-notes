import type { Lexer } from "marked";
import type { SqliteDatabase } from "./db";
import { searchableTextFromMarkdown } from "./search-text";

// The short index only stores unique unigrams and bigrams per note, keeping
// one- and two-character searches indexed without duplicating the note body.
export const MAX_SHORT_INDEX_CONTENT_CHARACTERS = 40_000;
export const MAX_SHORT_INDEX_TOKENS = 12_000;

// Use Unicode simple case folding, matching JavaScript's case-insensitive /u regex.
function encodeCharacter(character: string) {
  // Unicode simple case folding does not equate dotless i with ASCII I.
  if (character === "ı") return "000131";
  const upper = character.toUpperCase();
  const folded = Array.from(upper).length === 1 ? upper.toLowerCase() : character.toLowerCase();
  const normalized = Array.from(folded).length === 1 ? folded : character;
  return normalized.codePointAt(0)!.toString(16).padStart(6, "0");
}

export function shortSearchToken(term: string) {
  const characters = Array.from(term);
  return `${characters.length === 1 ? "u" : "b"}${characters.map(encodeCharacter).join("")}`;
}

export function buildShortSearchTokens(title: string, contentMarkdown: string) {
  const terms = new Set<string>();
  const encodings = new Map<string, string>();
  let truncated = false;
  for (const [text, limit] of [
    [title, Number.POSITIVE_INFINITY],
    [contentMarkdown, MAX_SHORT_INDEX_CONTENT_CHARACTERS],
  ] as const) {
    let previous = "";
    let count = 0;
    for (const character of text) {
      if (terms.size >= MAX_SHORT_INDEX_TOKENS) {
        truncated = true;
        break;
      }
      if (count++ >= limit) {
        truncated = true;
        break;
      }
      let encoded = encodings.get(character);
      if (encoded === undefined) {
        encoded = encodeCharacter(character);
        encodings.set(character, encoded);
      }
      terms.add(`u${encoded}`);
      if (previous) terms.add(`b${previous}${encoded}`);
      previous = encoded;
    }
  }
  return { tokens: [...terms].join(" "), truncated };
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
