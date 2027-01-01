import { countBody, existingCount, recordDelta } from "../word-count";
import {
  InvalidNoteAssetsError,
  type NoteRow,
  now,
  syncNoteTags,
  type SqliteDatabase,
  type SqlValue,
} from "../core";
import {
  extractNoteAssetReferences,
  syncNoteAssetReferences,
  type NoteAssetReferences,
} from "../note-assets";
import { syncNoteLinks } from "../note-links";
import { normalizeNoteId } from "../../shared/note-id";
import { extractMarkdownTasks, type MarkdownTask } from "../../shared/tasks";
import {
  searchableNoteTextFromMarkdown,
  syncNoteContentShortSearchTerms,
  syncNoteTitleShortSearchTerms,
} from "../note-search";
import { normalizeSearchTitle } from "../search-text";
import type { Lexer } from "marked";
import { lexXiangyingMarkdown, type MarkdownTokens } from "../../shared/markdown-lexer";

/**
 * Bulk-clear tasks for a set of notes owned by the user, adjusting the
 * per-notebook task counts in one aggregate statement. Used when notes are
 * about to be deleted permanently (or on trash-empty): per-note sync would
 * run queries per note even to remove an empty task list, which is exactly
 * the slow path for tens of thousands of trashed notes. Notes are deleted
 * by the caller in the same transaction; counts are adjusted here from the
 * rows that actually exist. Passing noteIds=null targets all trashed notes.
 * A count underflow means the denormalised counter was already corrupt;
 * fail the transaction rather than persist a wrong count.
 */
export function clearTasksForNotes(
  database: SqliteDatabase,
  userId: string,
  noteIds: readonly string[] | null,
) {
  const scope = noteIds
    ? "note_id IN (SELECT value FROM json_each(?))"
    : "note_id IN (SELECT id FROM notes WHERE user_id = ? AND deleted_at IS NOT NULL)";
  const params: [string, string] = noteIds ? [userId, JSON.stringify(noteIds)] : [userId, userId];
  const hasTasks = database
    .query<{ found: number }, [string, string]>(
      `SELECT EXISTS(SELECT 1 FROM note_tasks WHERE user_id = ? AND ${scope}) AS found`,
    )
    .get(...params);
  if (!Number(hasTasks?.found)) return;
  const deltas = database
    .query<{ notebook_id: string; done: number; count: number }, [string, string]>(
      `SELECT notebook_id, done, COUNT(*) AS count FROM note_tasks WHERE user_id = ? AND ${scope} GROUP BY notebook_id, done`,
    )
    .all(...params);
  const decrement = database.query(
    "UPDATE note_task_counts SET task_count = task_count - ? WHERE user_id = ? AND notebook_id = ? AND done = ? AND task_count > ?",
  );
  const currentCount = database.query<{ task_count: number }, [string, string, number]>(
    "SELECT task_count FROM note_task_counts WHERE user_id = ? AND notebook_id = ? AND done = ?",
  );
  const deleteCount = database.query(
    "DELETE FROM note_task_counts WHERE user_id = ? AND notebook_id = ? AND done = ?",
  );
  for (const delta of deltas) {
    // task_count has a CHECK (> 0): a group drained to zero must delete its
    // row instead of updating to 0, mirroring syncParsedTasks.
    const existing = currentCount.get(userId, delta.notebook_id, delta.done);
    if (!existing || existing.task_count < delta.count)
      throw new Error("note-task-count-index-corrupt");
    if (existing.task_count === delta.count) deleteCount.run(userId, delta.notebook_id, delta.done);
    else decrement.run(delta.count, userId, delta.notebook_id, delta.done, delta.count);
  }
  database.query(`DELETE FROM note_tasks WHERE user_id = ? AND ${scope}`).run(...params);
}

export function syncNoteTasks(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  notebookId: string,
  createdAt: number,
  contentMarkdown: string,
  parsedTokens?: ReturnType<Lexer["lex"]>,
) {
  return syncParsedTasks(
    database,
    userId,
    noteId,
    notebookId,
    createdAt,
    extractMarkdownTasks(contentMarkdown, parsedTokens),
  );
}

export function syncParsedTasks(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  notebookId: string,
  createdAt: number,
  tasks: MarkdownTask[],
) {
  const deltas = new Map<string, { notebookId: string; done: number; count: number }>();
  const addDelta = (targetNotebookId: string, done: number, count: number) => {
    const key = `${targetNotebookId}\0${done}`;
    const delta = deltas.get(key);
    if (delta) delta.count += count;
    else deltas.set(key, { notebookId: targetNotebookId, done, count });
  };

  const existingTasks = database
    .query(
      "SELECT notebook_id, ordinal, depth, text, done FROM note_tasks WHERE note_id = ? AND user_id = ? ORDER BY ordinal",
    )
    .all(noteId, userId) as Array<{
    notebook_id: string;
    ordinal: number;
    depth: number;
    text: string;
    done: number;
  }>;
  if (
    existingTasks.length === tasks.length &&
    tasks.every((task, index) => {
      const old = existingTasks[index];
      return (
        old.notebook_id === notebookId &&
        old.ordinal === task.ordinal &&
        old.depth === task.depth &&
        old.text === task.text &&
        old.done === Number(task.completed)
      );
    })
  )
    return;
  for (const task of existingTasks) addDelta(task.notebook_id, task.done, -1);
  for (const task of tasks) addDelta(notebookId, task.completed ? 1 : 0, 1);

  // 用户维度的排序索引会逐篇扫描全部任务。按 (note_id, ordinal) 定位本篇任务。
  if (existingTasks.length)
    database
      .query(
        "DELETE FROM note_tasks INDEXED BY sqlite_autoindex_note_tasks_1 WHERE note_id = ? AND user_id = ?",
      )
      .run(noteId, userId);
  const updateTaskCount = database.query(
    "INSERT INTO note_task_counts (user_id, notebook_id, done, task_count) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, notebook_id, done) DO UPDATE SET task_count = excluded.task_count",
  );
  for (const delta of deltas.values()) {
    if (delta.count === 0) continue;
    const existing = database
      .query(
        "SELECT task_count FROM note_task_counts WHERE user_id = ? AND notebook_id = ? AND done = ?",
      )
      .get(userId, delta.notebookId, delta.done) as { task_count: number } | null;
    const nextCount = Number(existing?.task_count ?? 0) + delta.count;
    if (nextCount < 0) throw new Error("note-task-count-index-corrupt");
    if (nextCount === 0) {
      database
        .query("DELETE FROM note_task_counts WHERE user_id = ? AND notebook_id = ? AND done = ?")
        .run(userId, delta.notebookId, delta.done);
    } else {
      updateTaskCount.run(userId, delta.notebookId, delta.done, nextCount);
    }
  }

  const insertTask = database.query(
    "INSERT INTO note_tasks (note_id, user_id, notebook_id, ordinal, depth, text, done, sort_created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const task of tasks) {
    insertTask.run(
      noteId,
      userId,
      notebookId,
      task.ordinal,
      task.depth,
      task.text,
      task.completed ? 1 : 0,
      -createdAt,
    );
  }
}

export function createNote(
  database: SqliteDatabase,
  userId: string,
  notebookId: string,
  title: string,
  contentMarkdown: string,
  requestedId?: string,
  assetReferences?: NoteAssetReferences,
  parsedTokens?: MarkdownTokens,
) {
  const id = normalizeNoteId(requestedId ?? crypto.randomUUID());
  const createdAt = now();
  const tokens = parsedTokens ?? lexXiangyingMarkdown(contentMarkdown);
  const searchText = searchableNoteTextFromMarkdown(contentMarkdown, tokens);
  const words = countBody(contentMarkdown, tokens);
  const transaction = database.transaction(() => {
    database
      .query(
        "INSERT INTO notes (id, user_id, notebook_id, title, title_normalized, content_markdown, search_text, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
      )
      .run(
        id,
        userId,
        notebookId,
        title,
        normalizeSearchTitle(title),
        contentMarkdown,
        searchText,
        words,
        createdAt,
        createdAt,
      );
    recordDelta(database, userId, words);
    if (
      !syncNoteAssetReferences(
        database,
        userId,
        id,
        assetReferences ?? extractNoteAssetReferences(contentMarkdown, tokens),
      )
    )
      throw new Error("invalid-note-assets");
    syncNoteTags(database, userId, id, contentMarkdown);
    syncNoteContentShortSearchTerms(database, userId, id, searchText);
    syncNoteTitleShortSearchTerms(database, userId, id, title);
    syncNoteLinks(database, userId, id, contentMarkdown);
    syncNoteTasks(database, userId, id, notebookId, createdAt, contentMarkdown, tokens);
  });
  transaction.immediate();
  return id;
}

export function prepareNoteContent(markdown: string) {
  const tokens = lexXiangyingMarkdown(markdown);
  return {
    tokens,
    assets: extractNoteAssetReferences(markdown, tokens),
    searchText: searchableNoteTextFromMarkdown(markdown, tokens),
    words: countBody(markdown, tokens),
  };
}

export function updateNoteInTransaction(
  database: SqliteDatabase,
  current: NoteRow,
  userId: string,
  title: string,
  contentMarkdown: string,
  notebookId: string,
  isFavorite: number,
  deletedAt: number | null,
  prepared?: ReturnType<typeof prepareNoteContent>,
) {
  const titleChanged = current.title !== title;
  const contentChanged = current.content_markdown !== contentMarkdown;
  const notebookChanged = current.notebook_id !== notebookId;
  const deletedChanged = current.deleted_at !== deletedAt;
  const updatedAt = titleChanged || contentChanged ? now() : current.updated_at;
  const content = contentChanged ? (prepared ?? prepareNoteContent(contentMarkdown)) : undefined;

  const before = contentChanged || deletedChanged ? existingCount(database, current.id) : 0;
  const after = content?.words ?? before;
  const fields = ["notebook_id = ?", "is_favorite = ?", "version = version + 1", "updated_at = ?"];
  const values: SqlValue[] = [notebookId, isFavorite, updatedAt];
  if (deletedChanged) {
    fields.push("deleted_at = ?");
    values.push(deletedAt);
  }
  if (titleChanged) {
    fields.push("title = ?", "title_normalized = ?");
    values.push(title, normalizeSearchTitle(title));
  }
  if (content) {
    fields.push("word_count = ?");
    values.push(after);
    fields.push("content_markdown = ?");
    values.push(contentMarkdown);
    fields.push("search_text = ?");
    values.push(content.searchText);
  }
  const updated = database
    .query(
      `UPDATE notes SET ${fields.join(", ")} WHERE id = ? AND user_id = ? AND version = ? RETURNING id`,
    )
    .get(...values, current.id, userId, current.version) as { id: string } | null;
  if (!updated) return false;
  recordDelta(
    database,
    userId,
    (deletedAt === null ? after : 0) - (current.deleted_at === null ? before : 0),
  );
  if (titleChanged && !deletedChanged && deletedAt === null)
    syncNoteTitleShortSearchTerms(database, userId, current.id, title);
  if (content && !deletedChanged && deletedAt === null)
    syncNoteContentShortSearchTerms(database, userId, current.id, content.searchText);
  if (deletedChanged && deletedAt === null) {
    const restoredText =
      content?.searchText ??
      (
        database
          .query(
            "SELECT COALESCE(search_text, content_markdown) AS text FROM notes WHERE id = ? AND user_id = ?",
          )
          .get(current.id, userId) as { text: string }
      ).text;
    syncNoteContentShortSearchTerms(database, userId, current.id, restoredText);
    syncNoteTitleShortSearchTerms(database, userId, current.id, title);
  }
  if (content && !syncNoteAssetReferences(database, userId, current.id, content.assets))
    throw new InvalidNoteAssetsError();
  if (contentChanged || notebookChanged || deletedChanged) {
    syncNoteTasks(
      database,
      userId,
      current.id,
      notebookId,
      current.created_at,
      deletedAt === null ? contentMarkdown : "",
      deletedAt === null ? content?.tokens : undefined,
    );
  }
  if (contentChanged) {
    syncNoteTags(database, userId, current.id, contentMarkdown);
    syncNoteLinks(database, userId, current.id, contentMarkdown);
  }

  return true;
}

export function updateNote(
  database: SqliteDatabase,
  current: NoteRow,
  userId: string,
  title: string,
  contentMarkdown: string,
  notebookId: string,
  isFavorite: number,
  deletedAt: number | null,
) {
  return database
    .transaction(() =>
      updateNoteInTransaction(
        database,
        current,
        userId,
        title,
        contentMarkdown,
        notebookId,
        isFavorite,
        deletedAt,
      ),
    )
    .immediate();
}
