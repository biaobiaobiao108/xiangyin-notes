import type { Note } from "../../../shared/types";
import { ApiError } from "../../api";
import { isMissingNoteError } from "../../services/note-save-engine";
import { readMissingNoteDraft, readOwnedNoteDraft } from "../drafts/draft-recovery";
import { toNoteDraft, type NoteDraft } from "../helpers";

type DraftRecovery = Awaited<ReturnType<typeof readOwnedNoteDraft>>;

export type NoteSessionLoadResult =
  | { kind: "stale" }
  | {
      kind: "missing";
      note: Note;
      reason: ApiError;
    }
  | {
      kind: "loaded";
      serverNote: Note;
      display: Note;
      recovery: { conflict: boolean; otherDraft: boolean } | null;
      retryDraft: NoteDraft | null;
    };

type LoadNoteSessionOptions = {
  userId: string;
  noteId: string;
  getCurrent: () => Note | null;
  pendingAtStart: NoteDraft | undefined;
  discardRecovery?: boolean;
  signal?: AbortSignal;
  fetchServerNote: (signal?: AbortSignal) => Promise<Note>;
  pendingSaves: Map<string, NoteDraft>;
  failedSaves: Map<string, unknown>;
  trashOperations: ReadonlySet<string>;
  isCurrent: () => boolean;
  clearPending?: (noteId: string) => void;
  readRecovery?: (userId: string, note: Note) => Promise<DraftRecovery>;
  readMissingDraft?: (
    userId: string,
    noteId: string,
    draft?: NoteDraft,
    snapshot?: Note | null,
  ) => Promise<Note | null>;
};

// A save may advance the visible note during either the network read or draft
// recovery. Both opening paths must keep the newest local snapshot.
export function latestSelectedNoteSnapshot(remote: Note, current: Note | null): Note {
  return current?.id === remote.id && current.version >= remote.version ? current : remote;
}

/**
 * Decide whether an already mounted editor must replace its body after a load.
 * Cached opening shows a snapshot before the network answer, and draft recovery
 * or an explicit discard can both replace that visible body.
 */
export function needsEditorReloadAfterLoad(
  result: NoteSessionLoadResult,
  displayed: Note | null = null,
  discardRecovery = false,
) {
  if (result.kind === "stale") return false;
  if (discardRecovery || result.kind === "missing") return true;
  if (result.kind !== "loaded") return false;
  if (result.recovery !== null) return true;
  return Boolean(
    displayed &&
    displayed.id === result.display.id &&
    displayed.contentMarkdown !== result.display.contentMarkdown,
  );
}

/**
 * Shared opening policy for the primary and split editors. Server snapshots,
 * pending drafts and recovery copies remain separate until display time.
 */
export async function loadNoteSession({
  userId,
  noteId,
  getCurrent,
  pendingAtStart,
  discardRecovery = false,
  signal,
  fetchServerNote,
  pendingSaves,
  failedSaves,
  trashOperations,
  isCurrent,
  clearPending,
  readRecovery = readOwnedNoteDraft,
  readMissingDraft = readMissingNoteDraft,
}: LoadNoteSessionOptions): Promise<NoteSessionLoadResult> {
  if (!isCurrent()) return { kind: "stale" };
  if (discardRecovery) clearPending?.(noteId);

  let serverNote: Note;
  try {
    serverNote = await fetchServerNote(signal);
  } catch (reason) {
    if (!isCurrent()) return { kind: "stale" };
    if (isMissingNoteError(reason)) {
      const draft = await readMissingDraft(userId, noteId, pendingSaves.get(noteId), getCurrent());
      if (!isCurrent()) return { kind: "stale" };
      if (draft) {
        pendingSaves.set(noteId, toNoteDraft(draft));
        return { kind: "missing", note: draft, reason };
      }
    }
    throw reason;
  }
  if (!isCurrent()) return { kind: "stale" };

  let recovery: { conflict: boolean; otherDraft: boolean } | null = null;
  if (!discardRecovery && !pendingAtStart && !pendingSaves.has(noteId)) {
    const recovered = await readRecovery(userId, serverNote);
    if (!isCurrent()) return { kind: "stale" };
    if (recovered && !pendingSaves.has(noteId)) {
      const snapshot = latestSelectedNoteSnapshot(serverNote, getCurrent());
      const conflict = recovered.draft.version !== snapshot.version;
      pendingSaves.set(noteId, recovered.draft);
      if (conflict) {
        failedSaves.set(
          noteId,
          new ApiError(409, "VERSION_CONFLICT", "恢复的草稿与服务器版本不同"),
        );
      }
      recovery = { conflict, otherDraft: recovered.otherDraft };
    }
  }

  const latestPending = pendingSaves.get(noteId);
  const base = discardRecovery ? serverNote : latestSelectedNoteSnapshot(serverNote, getCurrent());
  const display = !discardRecovery && latestPending ? { ...base, ...latestPending } : base;
  const retryDraft =
    !discardRecovery && latestPending && !failedSaves.has(noteId) && !trashOperations.has(noteId)
      ? latestPending
      : null;

  return { kind: "loaded", serverNote, display, recovery, retryDraft };
}
