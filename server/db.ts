import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { extractMarkdownTasks } from "../shared/tasks";
import { snapshotSchema } from "./schema-snapshot";
import {
  rebuildNoteShortSearchIndex,
  searchableNoteTextFromMarkdown,
  syncNoteSearchIndexes,
  syncNoteTitleShortSearchTerms,
} from "./note-search";
import { rebuildMemoShortSearchIndex } from "./memo-search";
import { indexNoteLinks } from "./note-links";
import { searchContains, searchableTextFromMarkdown, searchSnippet } from "./search-text";
import { importContentHash, recordImportRequest } from "./import-idempotency";
import { passageTerms, structuredPassageBody } from "./semantic-hybrid";

const DEFAULT_DATABASE_PATH = "./data/xiangying-notes.sqlite";
const DEFAULT_SCHEMA_PATH = "./database/schema.sql";
const DEFAULT_CACHE_SIZE_KIB = 20_000;
const BASELINE_SCHEMA_VERSION = 1;

export const MIN_SUPPORTED_SCHEMA_VERSION = BASELINE_SCHEMA_VERSION;
export const CURRENT_SCHEMA_VERSION = 25;
export const SEARCH_INDEX_REBUILD_KEY = "search-index-rebuild-required";
export const NOTE_SEARCH_REVISION_KEY = "note-search-revision";

type TableCountRow = {
  count: number;
};

export type SqliteDatabase = Database;

export type SchemaMigration = {
  sourceVersion: number;
  targetVersion: number;
  migrate: (database: SqliteDatabase) => void;
};

export type DatabaseInitializationOptions = {
  schemaPath?: string;
  migrations?: readonly SchemaMigration[];
  currentSchemaVersion?: number;
  minimumSchemaVersion?: number;
};

const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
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
      database.exec(`
        DROP INDEX IF EXISTS idx_note_links_source;
        DROP INDEX IF EXISTS idx_note_links_target;
      `),
  },
  {
    sourceVersion: 4,
    targetVersion: 5,
    migrate: (database) =>
      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_memo_tags_user_tag
          ON memo_tags(user_id, tag_normalized, tag);
      `),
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
];

export function databasePathFromEnv(env: Record<string, string | undefined> = Bun.env) {
  return env.DATABASE_PATH?.trim() || DEFAULT_DATABASE_PATH;
}

function databaseCacheSizeKiB() {
  const value = Bun.env.XIANGYING_SQLITE_CACHE_KIB?.trim();
  if (!value) return DEFAULT_CACHE_SIZE_KIB;
  const size = Number(value);
  if (!/^\d+$/.test(value) || size < 1 || size > 2_147_483_647)
    throw new Error("XIANGYING_SQLITE_CACHE_KIB 必须为 1 到 2147483647 的整数");
  return size;
}

function databaseMmapSizeBytes() {
  const value = Bun.env.XIANGYING_SQLITE_MMAP_MIB?.trim();
  if (!value) return 0;
  const bytes = Number(value) * 1024 * 1024;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(bytes))
    throw new Error("XIANGYING_SQLITE_MMAP_MIB 必须为可转换为字节的非负整数");
  return bytes;
}

function readSchemaVersion(database: SqliteDatabase) {
  const row = database.query("PRAGMA user_version").get() as
    { user_version: number } | null | undefined;
  return Number(row?.user_version ?? 0);
}

function isEmptyDatabase(database: SqliteDatabase) {
  const row = database
    .query(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type IN ('table', 'view', 'index', 'trigger') AND name NOT GLOB 'sqlite_*'",
    )
    .get() as TableCountRow | null | undefined;
  return Number(row?.count ?? 0) === 0;
}

function schemaVersionError(version: number, currentVersion: number, minimumVersion: number) {
  return new Error(
    `SQLite schema version ${version} is unsupported; this application supports versions ${minimumVersion} through ${currentVersion}.`,
  );
}

function schemaDifference(actual: SqliteDatabase, expected: SqliteDatabase) {
  const actualObjects = snapshotSchema(actual);
  const expectedObjects = snapshotSchema(expected);
  const missing = [...expectedObjects.keys()].filter((key) => !actualObjects.has(key));
  const extra = [...actualObjects.keys()].filter((key) => !expectedObjects.has(key));
  const different = [...expectedObjects.keys()].filter(
    (key) => actualObjects.has(key) && actualObjects.get(key) !== expectedObjects.get(key),
  );
  return { missing, extra, different };
}

function assertSchemaMatches(actual: SqliteDatabase, expected: SqliteDatabase, version: number) {
  const { missing, extra, different } = schemaDifference(actual, expected);
  if (missing.length || extra.length || different.length) {
    const details = [
      missing.length ? `缺失 [${missing.join(", ")}]` : "",
      extra.length ? `多余 [${extra.join(", ")}]` : "",
      different.length ? `定义不一致 [${different.join(", ")}]` : "",
    ]
      .filter(Boolean)
      .join("；");
    throw new Error(
      `SQLite schema version ${version} has drift: ${details}. Database was left unchanged.`,
    );
  }
}

export function reclaimDatabaseSpace(database: SqliteDatabase) {
  try {
    database.exec(`
      INSERT INTO notes_fts(notes_fts) VALUES('optimize');
      INSERT INTO notes_short_fts(notes_short_fts) VALUES('optimize');
      INSERT INTO notes_title_short_fts(notes_title_short_fts) VALUES('optimize');
      INSERT INTO memos_short_fts(memos_short_fts) VALUES('optimize');
      INSERT INTO memos_fts(memos_fts) VALUES('optimize');
    `);
  } catch (error) {
    console.warn("[db] FTS optimize failed; continuing space reclaim", error);
  }
  database.exec("PRAGMA incremental_vacuum;");
  checkpointDatabase(database);
}

export function checkpointDatabase(database: SqliteDatabase) {
  database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
}

function searchIndexRebuildPending(database: SqliteDatabase) {
  return Boolean(
    database
      .query("SELECT 1 FROM app_metadata WHERE key = ? AND value = '1'")
      .get(SEARCH_INDEX_REBUILD_KEY),
  );
}

function markSearchIndexesForRebuild(database: SqliteDatabase) {
  database
    .query(
      "INSERT INTO app_metadata (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(SEARCH_INDEX_REBUILD_KEY);
}

function rebuildSearchIndexes(database: SqliteDatabase) {
  database
    .transaction(() => {
      const missingSearchText = database.query(
        "SELECT id, content_markdown FROM notes WHERE search_text IS NULL AND id > ? ORDER BY id LIMIT 100",
      );
      const updateSearchText = database.query("UPDATE notes SET search_text = ? WHERE id = ?");
      let lastId = "";
      while (true) {
        const notes = missingSearchText.all(lastId) as Array<{
          id: string;
          content_markdown: string;
        }>;
        if (!notes.length) break;
        for (const note of notes)
          updateSearchText.run(searchableNoteTextFromMarkdown(note.content_markdown), note.id);
        lastId = notes[notes.length - 1]!.id;
      }
      const missingMemoSearchText = database.query(
        "SELECT id, content_markdown FROM memos WHERE search_text = '' AND id > ? ORDER BY id LIMIT 100",
      );
      const updateMemoSearchText = database.query("UPDATE memos SET search_text = ? WHERE id = ?");
      let lastMemoId = "";
      while (true) {
        const memos = missingMemoSearchText.all(lastMemoId) as Array<{
          id: string;
          content_markdown: string;
        }>;
        if (!memos.length) break;
        for (const memo of memos)
          updateMemoSearchText.run(searchableTextFromMarkdown(memo.content_markdown), memo.id);
        lastMemoId = memos[memos.length - 1]!.id;
      }
      database.exec("INSERT INTO notes_fts(notes_fts) VALUES('rebuild');");
      database.exec("INSERT INTO memos_fts(memos_fts) VALUES('rebuild');");
      rebuildNoteShortSearchIndex(database);
      rebuildMemoShortSearchIndex(database);
      database.query("DELETE FROM app_metadata WHERE key = ?").run(SEARCH_INDEX_REBUILD_KEY);
    })
    .immediate();
}

export function applyMigrations(
  database: SqliteDatabase,
  migrations: readonly SchemaMigration[] = SCHEMA_MIGRATIONS,
  currentSchemaVersion = CURRENT_SCHEMA_VERSION,
) {
  let version = readSchemaVersion(database);
  if (version > currentSchemaVersion || version < BASELINE_SCHEMA_VERSION) {
    throw schemaVersionError(version, currentSchemaVersion, BASELINE_SCHEMA_VERSION);
  }

  while (version < currentSchemaVersion) {
    const migration = migrations.find((candidate) => candidate.sourceVersion === version);
    if (!migration || migration.targetVersion !== version + 1) {
      throw new Error(`SQLite schema migration ${version} -> ${version + 1} is not registered.`);
    }

    const apply = database.transaction(() => {
      const currentVersion = readSchemaVersion(database);
      if (currentVersion === migration.targetVersion) return;
      if (currentVersion !== migration.sourceVersion)
        throw schemaVersionError(currentVersion, currentSchemaVersion, BASELINE_SCHEMA_VERSION);
      migration.migrate(database);
      database.exec(`PRAGMA user_version = ${migration.targetVersion};`);
    });
    apply.immediate();
    version = readSchemaVersion(database);
  }

  if (version !== currentSchemaVersion)
    throw schemaVersionError(version, currentSchemaVersion, BASELINE_SCHEMA_VERSION);
}

function createSchemaAtVersion(
  schemaSql: string,
  version: number,
  migrations: readonly SchemaMigration[],
  currentSchemaVersion: number,
) {
  const expected = new Database(":memory:");
  try {
    expected.exec(schemaSql);
    if (readSchemaVersion(expected) !== BASELINE_SCHEMA_VERSION) {
      throw new Error(
        `database/schema.sql must set PRAGMA user_version = ${BASELINE_SCHEMA_VERSION}.`,
      );
    }
    if (version > currentSchemaVersion)
      throw schemaVersionError(version, currentSchemaVersion, BASELINE_SCHEMA_VERSION);
    applyMigrations(expected, migrations, version);
    return expected;
  } catch (error) {
    expected.close();
    throw error;
  }
}

export async function createExpectedSchemaDatabase(
  version: number,
  options: DatabaseInitializationOptions = {},
) {
  const schemaPath = options.schemaPath ?? DEFAULT_SCHEMA_PATH;
  const schemaFile = Bun.file(schemaPath);
  if (!(await schemaFile.exists()))
    throw new Error(`SQLite schema baseline not found: ${schemaPath}`);
  return createSchemaAtVersion(
    await schemaFile.text(),
    version,
    options.migrations ?? SCHEMA_MIGRATIONS,
    options.currentSchemaVersion ?? CURRENT_SCHEMA_VERSION,
  );
}

// Older builds could commit part of a fresh initialization before the first user existed.
export function canResumeEmptyInitialization(
  database: SqliteDatabase,
  version: number,
  minimumSchemaVersion = MIN_SUPPORTED_SCHEMA_VERSION,
) {
  return (
    Number.isInteger(version) &&
    version >= BASELINE_SCHEMA_VERSION &&
    version < minimumSchemaVersion &&
    Boolean(
      database.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'users'").get(),
    ) &&
    !database.query("SELECT 1 FROM users LIMIT 1").get() &&
    !database.query("PRAGMA foreign_key_check").get()
  );
}

export async function initializeDatabase(
  database: SqliteDatabase,
  options: DatabaseInitializationOptions = {},
) {
  database.function("search_contains", (text: string, term: string) =>
    searchContains(text, term) ? 1 : 0,
  );
  database.function("search_snippet", searchSnippet);
  const schemaPath = options.schemaPath ?? DEFAULT_SCHEMA_PATH;
  const migrations = options.migrations ?? SCHEMA_MIGRATIONS;
  const currentSchemaVersion = options.currentSchemaVersion ?? CURRENT_SCHEMA_VERSION;
  const minimumSchemaVersion = options.minimumSchemaVersion ?? MIN_SUPPORTED_SCHEMA_VERSION;
  const schemaFile = Bun.file(schemaPath);
  if (!(await schemaFile.exists()))
    throw new Error(`SQLite schema baseline not found: ${schemaPath}`);
  const schemaSql = await schemaFile.text();

  let version = readSchemaVersion(database);
  if (version > currentSchemaVersion)
    throw schemaVersionError(version, currentSchemaVersion, minimumSchemaVersion);
  if (
    version !== 0 &&
    version < minimumSchemaVersion &&
    !canResumeEmptyInitialization(database, version, minimumSchemaVersion)
  )
    throw schemaVersionError(version, currentSchemaVersion, minimumSchemaVersion);

  if (isEmptyDatabase(database) && version === 0) {
    const expectedBaseline = createSchemaAtVersion(
      schemaSql,
      BASELINE_SCHEMA_VERSION,
      migrations,
      currentSchemaVersion,
    );
    try {
      const initialize = database.transaction(() => {
        if (!isEmptyDatabase(database)) return;
        if (readSchemaVersion(database) !== 0)
          throw schemaVersionError(
            readSchemaVersion(database),
            currentSchemaVersion,
            minimumSchemaVersion,
          );
        database.exec(schemaSql);
        assertSchemaMatches(database, expectedBaseline, BASELINE_SCHEMA_VERSION);
        // A fresh database must never be left at an intermediate, unsupported version.
        applyMigrations(database, migrations, currentSchemaVersion);
      });
      initialize.immediate();
      version = readSchemaVersion(database);
    } finally {
      expectedBaseline.close();
    }
  } else if (version === 0) {
    throw schemaVersionError(version, currentSchemaVersion, minimumSchemaVersion);
  }

  if (version < BASELINE_SCHEMA_VERSION || version > currentSchemaVersion) {
    throw schemaVersionError(version, currentSchemaVersion, minimumSchemaVersion);
  }

  const expectedAtStoredVersion = createSchemaAtVersion(
    schemaSql,
    version,
    migrations,
    currentSchemaVersion,
  );
  try {
    assertSchemaMatches(database, expectedAtStoredVersion, version);
    if (version === currentSchemaVersion) return;
  } finally {
    expectedAtStoredVersion.close();
  }

  applyMigrations(database, migrations, currentSchemaVersion);

  const expectedCurrentSchema = createSchemaAtVersion(
    schemaSql,
    currentSchemaVersion,
    migrations,
    currentSchemaVersion,
  );
  try {
    assertSchemaMatches(database, expectedCurrentSchema, currentSchemaVersion);
  } finally {
    expectedCurrentSchema.close();
  }
}

export async function openDatabase(
  databasePath = databasePathFromEnv(),
  options: DatabaseInitializationOptions = {},
) {
  const cacheSizeKiB = databaseCacheSizeKiB();
  const mmapSizeBytes = databaseMmapSizeBytes();
  const resolvedPath = databasePath === ":memory:" ? databasePath : resolve(databasePath);
  if (resolvedPath !== ":memory:") await mkdir(dirname(resolvedPath), { recursive: true });

  const database = new Database(resolvedPath, { create: true });
  try {
    database.exec("PRAGMA busy_timeout = 5000;");
    database.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -${cacheSizeKiB};
      PRAGMA temp_store = MEMORY;
    `);
    await initializeDatabase(database, options);

    const autoVacuumRow = database.query("PRAGMA auto_vacuum;").get() as
      { auto_vacuum: number } | null | undefined;
    const needsAutoVacuum = Number(autoVacuumRow?.auto_vacuum ?? 0) !== 2;
    const needsSearchRebuild = searchIndexRebuildPending(database);
    if (needsAutoVacuum) {
      if (resolvedPath !== ":memory:")
        console.warn("[db] 正在启用 auto_vacuum=INCREMENTAL，首次整理可能需要一些时间");
      // Persist intent before VACUUM: the write can otherwise leave rowids
      // changed while the process dies before the derived indexes are rebuilt.
      markSearchIndexesForRebuild(database);
      database.exec("PRAGMA auto_vacuum = INCREMENTAL;");
      database.exec("VACUUM;");
    }
    if (needsAutoVacuum || needsSearchRebuild) {
      // Full VACUUM is allowed to renumber rowids for tables without an
      // INTEGER PRIMARY KEY. Rebuild the rowid-keyed index in one transaction
      // and clear the marker only after it is consistent.
      rebuildSearchIndexes(database);
    }
    database.exec("PRAGMA journal_mode = WAL;");
    if (mmapSizeBytes > 0 && resolvedPath !== ":memory:")
      database.exec(`PRAGMA mmap_size = ${mmapSizeBytes};`);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
