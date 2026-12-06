import type { Note } from "../../../shared/types";
import { createUuid } from "../../uuid";
import type { NoteDraft } from "../helpers";

export const DRAFT_RECOVERY_KEY_PREFIX = "xiangying_note_draft_recovery:";
export const MAX_DRAFT_RECOVERY_BYTES = 8 * 1024 * 1024;
const RECOVERY_UPDATED_AT_FIELD = "__xiangyingRecoveryUpdatedAt";
export const MISSING_DRAFT_PREVIEW_LIMIT = 180;
let lastRecoveryUpdatedAt = 0;

// A duplicated tab can inherit sessionStorage. Use a distinct ID for each
// loaded document and discover earlier copies when reopening a note.
const recoverySessionId = createUuid();

export type ParsedDraftRecovery = { draft: NoteDraft; updatedAt: number };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function fingerprint(serialized: string) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < serialized.length; index += 1) {
    const code = serialized.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ (code + index), 0x85ebca6b);
  }
  return `${serialized.length}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
}

export function draftRecoveryNoteKey(userId: string, noteId: string) {
  return `${DRAFT_RECOVERY_KEY_PREFIX}${userId}:${noteId}`;
}

export function draftRecoveryStorageKey(userId: string, noteId: string) {
  return `${draftRecoveryNoteKey(userId, noteId)}:${recoverySessionId}`;
}

export function noteMatchesDraft(note: Note, draft: NoteDraft) {
  return (
    note.id === draft.id &&
    note.version >= draft.version &&
    note.title === (draft.title.trim() ? draft.title : "") &&
    note.contentMarkdown === draft.contentMarkdown &&
    note.notebookId === draft.notebookId &&
    note.isFavorite === draft.isFavorite &&
    Boolean(note.deletedAt) === Boolean(draft.deletedAt)
  );
}

export function serializeDraftRecovery(draft: NoteDraft) {
  try {
    const serialized = JSON.stringify(draft);
    if (new TextEncoder().encode(serialized).byteLength > MAX_DRAFT_RECOVERY_BYTES) return null;
    return serialized;
  } catch {
    return null;
  }
}

export function serializeStoredDraftRecovery(draft: NoteDraft) {
  try {
    // Date.now() alone can repeat within a millisecond and let an older copy
    // win recovery selection. Keep writes from this tab strictly ordered.
    lastRecoveryUpdatedAt = Math.max(
      Date.now() * 1000 + Math.floor(Math.random() * 1000),
      lastRecoveryUpdatedAt + 1,
    );
    const serialized = JSON.stringify({
      ...draft,
      [RECOVERY_UPDATED_AT_FIELD]: lastRecoveryUpdatedAt,
    });
    if (new TextEncoder().encode(serialized).byteLength > MAX_DRAFT_RECOVERY_BYTES) return null;
    return serialized;
  } catch {
    return null;
  }
}

export function parseDraftRecoveryRecord(serialized: string, noteId: string) {
  // A draft can exceed the server's save limit while the user is editing.
  if (
    serialized.length > MAX_DRAFT_RECOVERY_BYTES ||
    (serialized.length > MAX_DRAFT_RECOVERY_BYTES / 3 &&
      new TextEncoder().encode(serialized).byteLength > MAX_DRAFT_RECOVERY_BYTES)
  )
    return null;
  try {
    const value: unknown = JSON.parse(serialized);
    if (!isRecord(value)) return null;
    if (
      value.id !== noteId ||
      typeof value.title !== "string" ||
      value.title.length > 200 ||
      typeof value.contentMarkdown !== "string" ||
      typeof value.notebookId !== "string" ||
      typeof value.isFavorite !== "boolean"
    )
      return null;
    if (
      typeof value.version !== "number" ||
      !Number.isSafeInteger(value.version) ||
      value.version < 1
    )
      return null;
    if (
      value.deletedAt !== null &&
      (typeof value.deletedAt !== "number" || !Number.isSafeInteger(value.deletedAt))
    )
      return null;
    const updatedAt = value[RECOVERY_UPDATED_AT_FIELD];
    return {
      draft: {
        id: value.id,
        version: value.version,
        title: value.title,
        contentMarkdown: value.contentMarkdown,
        notebookId: value.notebookId,
        isFavorite: value.isFavorite,
        deletedAt: value.deletedAt,
      },
      updatedAt: typeof updatedAt === "number" && Number.isSafeInteger(updatedAt) ? updatedAt : 0,
    } satisfies ParsedDraftRecovery;
  } catch {
    return null;
  }
}

export function parseDraftRecovery(serialized: string, noteId: string): NoteDraft | null {
  return parseDraftRecoveryRecord(serialized, noteId)?.draft ?? null;
}

// 列表里的草稿行也需要一段可读的正文摘要；这里只做轻量清理，
// 完整预览由服务端在笔记保存后重新生成。
export function missingDraftPreview(markdown: string) {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-+*]|\d+[.)])[ \t]+/gm, "")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, MISSING_DRAFT_PREVIEW_LIMIT);
}
