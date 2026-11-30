import type { Note } from "../../../shared/types";
import type { NoteDraft } from "../helpers";
import {
  DRAFT_RECOVERY_KEY_PREFIX,
  MISSING_DRAFT_PREVIEW_LIMIT,
  draftRecoveryNoteKey,
  draftRecoveryStorageKey,
  fingerprint,
  isRecord,
  missingDraftPreview,
  noteMatchesDraft,
  parseDraftRecovery,
  parseDraftRecoveryRecord,
  serializeDraftRecovery,
  serializeStoredDraftRecovery,
  MAX_DRAFT_RECOVERY_BYTES,
} from "./draft-record";
import {
  LOCAL_STORAGE_DRAFT_MAX_BYTES,
  beginDraftOperation,
  beginRecoveryRead,
  clearDraftStorageState,
  clearIndexedDrafts,
  deleteIndexedDraft,
  invalidateRecoveryReads,
  knownRecovery,
  pendingDraftFingerprint,
  readIndexedDraft,
  readIndexedRecoveries,
  readLocalDraft,
  readLocalRecoveries,
  rememberRecovery,
  removeLocalDraft,
  removeLocalDraftIfUnchanged,
  writeIndexedDraft,
  writeLocalDraft,
} from "./draft-storage";

export {
  DRAFT_RECOVERY_KEY_PREFIX,
  draftRecoveryStorageKey,
  noteMatchesDraft,
  parseDraftRecovery,
  serializeDraftRecovery,
};

const MISSING_DRAFT_INDEX_PREFIX = "xiangying_missing_drafts:";
const MISSING_DRAFT_INDEX_MAX_ENTRIES = 100;
const recoveredKeys = new Map<string, string>();
const oversizedDraftWarnings = new Set<string>();

function warnOversizedDraft(noteId: string) {
  if (oversizedDraftWarnings.has(noteId)) return;
  if (oversizedDraftWarnings.size >= 50) oversizedDraftWarnings.clear();
  oversizedDraftWarnings.add(noteId);
  console.warn(
    `[draft] 笔记 ${noteId} 的草稿超过 ${MAX_DRAFT_RECOVERY_BYTES / 1024 / 1024} MiB，未写入本地恢复副本；请确认保存状态。`,
  );
}

type MissingDraftRecord = {
  title: string;
  preview: string;
  notebookId: string;
  isFavorite: boolean;
  version: number;
  recoveredAt: number;
};

function missingDraftIndexKey(userId: string) {
  return `${MISSING_DRAFT_INDEX_PREFIX}${userId}`;
}

function readMissingDraftIndex(userId: string): Record<string, MissingDraftRecord> {
  if (typeof window === "undefined") return {};
  try {
    const serialized = window.localStorage.getItem(missingDraftIndexKey(userId));
    if (!serialized) return {};
    const value: unknown = JSON.parse(serialized);
    if (!isRecord(value)) return {};
    const records: Record<string, MissingDraftRecord> = {};
    for (const [noteId, record] of Object.entries(value)) {
      if (
        !noteId ||
        noteId.length > 64 ||
        !isRecord(record) ||
        typeof record.title !== "string" ||
        record.title.length > 200 ||
        (record.preview !== undefined && typeof record.preview !== "string") ||
        typeof record.notebookId !== "string" ||
        typeof record.isFavorite !== "boolean" ||
        !Number.isSafeInteger(record.version) ||
        (record.version as number) < 1 ||
        !Number.isSafeInteger(record.recoveredAt) ||
        (record.recoveredAt as number) < 0
      )
        continue;
      records[noteId] = {
        title: record.title,
        preview:
          typeof record.preview === "string"
            ? record.preview.slice(0, MISSING_DRAFT_PREVIEW_LIMIT)
            : "",
        notebookId: record.notebookId,
        isFavorite: record.isFavorite,
        version: record.version as number,
        recoveredAt: record.recoveredAt as number,
      };
    }
    return records;
  } catch {
    return {};
  }
}

function writeMissingDraftIndex(userId: string, records: Record<string, MissingDraftRecord>) {
  try {
    window.localStorage.setItem(missingDraftIndexKey(userId), JSON.stringify(records));
  } catch {}
}

export function rememberMissingDraft(userId: string | null, draft: NoteDraft) {
  if (!userId || typeof window === "undefined") return;
  const records = readMissingDraftIndex(userId);
  const previous = records[draft.id];
  records[draft.id] = {
    title: draft.title,
    preview: missingDraftPreview(draft.contentMarkdown),
    notebookId: draft.notebookId,
    isFavorite: draft.isFavorite,
    version: draft.version,
    recoveredAt: previous?.recoveredAt ?? Math.floor(Date.now() / 1000),
  };
  const pruned = Object.fromEntries(
    Object.entries(records)
      .sort(([, left], [, right]) => right.recoveredAt - left.recoveredAt)
      .slice(0, MISSING_DRAFT_INDEX_MAX_ENTRIES),
  );
  writeMissingDraftIndex(userId, pruned);
}

export function clearMissingDraft(userId: string | null, noteId: string) {
  if (!userId || typeof window === "undefined") return;
  const records = readMissingDraftIndex(userId);
  if (!(noteId in records)) return;
  delete records[noteId];
  writeMissingDraftIndex(userId, records);
}

function missingDraftRecord(userId: string, noteId: string) {
  return readMissingDraftIndex(userId)[noteId];
}

export function listMissingDraftNotes(userId: string | null): Note[] {
  if (!userId || typeof window === "undefined") return [];
  return Object.entries(readMissingDraftIndex(userId))
    .map(([id, record]): Note => ({
      id,
      title: record.title,
      preview: record.preview,
      tags: [],
      thumbnail: null,
      notebookId: record.notebookId,
      notebookName: "本地草稿",
      isFavorite: record.isFavorite,
      deletedAt: null,
      version: record.version,
      createdAt: record.recoveredAt,
      updatedAt: record.recoveredAt,
      contentMarkdown: "",
    }))
    .sort(
      (left, right) =>
        right.updatedAt - left.updatedAt || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
    );
}

export function writeDraftRecovery(userId: string | null, draft: NoteDraft) {
  if (!userId || typeof window === "undefined") return false;
  const key = draftRecoveryStorageKey(userId, draft.id);
  const serialized = serializeStoredDraftRecovery(draft);
  if (!serialized) {
    warnOversizedDraft(draft.id);
    return false;
  }
  invalidateRecoveryReads(draftRecoveryNoteKey(userId, draft.id));
  const operation = beginDraftOperation(key, serialized);
  const localBefore = readLocalDraft(key);
  const serializedFingerprint = fingerprint(serialized);
  const byteSize = new TextEncoder().encode(serialized).byteLength;
  if (byteSize > LOCAL_STORAGE_DRAFT_MAX_BYTES) {
    return writeIndexedDraft(key, serialized, operation.isCurrent)
      .then((written) => {
        if (!operation.isCurrent()) return true;
        if (written) {
          rememberRecovery(key, "indexed", serialized);
          removeLocalDraftIfUnchanged(key, localBefore);
          return true;
        }
        if (!writeLocalDraft(key, serialized)) return false;
        rememberRecovery(key, "local", serialized);
        return true;
      })
      .finally(operation.finish);
  }
  if (writeLocalDraft(key, serialized)) {
    rememberRecovery(key, "local", serialized);
    const expected = new Set([
      ...operation.pendingFingerprints,
      serializedFingerprint,
      knownRecovery(key)?.indexed,
    ]);
    void deleteIndexedDraft(key, (value) => expected.has(fingerprint(value)), operation.isCurrent)
      .then((removed) => {
        if (removed && operation.isCurrent()) rememberRecovery(key, "indexed", null);
      })
      .finally(operation.finish);
    return true;
  }
  return writeIndexedDraft(key, serialized, operation.isCurrent)
    .then((written) => {
      if (!operation.isCurrent()) return true;
      if (!written) return false;
      rememberRecovery(key, "indexed", serialized);
      removeLocalDraftIfUnchanged(key, localBefore);
      return true;
    })
    .finally(operation.finish);
}

export async function readDraftRecovery(userId: string, noteId: string) {
  return (await readRecovery(userId, noteId))?.draft ?? null;
}

export function readOwnedNoteDraft(userId: string, note: Note) {
  return readRecovery(userId, note.id, note);
}

function newestDraftRecovery(noteId: string, local: string | null, indexed: string | null) {
  const localRecord = local ? parseDraftRecoveryRecord(local, noteId) : null;
  const indexedRecord = indexed ? parseDraftRecoveryRecord(indexed, noteId) : null;
  if (localRecord && indexedRecord)
    return indexedRecord.updatedAt > localRecord.updatedAt ? indexedRecord : localRecord;
  return localRecord ?? indexedRecord;
}

async function readRecovery(userId: string, noteId: string, verifiedNote?: Note) {
  if (typeof window === "undefined") return null;
  const noteKey = draftRecoveryNoteKey(userId, noteId);
  const ownKey = draftRecoveryStorageKey(userId, noteId);
  const operation = beginRecoveryRead(noteKey);
  try {
    const records = new Map<string, { local?: string; indexed?: string }>();
    readLocalRecoveries(noteKey, records);
    await readIndexedRecoveries(noteKey, records);
    if (!operation.isCurrent()) return null;
    let selected: { key: string; draft: NoteDraft; updatedAt: number } | undefined;
    let otherDraft = false;
    for (const [key, { local, indexed }] of records) {
      const candidate = newestDraftRecovery(noteId, local ?? null, indexed ?? null);
      if (!candidate) continue;
      if (verifiedNote && noteMatchesDraft(verifiedNote, candidate.draft)) {
        clearDraftRecord(key, noteId, candidate.draft);
        continue;
      }
      if (selected) otherDraft = true;
      if (
        !selected ||
        key === ownKey ||
        (selected.key !== ownKey && candidate.updatedAt > selected.updatedAt)
      ) {
        selected = { key, ...candidate };
      }
    }
    if (selected) {
      const { local, indexed } = records.get(selected.key)!;
      rememberRecovery(selected.key, "local", local ?? null);
      rememberRecovery(selected.key, "indexed", indexed ?? null);
      if (selected.key !== ownKey) recoveredKeys.set(noteKey, selected.key);
      return { draft: selected.draft, otherDraft };
    }
    if (!verifiedNote) return null;

    // Legacy records have no owner. Only claim one after the server confirms
    // both the note and the server-assigned notebook IDs match.
    const legacyKey = `${DRAFT_RECOVERY_KEY_PREFIX}${noteId}`;
    const legacyLocal = readLocalDraft(legacyKey);
    const legacyIndexed = await readIndexedDraft(noteId);
    if (!operation.isCurrent()) return null;
    const legacy = newestDraftRecovery(noteId, legacyLocal.serialized, legacyIndexed);
    if (!legacy || legacy.draft.notebookId !== verifiedNote.notebookId) return null;
    if (noteMatchesDraft(verifiedNote, legacy.draft)) {
      removeLocalDraftIfUnchanged(legacyKey, legacyLocal);
      if (legacyIndexed)
        void deleteIndexedDraft(
          noteId,
          (serialized) => serialized === legacyIndexed,
          () => true,
        );
      return null;
    }
    if (await writeDraftRecovery(userId, legacy.draft)) {
      removeLocalDraftIfUnchanged(legacyKey, legacyLocal);
      if (legacyIndexed)
        void deleteIndexedDraft(
          noteId,
          (serialized) => serialized === legacyIndexed,
          () => true,
        );
    }
    return { draft: legacy.draft, otherDraft: false };
  } finally {
    operation.finish();
  }
}

export async function readMissingNoteDraft(
  userId: string,
  noteId: string,
  draft?: NoteDraft,
  snapshot?: Note | null,
): Promise<Note | null> {
  const recovered = draft ?? (await readDraftRecovery(userId, noteId));
  if (!recovered) {
    clearMissingDraft(userId, noteId);
    return null;
  }
  rememberMissingDraft(userId, recovered);
  const indexRecord = missingDraftRecord(userId, noteId);
  return {
    notebookName: "本地草稿",
    preview: missingDraftPreview(recovered.contentMarkdown),
    tags: [],
    thumbnail: null,
    createdAt: indexRecord?.recoveredAt ?? 0,
    updatedAt: indexRecord?.recoveredAt ?? 0,
    ...(snapshot?.id === noteId ? snapshot : null),
    ...recovered,
    deletedAt: null,
  };
}

export function clearDraftRecovery(userId: string | null, noteId: string, savedDraft?: NoteDraft) {
  if (!userId || typeof window === "undefined") return;
  clearMissingDraft(userId, noteId);
  const noteKey = draftRecoveryNoteKey(userId, noteId);
  invalidateRecoveryReads(noteKey);
  const ownKey = draftRecoveryStorageKey(userId, noteId);
  const recoveredKey = recoveredKeys.get(noteKey);
  recoveredKeys.delete(noteKey);
  clearDraftRecord(ownKey, noteId, savedDraft, true);
  if (recoveredKey) clearDraftRecord(recoveredKey, noteId, savedDraft);
}

function clearDraftRecord(
  key: string,
  noteId: string,
  savedDraft?: NoteDraft,
  clearKnownCopies = !savedDraft,
) {
  const known = knownRecovery(key);
  const pendingFingerprint = pendingDraftFingerprint(key);
  const pendingFingerprints = pendingFingerprint ? [pendingFingerprint] : [];
  const operation = beginDraftOperation(key);
  // Another tab may have stored the same draft again with a different recovery timestamp.
  const matchesSavedDraft = savedDraft
    ? (serialized: string) => {
        const draft = parseDraftRecovery(serialized, noteId);
        return (
          draft !== null &&
          draft.version === savedDraft.version &&
          draft.title === savedDraft.title &&
          draft.contentMarkdown === savedDraft.contentMarkdown &&
          draft.notebookId === savedDraft.notebookId &&
          draft.isFavorite === savedDraft.isFavorite &&
          draft.deletedAt === savedDraft.deletedAt
        );
      }
    : null;
  const matches = (store: "local" | "indexed", value: string) => {
    if (matchesSavedDraft?.(value)) return true;
    if (!clearKnownCopies) return false;
    const hash = fingerprint(value);
    return hash === known?.[store] || pendingFingerprints.includes(hash);
  };
  if (matchesSavedDraft || (clearKnownCopies && (known?.local || pendingFingerprints.length))) {
    const local = readLocalDraft(key);
    if (local.serialized && matches("local", local.serialized)) removeLocalDraft(key);
    // A missing or changed value makes the previous fingerprint stale too.
    rememberRecovery(key, "local", null);
  }
  if (!matchesSavedDraft && !(clearKnownCopies && (known?.indexed || pendingFingerprints.length))) {
    operation.finish();
    return;
  }
  void deleteIndexedDraft(key, (value) => matches("indexed", value), operation.isCurrent)
    .then((removed) => {
      if (removed && operation.isCurrent()) rememberRecovery(key, "indexed", null);
    })
    .finally(operation.finish);
}

export function clearAllDraftRecoveries() {
  if (typeof window === "undefined") return;
  clearDraftStorageState();
  recoveredKeys.clear();
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(DRAFT_RECOVERY_KEY_PREFIX) || key?.startsWith(MISSING_DRAFT_INDEX_PREFIX))
        keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {}
  void clearIndexedDrafts();
}
