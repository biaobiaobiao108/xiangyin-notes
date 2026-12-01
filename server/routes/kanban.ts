import type { KanbanCard, KanbanStatus } from "../../shared/types";
import {
  all,
  first,
  json,
  jsonError,
  NOTE_LIST_SELECT,
  now,
  parseIndexedTags,
  readOptionalJson,
  toNote,
  type NoteRow,
  type RouteContext,
  type SqliteDatabase,
  type SqlValue,
  type UserRow,
} from "../core";
import { publishWorkspaceChange } from "../realtime";

type KanbanCardRow = NoteRow & {
  tags_json: string;
  card_note_id: string;
  card_user_id: string;
  card_status: KanbanStatus;
  card_sort_order: number;
  card_created_at: number;
  card_updated_at: number;
};

export const KANBAN_STATUSES = [
  "inbox",
  "doing",
  "done",
] as const satisfies readonly KanbanStatus[];

export function isValidKanbanStatus(value: unknown): value is KanbanStatus {
  return KANBAN_STATUSES.some((status) => status === value);
}

type KanbanCursor = {
  sortOrder: number;
  updatedAt: number;
  noteId: string;
};

function encodeKanbanCursor(cursor: KanbanCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeKanbanCursor(value: string | null): KanbanCursor | null | false {
  if (value === null) return null;
  if (value.length > 1024) return false;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<KanbanCursor>;
    if (
      typeof parsed.sortOrder !== "number" ||
      !Number.isFinite(parsed.sortOrder) ||
      !Number.isSafeInteger(parsed.updatedAt) ||
      typeof parsed.noteId !== "string" ||
      !parsed.noteId
    ) {
      return false;
    }
    return parsed as KanbanCursor;
  } catch {
    return false;
  }
}

const KANBAN_FROM = `
  kanban_cards k
  JOIN notes n ON n.id = k.note_id AND n.user_id = k.user_id
  JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
  LEFT JOIN image_assets a ON a.note_id = n.id AND a.user_id = n.user_id AND a.document_order = 0
`;

function toKanbanCard(row: KanbanCardRow): KanbanCard {
  return {
    noteId: row.card_note_id,
    userId: row.card_user_id,
    status: row.card_status,
    sortOrder: row.card_sort_order,
    createdAt: row.card_created_at,
    updatedAt: row.card_updated_at,
    note: toNote(row, parseIndexedTags(row.tags_json)),
  };
}

function getKanbanCard(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
): KanbanCard | null {
  const row = first<KanbanCardRow>(
    database,
    `
      SELECT
        k.note_id AS card_note_id,
        k.user_id AS card_user_id,
        k.status AS card_status,
        k.sort_order AS card_sort_order,
        k.created_at AS card_created_at,
        k.updated_at AS card_updated_at,
        ${NOTE_LIST_SELECT}
      FROM ${KANBAN_FROM}
      WHERE k.user_id = ? AND k.note_id = ? AND k.status != 'archived' AND n.deleted_at IS NULL
    `,
    userId,
    noteId,
  );
  return row ? toKanbanCard(row) : null;
}

export function insertKanbanCard(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  status: KanbanStatus,
  sortOrder?: number,
) {
  const updatedAt = now();
  const inserted = database
    .query(
      `
      INSERT INTO kanban_cards (note_id, user_id, status, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, COALESCE(?, (
        SELECT COALESCE(MAX(sort_order), 0) + 1000
        FROM kanban_cards WHERE user_id = ? AND status = ?
      )), ?, ?)
      ON CONFLICT(note_id) DO UPDATE SET
        status = excluded.status,
        sort_order = excluded.sort_order,
        created_at = excluded.created_at,
        updated_at = MAX(excluded.updated_at, kanban_cards.updated_at + 1)
      WHERE kanban_cards.user_id = excluded.user_id AND kanban_cards.status = 'archived'
      RETURNING updated_at
    `,
    )
    .get(noteId, userId, status, sortOrder ?? null, userId, status, updatedAt, updatedAt) as {
    updated_at: number;
  } | null;
  return inserted ? { noteId, status, updatedAt: inserted.updated_at } : null;
}

type OrderedCard = { note_id: string; sort_order: number; updated_at: number };

function orderKanbanColumn(
  database: SqliteDatabase,
  userId: string,
  status: KanbanStatus,
  cards: Pick<OrderedCard, "note_id" | "updated_at">[],
) {
  const update = database.query(
    "UPDATE kanban_cards SET status = ?, sort_order = ?, updated_at = ? WHERE note_id = ? AND user_id = ?",
  );
  const timestamp = now();
  cards.forEach((card, position) =>
    update.run(
      status,
      (position + 1) * 1000,
      Math.max(timestamp, card.updated_at + 1),
      card.note_id,
      userId,
    ),
  );
}

function moveKanbanCard(
  database: SqliteDatabase,
  userId: string,
  noteId: string,
  expectedUpdatedAt: number,
  placement: {
    status?: KanbanStatus;
    sortOrder?: number;
    beforeNoteId?: string | null;
    afterNoteId?: string;
  },
) {
  return database
    .transaction(() => {
      const card = getKanbanCard(database, userId, noteId);
      if (!card || card.updatedAt !== expectedUpdatedAt)
        return jsonError(409, "KANBAN_CARD_CHANGED", "看板卡片已变化，请刷新后重试");

      const status = placement.status ?? card.status;
      const { beforeNoteId, afterNoteId } = placement;
      const updatePosition = (sortOrder: number) => {
        database
          .query(
            "UPDATE kanban_cards SET status = ?, sort_order = ?, updated_at = ? WHERE note_id = ? AND user_id = ?",
          )
          .run(status, sortOrder, Math.max(now(), expectedUpdatedAt + 1), noteId, userId);
        return json({ card: getKanbanCard(database, userId, noteId) });
      };
      if (beforeNoteId === undefined && afterNoteId === undefined)
        return updatePosition(placement.sortOrder ?? card.sortOrder);

      const column = `
      SELECT k.note_id, k.sort_order, k.updated_at
      FROM kanban_cards k JOIN notes n ON n.id = k.note_id AND n.user_id = k.user_id
      JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
      WHERE k.user_id = ? AND k.status = ? AND k.note_id != ? AND n.deleted_at IS NULL
    `;
      const params = [userId, status, noteId];
      const referenceId = afterNoteId ?? beforeNoteId;
      const reference = referenceId
        ? first<OrderedCard>(database, `${column} AND k.note_id = ?`, ...params, referenceId)
        : null;
      if (referenceId && !reference)
        return jsonError(409, "KANBAN_POSITION_CHANGED", "参照卡片不在目标列，请刷新后重试");

      const forwardOrder = "ORDER BY k.sort_order ASC, k.updated_at DESC, k.note_id ASC";
      const reverseOrder = "ORDER BY k.sort_order DESC, k.updated_at ASC, k.note_id DESC";
      const neighbor = (card: OrderedCard, forward: boolean) =>
        first<OrderedCard>(
          database,
          `${column} AND (k.sort_order, -k.updated_at, k.note_id) ${forward ? ">" : "<"} (?, ?, ?)
           ${forward ? forwardOrder : reverseOrder} LIMIT 1`,
          ...params,
          card.sort_order,
          -card.updated_at,
          card.note_id,
        );
      const anchor = reference && afterNoteId ? neighbor(reference, true) : reference;
      const previous = reference
        ? afterNoteId
          ? reference
          : neighbor(reference, false)
        : first<OrderedCard>(database, `${column} ${reverseOrder} LIMIT 1`, ...params);
      const sortOrder = anchor
        ? previous
          ? previous.sort_order / 2 + anchor.sort_order / 2
          : anchor.sort_order - 1000
        : (previous?.sort_order ?? 0) + 1000;
      if (
        Number.isFinite(sortOrder) &&
        (!previous || sortOrder > previous.sort_order) &&
        (!anchor || sortOrder < anchor.sort_order)
      )
        return updatePosition(sortOrder);

      const cards = all<OrderedCard>(database, `${column} ${forwardOrder}`, ...params);
      const index = anchor
        ? cards.findIndex((entry) => entry.note_id === anchor.note_id)
        : cards.length;
      cards.splice(index, 0, {
        note_id: noteId,
        sort_order: sortOrder,
        updated_at: expectedUpdatedAt,
      });
      orderKanbanColumn(database, userId, status, cards);
      return json({ card: getKanbanCard(database, userId, noteId), reordered: true });
    })
    .immediate();
}

export async function handleKanbanRoute(
  ctx: RouteContext,
  user: UserRow,
): Promise<Response | null> {
  const { request, url, method, segments, options } = ctx;
  const { database } = options;
  const resource = segments[0] ?? "";
  const id = segments[1] ?? "";
  const subId = segments[2] ?? "";

  if (resource !== "kanban") return null;

  // GET /api/kanban or GET /api/kanban/cards
  if ((!id || id === "cards") && method === "GET") {
    const notebookId = url.searchParams.get("notebookId");
    const noteId = url.searchParams.get("noteId");
    const status = url.searchParams.get("status");

    if (status && !isValidKanbanStatus(status)) {
      return jsonError(400, "INVALID_ARGUMENT", "状态无效");
    }

    const limitValue = url.searchParams.get("limit");
    let limit: number | null = null;
    if (limitValue !== null) {
      const parsed = Number(limitValue);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
        return jsonError(400, "INVALID_ARGUMENT", "limit 必须为 1 到 100 之间的整数");
      }
      limit = parsed;
    }

    const cursor = decodeKanbanCursor(url.searchParams.get("cursor"));
    if (cursor === false) {
      return jsonError(400, "INVALID_ARGUMENT", "看板分页游标无效");
    }

    const conditions: string[] = ["k.user_id = ?", "n.deleted_at IS NULL"];
    const params: SqlValue[] = [user.id];

    if (notebookId) {
      conditions.push("n.notebook_id = ?");
      params.push(notebookId);
    }

    if (noteId) {
      conditions.push("k.note_id = ?");
      params.push(noteId);
    }

    if (status) {
      conditions.push("k.status = ?");
      params.push(status);
    } else {
      conditions.push("k.status != 'archived'");
    }

    const totalRow = first<{ count: number }>(
      database,
      `SELECT count(*) AS count FROM ${KANBAN_FROM} WHERE ${conditions.join(" AND ")}`,
      ...params,
    );
    const total = totalRow?.count ?? 0;

    const queryConditions = [...conditions];
    const queryParams: SqlValue[] = [...params];

    if (cursor) {
      queryConditions.push(`(
        k.sort_order > ?
        OR (k.sort_order = ? AND k.updated_at < ?)
        OR (k.sort_order = ? AND k.updated_at = ? AND k.note_id > ?)
      )`);
      queryParams.push(
        cursor.sortOrder,
        cursor.sortOrder,
        cursor.updatedAt,
        cursor.sortOrder,
        cursor.updatedAt,
        cursor.noteId,
      );
    }

    if (limit !== null) {
      const rows = all<KanbanCardRow>(
        database,
        `
          SELECT
            k.note_id AS card_note_id,
            k.user_id AS card_user_id,
            k.status AS card_status,
            k.sort_order AS card_sort_order,
            k.created_at AS card_created_at,
            k.updated_at AS card_updated_at,
            ${NOTE_LIST_SELECT}
          FROM ${KANBAN_FROM}
          WHERE ${queryConditions.join(" AND ")}
          ORDER BY k.sort_order ASC, k.updated_at DESC, k.note_id ASC
          LIMIT ?
        `,
        ...queryParams,
        limit + 1,
      );
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const lastRow = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRow
          ? encodeKanbanCursor({
              sortOrder: lastRow.card_sort_order,
              updatedAt: lastRow.card_updated_at,
              noteId: lastRow.card_note_id,
            })
          : null;

      return json({
        cards: pageRows.map(toKanbanCard),
        total,
        hasMore,
        nextCursor,
      });
    }

    const rows = all<KanbanCardRow>(
      database,
      `
        SELECT
          k.note_id AS card_note_id,
          k.user_id AS card_user_id,
          k.status AS card_status,
          k.sort_order AS card_sort_order,
          k.created_at AS card_created_at,
          k.updated_at AS card_updated_at,
          ${NOTE_LIST_SELECT}
        FROM ${KANBAN_FROM}
        WHERE ${queryConditions.join(" AND ")}
        ORDER BY k.sort_order ASC, k.updated_at DESC, k.note_id ASC
      `,
      ...queryParams,
    );

    return json({
      cards: rows.map(toKanbanCard),
      total,
      hasMore: false,
      nextCursor: null,
    });
  }

  // POST /api/kanban/cards
  if ((!id || id === "cards") && method === "POST") {
    const bodyResult = await readOptionalJson<{
      noteId?: unknown;
      status?: KanbanStatus;
      sortOrder?: number;
    }>(request, 64 * 1024);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.value;

    const noteId = typeof body?.noteId === "string" ? body.noteId.trim() : "";
    if (!noteId) {
      return jsonError(400, "INVALID_ARGUMENT", "noteId 不能为空");
    }

    const status: KanbanStatus = body?.status ?? "inbox";
    if (!isValidKanbanStatus(status)) {
      return jsonError(400, "INVALID_ARGUMENT", "状态无效");
    }

    const result = database
      .transaction(() => {
        const note = first(
          database,
          `SELECT n.id FROM notes n JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
           WHERE n.id = ? AND n.user_id = ? AND n.deleted_at IS NULL`,
          noteId,
          user.id,
        );
        if (!note) return jsonError(404, "NOT_FOUND", "笔记不存在或已删除");
        const requestedOrder = body?.sortOrder;
        if (
          requestedOrder !== undefined &&
          (typeof requestedOrder !== "number" || !Number.isFinite(requestedOrder))
        ) {
          return jsonError(400, "INVALID_ARGUMENT", "排序值无效");
        }
        const sortOrder = requestedOrder;
        const inserted = insertKanbanCard(database, user.id, noteId, status, sortOrder);
        const card = getKanbanCard(database, user.id, noteId);
        if (!card) return jsonError(404, "NOT_FOUND", "看板卡片不存在");
        return inserted
          ? json({ card }, 201)
          : json({ error: { code: "KANBAN_CARD_EXISTS", message: "笔记已在看板中" }, card }, 409);
      })
      .immediate();
    if (result.status === 201) {
      publishWorkspaceChange(options, user.id, { resource: "notes", noteId }, request);
    }
    return result;
  }

  // PATCH /api/kanban/cards/:noteId
  if (id === "cards" && subId && method === "PATCH") {
    const noteId = subId;
    const bodyResult = await readOptionalJson<{
      status?: KanbanStatus;
      sortOrder?: number;
      expectedUpdatedAt?: unknown;
      beforeNoteId?: unknown;
      afterNoteId?: unknown;
    }>(request, 64 * 1024);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.value;

    const expected = body?.expectedUpdatedAt;
    if (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0) {
      return jsonError(400, "INVALID_ARGUMENT", "expectedUpdatedAt 必填且必须是非负整数");
    }

    if (body?.status !== undefined && !isValidKanbanStatus(body.status)) {
      return jsonError(400, "INVALID_ARGUMENT", "状态无效");
    }
    const beforeNoteId = body?.beforeNoteId;
    if (beforeNoteId !== undefined && beforeNoteId !== null && typeof beforeNoteId !== "string")
      return jsonError(400, "INVALID_ARGUMENT", "排序位置无效");
    const afterNoteId = body?.afterNoteId;
    if (
      afterNoteId !== undefined &&
      (typeof afterNoteId !== "string" || beforeNoteId !== undefined)
    )
      return jsonError(400, "INVALID_ARGUMENT", "排序位置无效");
    if (
      beforeNoteId === noteId ||
      beforeNoteId === "" ||
      afterNoteId === noteId ||
      afterNoteId === ""
    )
      return jsonError(400, "INVALID_ARGUMENT", "请指定另一张卡片作为排序参照");
    const sortOrder = body?.sortOrder;
    if (sortOrder !== undefined && (typeof sortOrder !== "number" || !Number.isFinite(sortOrder)))
      return jsonError(400, "INVALID_ARGUMENT", "排序值无效");

    const result = moveKanbanCard(database, user.id, noteId, expected, {
      status: body?.status,
      sortOrder,
      beforeNoteId,
      afterNoteId,
    });
    if (result.ok) publishWorkspaceChange(options, user.id, { resource: "notes", noteId }, request);
    return result;
  }

  // DELETE /api/kanban/cards/:noteId
  if (id === "cards" && subId && method === "DELETE") {
    const noteId = subId;
    const bodyResult = await readOptionalJson<{ expectedUpdatedAt?: unknown }>(request, 1024);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.value;
    if (!Number.isSafeInteger(body?.expectedUpdatedAt) || (body!.expectedUpdatedAt as number) < 0)
      return jsonError(400, "INVALID_ARGUMENT", "expectedUpdatedAt 必填且必须是非负整数");
    // Keep the last token so a stale removal cannot affect a re-added card.
    const removed = database
      .query(
        `
        UPDATE kanban_cards SET status = 'archived'
        WHERE note_id = ? AND user_id = ? AND updated_at = ? AND status != 'archived'
        AND EXISTS (
          SELECT 1 FROM notes n JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
          WHERE n.id = kanban_cards.note_id AND n.user_id = kanban_cards.user_id AND n.deleted_at IS NULL
        )
      `,
      )
      .run(noteId, user.id, body!.expectedUpdatedAt as number);
    if (!removed.changes)
      return jsonError(409, "KANBAN_CARD_CHANGED", "看板卡片已变化，请刷新后重试");

    if (options.realtime) {
      publishWorkspaceChange(options, user.id, { resource: "notes", noteId }, request);
    }
    return json({ ok: true, noteId });
  }

  return null;
}
