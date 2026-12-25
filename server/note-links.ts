import type { SqliteDatabase } from "./db";
import { extractContextSnippet, extractWikiLinks } from "../shared/wiki-links";
import { normalizeNoteId } from "../shared/note-id";

export function indexNoteLinks(contentMarkdown: string) {
  const links = new Map<string, { snippet: string; hasPlainLink: number; count: number }>();
  for (const link of extractWikiLinks(contentMarkdown)) {
    const target = normalizeNoteId(link.target);
    const previous = links.get(target);
    if (previous) {
      previous.count++;
      if (!link.alias) previous.hasPlainLink = 1;
    } else {
      links.set(target, {
        count: 1,
        snippet: extractContextSnippet(contentMarkdown, link.start, link.end),
        hasPlainLink: Number(!link.alias),
      });
    }
  }
  return links;
}

export function syncNoteLinks(
  database: SqliteDatabase,
  userId: string,
  sourceNoteId: string,
  contentMarkdown: string,
) {
  const links = indexNoteLinks(contentMarkdown);
  if (!links.size) {
    database
      .query(
        "DELETE FROM note_links INDEXED BY sqlite_autoindex_note_links_2 WHERE source_note_id=? AND user_id=?",
      )
      .run(sourceNoteId, userId);
    return;
  }
  const rows = database
    .query<
      {
        id: string;
        target_note_id: string;
        snippet: string;
        has_plain_link: number;
        reference_count: number;
      },
      [string, string]
    >(
      "SELECT id, target_note_id, snippet, has_plain_link, reference_count FROM note_links INDEXED BY sqlite_autoindex_note_links_2 WHERE user_id = ? AND source_note_id = ?",
    )
    .all(userId, sourceNoteId);
  const update = database.query(
    "UPDATE note_links SET snippet = ?, has_plain_link = ?,reference_count=? WHERE id = ?",
  );
  const remove = database.query("DELETE FROM note_links WHERE id = ?");
  for (const row of rows) {
    const link = links.get(row.target_note_id);
    if (!link) remove.run(row.id);
    else if (
      link.snippet !== row.snippet ||
      link.hasPlainLink !== row.has_plain_link ||
      link.count !== row.reference_count
    )
      update.run(link.snippet, link.hasPlainLink, link.count, row.id);
    links.delete(row.target_note_id);
  }
  const insert = database.query(
    "INSERT INTO note_links (id, user_id, source_note_id, target_note_id, snippet, has_plain_link,reference_count) VALUES (?, ?, ?, ?, ?, ?,?)",
  );
  for (const [id, { snippet, hasPlainLink, count }] of links)
    insert.run(crypto.randomUUID(), userId, sourceNoteId, id, snippet, hasPlainLink, count);
}
