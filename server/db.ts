import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { snapshotSchema } from "./schema-snapshot";
import { rebuildNoteShortSearchIndex, searchableNoteTextFromMarkdown } from "./note-search";
import { rebuildMemoShortSearchIndex } from "./memo-search";
import { searchContains, searchableTextFromMarkdown, searchSnippet } from "./search-text";
import {
  BASELINE_SCHEMA_VERSION,
  CURRENT_SCHEMA_VERSION,
  MIN_SUPPORTED_SCHEMA_VERSION,
  NOTE_SEARCH_REVISION_KEY,
  SCHEMA_MIGRATIONS,
  SEARCH_INDEX_REBUILD_KEY,
  type SchemaMigration,
} from "./schema-migrations";

export {
  CURRENT_SCHEMA_VERSION,
  MIN_SUPPORTED_SCHEMA_VERSION,
  NOTE_SEARCH_REVISION_KEY,
  SEARCH_INDEX_REBUILD_KEY,
};
export type { SchemaMigration };

const DEFAULT_DATABASE_PATH = "./data/xiangying-notes.sqlite";
const DEFAULT_SCHEMA_PATH = "./database/schema.sql";
const DEFAULT_CACHE_SIZE_KIB = 20_000;

type TableCountRow = {
  count: number;
};

export type SqliteDatabase = Database;

export type DatabaseInitializationOptions = {
  schemaPath?: string;
  migrations?: readonly SchemaMigration[];
  currentSchemaVersion?: number;
  minimumSchemaVersion?: number;
};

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
      INSERT INTO semantic_structured_fts(semantic_structured_fts) VALUES('optimize');
    `);
  } catch (error) {
    console.warn("[db] FTS optimize failed; continuing space reclaim", error);
  }
  database.exec("PRAGMA incremental_vacuum;");
  checkpointDatabase(database);
}

// Returns freed pages to the OS without a full VACUUM. Runs FTS optimize only
// when a meaningful share of the file is free pages, and caps pages per call
// so startup and delete paths stay responsive.
export function maybeReclaimDatabaseSpace(database: SqliteDatabase) {
  const pageCount = Number(
    (database.query("PRAGMA page_count").get() as { page_count: number } | null)?.page_count ?? 0,
  );
  const freelist = Number(
    (database.query("PRAGMA freelist_count").get() as { freelist_count: number } | null)
      ?.freelist_count ?? 0,
  );
  if (freelist < 1024 || freelist <= pageCount * 0.1) return;
  try {
    database.exec(`
      INSERT INTO notes_fts(notes_fts) VALUES('optimize');
      INSERT INTO notes_short_fts(notes_short_fts) VALUES('optimize');
      INSERT INTO notes_title_short_fts(notes_title_short_fts) VALUES('optimize');
      INSERT INTO memos_short_fts(memos_short_fts) VALUES('optimize');
      INSERT INTO memos_fts(memos_fts) VALUES('optimize');
      INSERT INTO semantic_structured_fts(semantic_structured_fts) VALUES('optimize');
    `);
  } catch (error) {
    console.warn("[db] FTS optimize failed; continuing space reclaim", error);
  }
  let remaining = Math.min(freelist, 2048);
  while (remaining > 0) {
    database.exec("PRAGMA incremental_vacuum(256);");
    remaining -= 256;
  }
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
    database.exec("PRAGMA wal_autocheckpoint = 256;");
    if (mmapSizeBytes > 0 && resolvedPath !== ":memory:")
      database.exec(`PRAGMA mmap_size = ${mmapSizeBytes};`);
    maybeReclaimDatabaseSpace(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
