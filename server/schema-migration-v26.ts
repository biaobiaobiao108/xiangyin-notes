import type { SchemaMigration } from "./schema-migrations";

export const MIGRATION_V26: SchemaMigration = {
  sourceVersion: 25,
  targetVersion: 26,
  migrate: (database) => {
    database.exec(`
      DROP TRIGGER semantic_structured_chunk_insert;
      DROP TRIGGER semantic_structured_chunk_delete;
      DROP TABLE semantic_structured_fts;
      CREATE VIRTUAL TABLE semantic_structured_fts USING fts5(
        terms, content='', contentless_delete=1, tokenize='ascii'
      );
      INSERT INTO semantic_structured_fts(rowid, terms)
        SELECT id, terms FROM semantic_structured_chunks;
      CREATE TRIGGER semantic_structured_chunk_delete AFTER DELETE ON semantic_structured_chunks BEGIN
        DELETE FROM semantic_structured_fts WHERE rowid = old.id;
      END;
      ALTER TABLE semantic_structured_chunks DROP COLUMN terms;
    `);
    database.exec(`
      DROP TRIGGER notes_au;
      DROP TRIGGER notes_ai;
      CREATE TRIGGER notes_ai AFTER INSERT ON notes
        WHEN new.deleted_at IS NULL
        BEGIN
          INSERT INTO notes_fts(rowid, title, search_text)
          VALUES (new.rowid, new.title, COALESCE(new.search_text, new.content_markdown));
        END;
      CREATE TRIGGER notes_au AFTER UPDATE OF title, search_text ON notes
        WHEN (old.title IS NOT new.title OR old.search_text IS NOT new.search_text)
        BEGIN
          INSERT INTO notes_fts(notes_fts, rowid, title, search_text)
          VALUES ('delete', old.rowid, old.title, COALESCE(old.search_text, old.content_markdown));
          INSERT INTO notes_fts(rowid, title, search_text)
          SELECT new.rowid, new.title, COALESCE(new.search_text, new.content_markdown)
          WHERE new.deleted_at IS NULL;
        END;
      DROP TRIGGER notes_ad;
      CREATE TRIGGER notes_ad AFTER DELETE ON notes
        WHEN old.deleted_at IS NULL
        BEGIN
          INSERT INTO notes_fts(notes_fts, rowid, title, search_text)
          VALUES ('delete', old.rowid, old.title, COALESCE(old.search_text, old.content_markdown));
        END;
      CREATE TRIGGER notes_trash_fts AFTER UPDATE OF deleted_at ON notes
        WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL
          AND old.title IS new.title AND old.search_text IS new.search_text
        BEGIN
          INSERT INTO notes_fts(notes_fts, rowid, title, search_text)
          VALUES ('delete', old.rowid, old.title, COALESCE(old.search_text, old.content_markdown));
        END;
      CREATE TRIGGER notes_restore_fts AFTER UPDATE OF deleted_at ON notes
        WHEN old.deleted_at IS NOT NULL AND new.deleted_at IS NULL
          AND old.title IS new.title AND old.search_text IS new.search_text
        BEGIN
          INSERT INTO notes_fts(rowid, title, search_text)
          VALUES (new.rowid, new.title, COALESCE(new.search_text, new.content_markdown));
        END;
      CREATE TRIGGER notes_short_fts_trash AFTER UPDATE OF deleted_at ON notes
        WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL
        BEGIN
          DELETE FROM notes_short_fts WHERE rowid = old.rowid;
          DELETE FROM notes_title_short_fts WHERE rowid = old.rowid;
          DELETE FROM notes_short_overflow WHERE note_id = old.id;
        END;
    `);
    const readTrashed = database.query<{ rowid: number; title: string; text: string }, [number]>(`
      SELECT rowid, title, COALESCE(search_text, content_markdown) AS text
      FROM notes WHERE deleted_at IS NOT NULL AND rowid > ? ORDER BY rowid LIMIT 256
    `);
    const deleteFtsEntry = database.query(
      "INSERT INTO notes_fts(notes_fts, rowid, title, search_text) VALUES ('delete', ?, ?, ?)",
    );
    let cursor = 0;
    for (let rows = readTrashed.all(cursor); rows.length; rows = readTrashed.all(cursor)) {
      for (const row of rows) deleteFtsEntry.run(row.rowid, row.title, row.text);
      cursor = rows.at(-1)!.rowid;
    }
    database.exec(`
      DELETE FROM notes_short_fts
        WHERE rowid IN (SELECT rowid FROM notes WHERE deleted_at IS NOT NULL);
      DELETE FROM notes_title_short_fts
        WHERE rowid IN (SELECT rowid FROM notes WHERE deleted_at IS NOT NULL);
      DELETE FROM notes_short_overflow
        WHERE note_id IN (SELECT id FROM notes WHERE deleted_at IS NOT NULL);
    `);
  },
};
