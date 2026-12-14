import { NOTE_SEARCH_REVISION_KEY, type SqliteDatabase } from "../db";
import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  parseIndexedTags,
  toNote,
  json,
  jsonError,
  readJson,
  type RouteContext,
  type NoteRow,
  type SqlValue,
} from "../core";
import { calendarDayFormatter, parseTimeZone } from "./memo-list";
import { NOTE_ID_PATTERN, normalizeNoteId } from "../../shared/note-id";

function summaries({ options: { database } }: RouteContext, user: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = database
    .query<NoteRow & { tags_json: string }, SqlValue[]>(
      "SELECT " +
        NOTE_LIST_SELECT +
        " FROM " +
        NOTE_FROM +
        " WHERE n.user_id=? AND n.deleted_at IS NULL AND n.id IN (" +
        ids.map(() => "?").join(",") +
        ")",
    )
    .all(user, ...ids);
  const notes = new Map(rows.map((row) => [row.id, toNote(row, parseIndexedTags(row.tags_json))]));
  return ids.flatMap((id) => notes.get(id) ?? []);
}

export async function recentNotes(ctx: RouteContext, user: string) {
  const input = await readJson<{ ids?: unknown }>(ctx.request, 4096);
  if (
    !Array.isArray(input?.ids) ||
    input.ids.length > 30 ||
    input.ids.some((id) => typeof id !== "string" || !NOTE_ID_PATTERN.test(id))
  )
    return jsonError(400, "INVALID_ARGUMENT", "笔记列表无效");
  return json({
    notes: summaries(ctx, user, [...new Set<string>(input.ids.map(normalizeNoteId))]),
  });
}

// 每个数据库只保留最近一次回顾的候选，避免按任意时区无限累积。
const reviews = new WeakMap<
  SqliteDatabase,
  {
    user: string;
    today: string;
    zone: string;
    revision: string;
    anniversary: string[];
    older: string[];
  }
>();

function reviewCandidates(
  database: SqliteDatabase,
  user: string,
  today: string,
  zone: string,
  format: (time: number) => string,
) {
  const revision = database
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key=?")
    .get(NOTE_SEARCH_REVISION_KEY)?.value;
  const cached = reviews.get(database);
  if (
    cached &&
    cached.user === user &&
    cached.today === today &&
    cached.zone === zone &&
    cached.revision === revision
  )
    return cached;
  const cutoff = new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0, 10);
  const anniversary: string[] = [],
    older: string[] = [];
  const rows = database.query<{ id: string; created_at: number }, [string, number]>(
    "SELECT id,created_at FROM notes WHERE user_id=? AND deleted_at IS NULL AND created_at<? AND (trim(title) NOT IN ('','未命名笔记') OR length(trim(content_markdown, char(9,10,13,32)))>0) ORDER BY created_at DESC,id DESC",
  );
  for (const row of rows.iterate(user, Date.parse(cutoff) / 1000 + 86400)) {
    const date = format(row.created_at * 1000);
    if (date >= cutoff) continue;
    if (date.slice(5) === today.slice(5)) anniversary.push(row.id);
    else older.push(row.id);
  }

  const candidates = { anniversary, older };
  if (revision !== undefined) reviews.set(database, { user, today, zone, revision, ...candidates });
  return candidates;
}
export function reviewNote(ctx: RouteContext, user: string) {
  const params = ctx.url.searchParams;
  const zone = parseTimeZone(params.get("timeZone"));
  const offset = Number(params.get("offset") ?? 0);
  if (!zone || !Number.isSafeInteger(offset) || offset < 0)
    return jsonError(400, "INVALID_ARGUMENT", "回顾参数无效");
  const format = calendarDayFormatter(zone);
  const today = format(Date.now());
  const { anniversary, older } = reviewCandidates(ctx.options.database, user, today, zone, format);
  const total = anniversary.length + older.length;
  const index = total ? offset % total : 0;
  const seed = Date.parse(today) / 86400000;
  const id =
    index < anniversary.length
      ? anniversary[(seed + index) % anniversary.length]
      : older[(seed + index - anniversary.length) % older.length];
  return json({ note: id ? summaries(ctx, user, [id])[0] : null, total });
}
