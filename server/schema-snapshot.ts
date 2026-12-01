import { Database } from "bun:sqlite";

const FTS_SHADOW_TABLES = new Set([
  "notes_fts_data",
  "notes_fts_idx",
  "notes_fts_docsize",
  "notes_fts_config",
  "notes_short_fts_data",
  "notes_short_fts_idx",
  "notes_short_fts_docsize",
  "notes_short_fts_config",
  "notes_title_short_fts_data",
  "notes_title_short_fts_idx",
  "notes_title_short_fts_docsize",
  "notes_title_short_fts_config",
  "memos_fts_data",
  "memos_fts_idx",
  "memos_fts_docsize",
  "memos_fts_config",
  "memos_short_fts_data",
  "memos_short_fts_idx",
  "memos_short_fts_docsize",
  "memos_short_fts_config",
]);

export function snapshotSchema(database: Database) {
  const rows = database
    .query(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL",
    )
    .all() as Array<{ type: string; name: string; sql: string }>;
  const objects = new Map<string, string>();
  for (const row of rows) {
    if (FTS_SHADOW_TABLES.has(row.name)) continue;
    objects.set(
      `${row.type}:${row.name}`,
      (row.sql ?? "").replace(/\s+/g, " ").replace(/\"/g, "").trim(),
    );
  }
  return objects;
}
