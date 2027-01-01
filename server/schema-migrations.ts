import { reviewEligible } from "./workbench-cache";
import type { Database } from "bun:sqlite";
import { extractMarkdownTasks } from "../shared/tasks";
import { rebuildMemoShortSearchIndex } from "./memo-search";
import { indexNoteLinks } from "./note-links";
import {
  rebuildActiveNoteFts,
  rebuildNoteShortSearchIndex,
  syncNoteSearchIndexes,
  syncNoteTitleShortSearchTerms,
} from "./note-search";
import { importContentHash, recordImportRequest } from "./import-idempotency";
import { MIGRATION_V26 } from "./schema-migration-v26";
import { passageTerms, structuredPassageBody } from "./semantic-hybrid";

export const BASELINE_SCHEMA_VERSION = 1;
export const MIN_SUPPORTED_SCHEMA_VERSION = BASELINE_SCHEMA_VERSION;
export const CURRENT_SCHEMA_VERSION = 30;
export const SEARCH_INDEX_REBUILD_KEY = "search-index-rebuild-required";
export const NOTE_SEARCH_REVISION_KEY = "note-search-revision";

export type SchemaMigration = {
  sourceVersion: number;
  targetVersion: number;
  migrate: (database: Database) => void;
};

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    sourceVersion: 1,
    targetVersion: 2,
    migrate: (database) =>
      database.exec(
        "ALTER TABLE users ADD COLUMN password_iterations INTEGER NOT NULL DEFAULT 100000",
      ),
  },
  {
    sourceVersion: 2,
    targetVersion: 3,
    migrate: (database) =>
      database.exec(`
        CREATE TABLE memos (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          content_markdown TEXT NOT NULL,
          search_text TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE memo_tags (
          memo_id TEXT NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tag_normalized TEXT NOT NULL,
          tag TEXT NOT NULL,
          position INTEGER NOT NULL,
          PRIMARY KEY(memo_id, tag_normalized)
        );

        CREATE VIRTUAL TABLE memos_fts USING fts5(
          search_text,
          content='memos',
          content_rowid='rowid',
          tokenize = 'trigram'
        );

        CREATE INDEX idx_memos_user_created
          ON memos(user_id, created_at DESC, id DESC);

        CREATE INDEX idx_memo_tags_tag_user
          ON memo_tags(tag_normalized, user_id, memo_id);

        CREATE INDEX idx_memo_tags_user_memo
          ON memo_tags(user_id, memo_id);

        CREATE TRIGGER memos_ai AFTER INSERT ON memos BEGIN
          INSERT INTO memos_fts(rowid, search_text)
          VALUES (new.rowid, new.search_text);
        END;

        CREATE TRIGGER memos_ad AFTER DELETE ON memos BEGIN
          INSERT INTO memos_fts(memos_fts, rowid, search_text)
          VALUES ('delete', old.rowid, old.search_text);
        END;

        CREATE TRIGGER memos_au AFTER UPDATE OF search_text ON memos
        WHEN old.search_text IS NOT new.search_text
        BEGIN
          INSERT INTO memos_fts(memos_fts, rowid, search_text)
          VALUES ('delete', old.rowid, old.search_text);
          INSERT INTO memos_fts(rowid, search_text)
          VALUES (new.rowid, new.search_text);
        END;
      `),
  },
  {
    sourceVersion: 3,
    targetVersion: 4,
    migrate: (database) =>
      database.exec(
        "DROP INDEX IF EXISTS idx_note_links_source; DROP INDEX IF EXISTS idx_note_links_target;",
      ),
  },
  {
    sourceVersion: 4,
    targetVersion: 5,
    migrate: (database) =>
      database.exec(
        "CREATE INDEX IF NOT EXISTS idx_memo_tags_user_tag ON memo_tags(user_id, tag_normalized, tag);",
      ),
  },
  {
    sourceVersion: 5,
    targetVersion: 6,
    migrate: (database) => database.exec("ALTER TABLE image_assets ADD COLUMN orphaned_at INTEGER"),
  },
  {
    sourceVersion: 6,
    targetVersion: 7,
    // The title-based index is replaced by the UUID index in version 11.
    migrate: () => {},
  },
  {
    sourceVersion: 7,
    targetVersion: 8,
    migrate: (database) => {
      database.exec(`
        CREATE TABLE import_requests (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          resource TEXT NOT NULL CHECK(resource IN ('note', 'memo')),
          resource_id TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          PRIMARY KEY(user_id, resource, resource_id)
        ) WITHOUT ROWID;
      `);
      // Legacy import endpoints used deterministic version-5 UUIDs and kept no request body.
      for (const [table, resource] of [
        ["notes", "note"],
        ["memos", "memo"],
      ] as const) {
        const rows = database.query<{ id: string; user_id: string; content_markdown: string }, []>(
          `SELECT id, user_id, content_markdown FROM ${table} WHERE substr(id, 15, 1) = '5'`,
        );
        for (const row of rows.iterate())
          recordImportRequest(
            database,
            row.user_id,
            resource,
            row.id,
            importContentHash(row.content_markdown),
          );
      }
    },
  },
  {
    sourceVersion: 8,
    targetVersion: 9,
    migrate: (database) => {
      database.exec(`
        CREATE VIRTUAL TABLE memos_short_fts USING fts5(
          terms, content='', contentless_delete=1, detail=none, tokenize='ascii'
        );

        CREATE TABLE memos_short_overflow (
          memo_id TEXT PRIMARY KEY REFERENCES memos(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX idx_memos_short_overflow_user
          ON memos_short_overflow(user_id, memo_id);

        CREATE TRIGGER memos_short_fts_delete AFTER DELETE ON memos BEGIN
          DELETE FROM memos_short_fts WHERE rowid = old.rowid;
        END;
      `);
      rebuildMemoShortSearchIndex(database);
    },
  },
  {
    sourceVersion: 9,
    targetVersion: 10,
    migrate: (database) =>
      database.exec(`
        CREATE TABLE memo_conversions (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          memo_id TEXT NOT NULL,
          memo_version INTEGER NOT NULL,
          note_id TEXT NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
          PRIMARY KEY(user_id, memo_id, memo_version)
        ) WITHOUT ROWID;
      `),
  },
  {
    sourceVersion: 10,
    targetVersion: 11,
    migrate: (database) => {
      database.exec(`
        DROP TABLE note_links;
        CREATE TABLE note_links (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          source_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          target_note_id TEXT NOT NULL,
          snippet TEXT NOT NULL,
          UNIQUE (source_note_id, target_note_id)
        );
        CREATE INDEX idx_note_links_user_target ON note_links(user_id, target_note_id);
      `);
      const read = database.query<
        { id: string; user_id: string; content_markdown: string },
        [string]
      >(
        "SELECT id, user_id, content_markdown FROM notes WHERE id > ? AND instr(content_markdown, '[[') > 0 ORDER BY id LIMIT 100",
      );
      const insert = database.query(
        "INSERT INTO note_links (id, user_id, source_note_id, target_note_id, snippet) VALUES (?, ?, ?, ?, ?)",
      );
      let lastId = "";
      while (true) {
        const rows = read.all(lastId);
        if (!rows.length) break;
        for (const note of rows) {
          for (const [target, { snippet }] of indexNoteLinks(note.content_markdown))
            insert.run(crypto.randomUUID(), note.user_id, note.id, target, snippet);
        }
        lastId = rows.at(-1)!.id;
      }
    },
  },
  {
    sourceVersion: 11,
    targetVersion: 12,
    migrate: (database) => {
      database.exec(`
        ALTER TABLE note_links ADD COLUMN has_plain_link INTEGER NOT NULL DEFAULT 0
          CHECK (has_plain_link IN (0, 1));
        CREATE INDEX idx_note_links_search_source
          ON note_links(user_id, target_note_id, source_note_id) WHERE has_plain_link = 1;

        CREATE VIRTUAL TABLE notes_title_short_fts USING fts5(
          terms, content='', contentless_delete=1, detail=none, tokenize='ascii'
        );
        CREATE TRIGGER notes_title_short_fts_delete AFTER DELETE ON notes BEGIN
          DELETE FROM notes_title_short_fts WHERE rowid = old.rowid;
        END;
      `);
      const read = database.query<
        {
          id: string;
          user_id: string;
          title: string;
          link_content: string | null;
        },
        [string]
      >(`
        SELECT n.id, n.user_id, n.title, CASE WHEN EXISTS (
          SELECT 1 FROM note_links WHERE source_note_id = n.id
        ) THEN n.content_markdown END AS link_content
        FROM notes n WHERE n.id > ? ORDER BY n.id LIMIT 100
      `);
      const update = database.query(
        "UPDATE note_links SET has_plain_link=? WHERE source_note_id=? AND target_note_id=?",
      );
      let lastId = "";
      while (true) {
        const notes = read.all(lastId);
        if (!notes.length) break;
        for (const note of notes) {
          if (note.link_content === null) {
            syncNoteTitleShortSearchTerms(database, note.user_id, note.id, note.title);
          } else {
            for (const [target, link] of indexNoteLinks(note.link_content))
              update.run(link.hasPlainLink, note.id, target);
            syncNoteSearchIndexes(database, note.user_id, note.id, note.title, note.link_content);
          }
        }
        lastId = notes.at(-1)!.id;
      }
    },
  },
  {
    sourceVersion: 12,
    targetVersion: 13,
    migrate: (database) => {
      // BM25 uses corpus-wide statistics. Even an unrelated note can move the
      // score boundary in a cursor. Keep the revision in the same transaction.
      database.exec(`
        INSERT INTO app_metadata (key, value) VALUES ('${NOTE_SEARCH_REVISION_KEY}', '0');
        CREATE TRIGGER note_search_revision_insert AFTER INSERT ON notes BEGIN
          UPDATE app_metadata SET value = CAST(value AS INTEGER) + 1 WHERE key = '${NOTE_SEARCH_REVISION_KEY}';
        END;
        CREATE TRIGGER note_search_revision_delete AFTER DELETE ON notes BEGIN
          UPDATE app_metadata SET value = CAST(value AS INTEGER) + 1 WHERE key = '${NOTE_SEARCH_REVISION_KEY}';
        END;
        CREATE TRIGGER note_search_revision_update
        AFTER UPDATE OF title, content_markdown, search_text, notebook_id, is_favorite, deleted_at ON notes BEGIN
          UPDATE app_metadata SET value = CAST(value AS INTEGER) + 1 WHERE key = '${NOTE_SEARCH_REVISION_KEY}';
        END;
      `);
    },
  },
  {
    sourceVersion: 13,
    targetVersion: 14,
    migrate: (database) => {
      database.exec("DELETE FROM note_links;");
      const read = database.query<
        { id: string; user_id: string; content_markdown: string },
        [string]
      >(
        "SELECT id, user_id, content_markdown FROM notes WHERE instr(content_markdown, '[[') > 0 AND id > ? ORDER BY id LIMIT 100",
      );
      const insert = database.query(
        "INSERT INTO note_links (id, user_id, source_note_id, target_note_id, snippet, has_plain_link) VALUES (?, ?, ?, ?, ?, ?)",
      );
      let lastId = "";
      while (true) {
        const notes = read.all(lastId);
        if (!notes.length) break;
        for (const note of notes) {
          for (const [target, { snippet, hasPlainLink }] of indexNoteLinks(note.content_markdown)) {
            insert.run(crypto.randomUUID(), note.user_id, note.id, target, snippet, hasPlainLink);
          }
        }
        lastId = notes.at(-1)!.id;
      }
    },
  },
  {
    sourceVersion: 14,
    targetVersion: 15,
    migrate: (database) =>
      database.exec(`
      CREATE TABLE semantic_note_index (
        note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        config_hash TEXT NOT NULL
      );
      CREATE TABLE semantic_note_chunks (
        note_id TEXT NOT NULL REFERENCES semantic_note_index(note_id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB NOT NULL,
        PRIMARY KEY(note_id, ordinal)
      );
      CREATE TRIGGER semantic_note_trash AFTER UPDATE OF deleted_at ON notes
      WHEN new.deleted_at IS NOT NULL BEGIN
        DELETE FROM semantic_note_index WHERE note_id = new.id;
      END;
    `),
  },

  {
    sourceVersion: 15,
    targetVersion: 16,
    migrate: (database) =>
      database.exec(`
      CREATE TABLE semantic_pending_chunks (
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        config_hash TEXT NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB NOT NULL,
        PRIMARY KEY(note_id, config_hash, text)
      );
      CREATE TRIGGER semantic_pending_trash AFTER UPDATE OF deleted_at ON notes
      WHEN new.deleted_at IS NOT NULL BEGIN
        DELETE FROM semantic_pending_chunks WHERE note_id = new.id;
      END;
    `),
  },
  {
    sourceVersion: 16,
    targetVersion: 17,
    migrate: (database) =>
      database.exec(`
      ALTER TABLE notes ADD COLUMN semantic_revision INTEGER NOT NULL DEFAULT 1;
      UPDATE notes SET semantic_revision = version WHERE version != 1;

      CREATE TABLE semantic_index_jobs (
        note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        available_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX semantic_index_jobs_available ON semantic_index_jobs(available_at, note_id);

      CREATE TRIGGER semantic_index_note_insert AFTER INSERT ON notes
      WHEN new.deleted_at IS NULL BEGIN
        INSERT INTO semantic_index_jobs (note_id) VALUES (new.id);
      END;

      CREATE TRIGGER semantic_index_note_update
      AFTER UPDATE OF title, content_markdown, deleted_at ON notes
      WHEN old.title IS NOT new.title OR old.content_markdown IS NOT new.content_markdown
        OR old.deleted_at IS NOT new.deleted_at
      BEGIN
        UPDATE notes SET semantic_revision = old.semantic_revision + 1 WHERE id = new.id;
        DELETE FROM semantic_index_jobs WHERE note_id = new.id AND new.deleted_at IS NOT NULL;
        INSERT INTO semantic_index_jobs (note_id)
          SELECT new.id WHERE new.deleted_at IS NULL
          ON CONFLICT(note_id) DO UPDATE SET available_at = 0;
      END;
    `),
  },
  {
    sourceVersion: 17,
    targetVersion: 18,
    migrate: (database) =>
      database.exec(`
      ALTER TABLE semantic_index_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE semantic_index_jobs ADD COLUMN last_error TEXT;
      ALTER TABLE semantic_index_jobs ADD COLUMN failed_at INTEGER;
      CREATE INDEX semantic_index_jobs_pending
        ON semantic_index_jobs(available_at, note_id) WHERE failed_at IS NULL;

      DROP TRIGGER semantic_index_note_update;
      CREATE TRIGGER semantic_index_note_update
      AFTER UPDATE OF title, content_markdown, deleted_at ON notes
      WHEN old.title IS NOT new.title OR old.content_markdown IS NOT new.content_markdown
        OR old.deleted_at IS NOT new.deleted_at
      BEGIN
        UPDATE notes SET semantic_revision = old.semantic_revision + 1 WHERE id = new.id;
        DELETE FROM semantic_index_jobs WHERE note_id = new.id AND new.deleted_at IS NOT NULL;
        INSERT INTO semantic_index_jobs (note_id)
          SELECT new.id WHERE new.deleted_at IS NULL
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;

      CREATE TRIGGER semantic_index_link_update
      AFTER UPDATE OF title, deleted_at ON notes
      WHEN old.title IS NOT new.title OR old.deleted_at IS NOT new.deleted_at
      BEGIN
        INSERT INTO semantic_index_jobs (note_id)
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = new.id AND l.user_id = new.user_id
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;

      CREATE TRIGGER semantic_index_link_insert
      AFTER INSERT ON notes
      BEGIN
        INSERT INTO semantic_index_jobs (note_id)
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = new.id AND l.user_id = new.user_id
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;

      CREATE TRIGGER semantic_index_link_delete
      AFTER DELETE ON notes
      BEGIN
        INSERT INTO semantic_index_jobs (note_id)
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = old.id AND l.user_id = old.user_id
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;
    `),
  },
  {
    sourceVersion: 18,
    targetVersion: 19,
    migrate: (database) =>
      database.exec(`
      DROP TRIGGER semantic_index_link_update;
      CREATE TRIGGER semantic_index_link_update
      AFTER UPDATE OF title, deleted_at ON notes
      WHEN old.title IS NOT new.title OR old.deleted_at IS NOT new.deleted_at
      BEGIN
        UPDATE notes
        SET semantic_revision = semantic_revision + 1
        WHERE deleted_at IS NULL AND id IN (
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = new.id AND l.user_id = new.user_id AND l.has_plain_link = 1
        );
        INSERT INTO semantic_index_jobs (note_id)
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = new.id AND l.user_id = new.user_id AND l.has_plain_link = 1
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;

      DROP TRIGGER semantic_index_link_insert;
      CREATE TRIGGER semantic_index_link_insert
      AFTER INSERT ON notes
      BEGIN
        UPDATE notes
        SET semantic_revision = semantic_revision + 1
        WHERE deleted_at IS NULL AND id IN (
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = new.id AND l.user_id = new.user_id AND l.has_plain_link = 1
        );
        INSERT INTO semantic_index_jobs (note_id)
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = new.id AND l.user_id = new.user_id AND l.has_plain_link = 1
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;

      DROP TRIGGER semantic_index_link_delete;
      CREATE TRIGGER semantic_index_link_delete
      AFTER DELETE ON notes
      BEGIN
        UPDATE notes
        SET semantic_revision = semantic_revision + 1
        WHERE deleted_at IS NULL AND id IN (
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = old.id AND l.user_id = old.user_id AND l.has_plain_link = 1
        );
        INSERT INTO semantic_index_jobs (note_id)
          SELECT DISTINCT l.source_note_id
          FROM note_links l
          JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
          WHERE l.target_note_id = old.id AND l.user_id = old.user_id AND l.has_plain_link = 1
          ON CONFLICT(note_id) DO UPDATE SET
            available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
      END;

      UPDATE notes
      SET semantic_revision = semantic_revision + 1
      WHERE deleted_at IS NULL AND id IN (
        SELECT DISTINCT source_note_id FROM note_links WHERE has_plain_link = 1
      );
      INSERT INTO semantic_index_jobs (note_id)
        SELECT DISTINCT l.source_note_id
        FROM note_links l
        JOIN notes s ON s.id = l.source_note_id AND s.deleted_at IS NULL
        WHERE l.has_plain_link = 1
        ON CONFLICT(note_id) DO UPDATE SET
          available_at = 0, attempts = 0, last_error = NULL, failed_at = NULL;
    `),
  },
  {
    sourceVersion: 19,
    targetVersion: 20,
    migrate: (database) =>
      database.exec(`
      CREATE TABLE semantic_structured_index (
        note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        config_hash TEXT NOT NULL
      );
      CREATE TABLE semantic_structured_chunks (
        id INTEGER PRIMARY KEY,
        note_id TEXT NOT NULL REFERENCES semantic_structured_index(note_id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB NOT NULL,
        start_offset INTEGER NOT NULL,
        end_offset INTEGER NOT NULL,
        heading TEXT NOT NULL,
        terms TEXT NOT NULL,
        UNIQUE (note_id, ordinal)
      );
      CREATE VIRTUAL TABLE semantic_structured_fts USING fts5(
        terms, content='semantic_structured_chunks', content_rowid='id', tokenize='ascii'
      );
      CREATE TRIGGER semantic_structured_chunk_insert AFTER INSERT ON semantic_structured_chunks BEGIN
        INSERT INTO semantic_structured_fts(rowid, terms) VALUES (new.id, new.terms);
      END;
      CREATE TRIGGER semantic_structured_chunk_delete AFTER DELETE ON semantic_structured_chunks BEGIN
        INSERT INTO semantic_structured_fts(semantic_structured_fts, rowid, terms)
        VALUES ('delete', old.id, old.terms);
      END;
      CREATE TABLE semantic_structured_pending (
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        config_hash TEXT NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB NOT NULL,
        PRIMARY KEY (note_id, config_hash, text)
      );
      CREATE TABLE semantic_structured_jobs (
        note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        available_at INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        failed_at INTEGER
      );
      CREATE INDEX semantic_structured_jobs_pending
        ON semantic_structured_jobs(available_at, note_id) WHERE failed_at IS NULL;
      CREATE TRIGGER semantic_structured_note_insert AFTER INSERT ON notes
      WHEN new.deleted_at IS NULL BEGIN
        INSERT INTO semantic_structured_jobs (note_id) VALUES (new.id);
      END;
      CREATE TRIGGER semantic_structured_note_update AFTER UPDATE OF semantic_revision ON notes
      WHEN old.semantic_revision IS NOT new.semantic_revision AND new.deleted_at IS NULL BEGIN
        INSERT INTO semantic_structured_jobs (note_id) VALUES (new.id)
        ON CONFLICT(note_id) DO UPDATE SET available_at = 0, attempts = 0,
          last_error = NULL, failed_at = NULL;
      END;
      CREATE TRIGGER semantic_structured_note_trash AFTER UPDATE OF deleted_at ON notes
      WHEN new.deleted_at IS NOT NULL BEGIN
        DELETE FROM semantic_structured_index WHERE note_id = new.id;
        DELETE FROM semantic_structured_pending WHERE note_id = new.id;
        DELETE FROM semantic_structured_jobs WHERE note_id = new.id;
      END;
    `),
  },
  {
    sourceVersion: 20,
    targetVersion: 21,
    migrate: (database) =>
      database.exec(`
      ALTER TABLE semantic_structured_chunks ADD COLUMN embedding_q8 BLOB;
      ALTER TABLE semantic_structured_chunks ADD COLUMN embedding_inv_norm REAL;
    `),
  },
  {
    sourceVersion: 21,
    targetVersion: 22,
    // Content and title short terms are queried separately so a title-only edit
    // does not need to tokenize the whole note body.
    migrate: (database) => rebuildNoteShortSearchIndex(database),
  },
  {
    sourceVersion: 22,
    targetVersion: 23,
    migrate: (database) => {
      const read = database.query<
        { id: number; text: string; start_offset: number; end_offset: number },
        [number]
      >(`
        SELECT id, text, start_offset, end_offset
        FROM semantic_structured_chunks WHERE id > ? ORDER BY id LIMIT 256
      `);
      const update = database.query(`
        UPDATE semantic_structured_chunks SET terms = ? WHERE id = ? AND terms != ?
      `);
      let cursor = 0;
      for (let rows = read.all(cursor); rows.length; rows = read.all(cursor)) {
        for (const row of rows) {
          const body = structuredPassageBody(row.text, row.start_offset, row.end_offset);
          const terms = passageTerms(body).join(" ");
          update.run(terms, row.id, terms);
          cursor = row.id;
        }
      }
      database.exec(`
        INSERT INTO semantic_structured_fts(semantic_structured_fts) VALUES ('rebuild');
      `);
    },
  },
  {
    sourceVersion: 23,
    targetVersion: 24,
    migrate: (database) => {
      database.exec(
        "ALTER TABLE note_links ADD COLUMN reference_count INTEGER NOT NULL DEFAULT 1 CHECK(reference_count>0)",
      );
      const read = database.query<{ id: string; content_markdown: string }, [string]>(`
        SELECT id, content_markdown FROM notes n WHERE id>?
        AND EXISTS(SELECT 1 FROM note_links WHERE source_note_id=n.id)
        ORDER BY id LIMIT 16`);
      const update = database.query(
        "UPDATE note_links SET reference_count=? WHERE source_note_id=? AND target_note_id=?",
      );
      let cursor = "";
      for (let rows = read.all(cursor); rows.length; rows = read.all(cursor)) {
        for (const note of rows) {
          for (const [target, link] of indexNoteLinks(note.content_markdown)) {
            if (link.count > 1) update.run(link.count, note.id, target);
          }
          cursor = note.id;
        }
      }
    },
  },
  {
    sourceVersion: 24,
    targetVersion: 25,
    migrate: (database) => {
      // Only inline formatting changed. Preserve task order, completion and counts.
      const read = database.query<{ id: string; content_markdown: string }, [string]>(`
        SELECT id, content_markdown FROM notes n WHERE id > ?
        AND EXISTS (SELECT 1 FROM note_tasks WHERE note_id = n.id)
        ORDER BY id LIMIT 16`);
      const update = database.query(
        "UPDATE note_tasks SET text = ? WHERE note_id = ? AND ordinal = ? AND text != ?",
      );
      let cursor = "";
      for (let rows = read.all(cursor); rows.length; rows = read.all(cursor)) {
        for (const note of rows) {
          for (const task of extractMarkdownTasks(note.content_markdown))
            update.run(task.text, note.id, task.ordinal, task.text);
          cursor = note.id;
        }
      }
    },
  },
  MIGRATION_V26,
  {
    sourceVersion: 26,
    targetVersion: 27,
    migrate: (db) =>
      db.exec(`
 ALTER TABLE notes ADD COLUMN word_count INTEGER CHECK(word_count>=0);
 CREATE INDEX idx_notes_user_word_count ON notes(user_id,word_count) WHERE deleted_at IS NULL;
 CREATE INDEX idx_pending_words ON notes(id) WHERE word_count IS NULL;
 CREATE TABLE word_changes(
   user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   minute INTEGER NOT NULL,
   delta INTEGER NOT NULL,
   PRIMARY KEY(user_id,minute)
 ) WITHOUT ROWID;
 CREATE INDEX idx_review_candidates ON notes(user_id,created_at DESC,id DESC)
   WHERE ${reviewEligible()};
 INSERT INTO app_metadata(key,value) VALUES('review','0'),('memo-days','0');
 CREATE TRIGGER review_insert AFTER INSERT ON notes BEGIN
   UPDATE app_metadata SET value=value+1 WHERE key='review';
 END;
 CREATE TRIGGER review_delete AFTER DELETE ON notes BEGIN
   UPDATE app_metadata SET value=value+1 WHERE key='review';
 END;
 CREATE TRIGGER review_update AFTER UPDATE OF title,content_markdown,created_at,deleted_at ON notes
 WHEN old.created_at IS NOT new.created_at
   OR (${reviewEligible("old.")}) IS NOT (${reviewEligible("new.")}) BEGIN
   UPDATE app_metadata SET value=value+1 WHERE key='review';
 END;
 CREATE TRIGGER memo_days_insert AFTER INSERT ON memos BEGIN
   UPDATE app_metadata SET value=value+1 WHERE key='memo-days';
 END;
 CREATE TRIGGER memo_days_delete AFTER DELETE ON memos BEGIN
   UPDATE app_metadata SET value=value+1 WHERE key='memo-days';
 END;
 CREATE TRIGGER memo_days_update AFTER UPDATE OF created_at ON memos BEGIN
   UPDATE app_metadata SET value=value+1 WHERE key='memo-days';
 END;
 INSERT INTO app_metadata(key,value) VALUES('words-start',CAST(unixepoch() AS TEXT));
 `),
  },
  {
    sourceVersion: 27,
    targetVersion: 28,
    migrate: (db) =>
      db.exec(`
      CREATE TABLE retired_note_ids (id TEXT PRIMARY KEY) WITHOUT ROWID;
      INSERT INTO retired_note_ids(id)
        SELECT DISTINCT lower(resource_id) FROM import_requests
        WHERE resource = 'note' AND NOT EXISTS (SELECT 1 FROM notes WHERE id = resource_id);
      CREATE TRIGGER retire_note_id AFTER DELETE ON notes BEGIN
        INSERT INTO retired_note_ids(id) VALUES(lower(old.id));
      END;
      CREATE TRIGGER prevent_note_id_reuse BEFORE INSERT ON notes
      WHEN EXISTS (SELECT 1 FROM retired_note_ids WHERE id = lower(new.id)) BEGIN
        SELECT RAISE(ABORT, 'retired-note-id');
      END;
    `),
  },
  {
    sourceVersion: 28,
    targetVersion: 29,
    migrate: (db) => {
      if (!db.query("SELECT 1 FROM app_metadata WHERE key = ?").get(SEARCH_INDEX_REBUILD_KEY))
        rebuildActiveNoteFts(db);
      db.query("UPDATE app_metadata SET value = value + 1 WHERE key = ?").run(
        NOTE_SEARCH_REVISION_KEY,
      );
    },
  },
  {
    sourceVersion: 29,
    targetVersion: 30,
    migrate: (db) =>
      db.exec(`
      CREATE TABLE retired_memo_ids (id TEXT PRIMARY KEY) WITHOUT ROWID;
      INSERT INTO retired_memo_ids(id)
        SELECT lower(memo_id) FROM memo_conversions
        UNION
        SELECT lower(resource_id) FROM import_requests
        WHERE resource = 'memo' AND NOT EXISTS (SELECT 1 FROM memos WHERE id = resource_id);
      CREATE TRIGGER retire_memo_id AFTER DELETE ON memos BEGIN
        INSERT INTO retired_memo_ids(id) VALUES(lower(old.id)) ON CONFLICT DO NOTHING;
      END;
      CREATE TRIGGER prevent_memo_id_reuse BEFORE INSERT ON memos
      WHEN EXISTS (SELECT 1 FROM retired_memo_ids WHERE id = lower(new.id)) BEGIN
        SELECT RAISE(ABORT, 'retired-memo-id');
      END;
    `),
  },
];
