import type { SqliteDatabase } from "./core";
import type { SemanticConfig } from "./semantic-config";
import type { SemanticSearchInput } from "./semantic-search";
import { passageTerms, SEMANTIC_PASSAGE_POOL } from "./semantic-hybrid";
import { structuredSearchScope } from "./semantic-search-structured";

export function structuredLexicalCandidates(
  database: SqliteDatabase,
  config: SemanticConfig,
  userId: string,
  input: SemanticSearchInput,
  query: string,
) {
  const { scopeParams, visible } = structuredSearchScope(userId, input);
  const terms = passageTerms(query, true).slice(0, 32);
  if (!terms.length) return [];
  return database
    .query<{ id: string; ordinal: number; version: number }, string[]>(
      `
      WITH hits AS MATERIALIZED (
        SELECT c.note_id AS id, c.ordinal, i.version, bm25(semantic_structured_fts) AS score
        FROM semantic_structured_fts
        JOIN semantic_structured_chunks c ON c.id = semantic_structured_fts.rowid
        JOIN semantic_structured_index i ON i.note_id = c.note_id AND i.config_hash = ?
        JOIN notes n ON n.id = i.note_id AND n.semantic_revision = i.version
        WHERE semantic_structured_fts MATCH ? AND ${visible}
        ORDER BY score, c.note_id, c.ordinal LIMIT 192
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY score, ordinal) AS position FROM hits
      )
      SELECT id, ordinal, version FROM ranked WHERE position <= 3
      ORDER BY position, score, id, ordinal LIMIT ${SEMANTIC_PASSAGE_POOL}
    `,
    )
    .all(config.hash, terms.join(" OR "), ...scopeParams);
}
