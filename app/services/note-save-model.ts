import type { Note, NoteSummary, Notebook, TaskSummary } from "../../shared/types";
import type { ApiError } from "../api";

export type NoteDraft = Pick<
  Note,
  "id" | "version" | "title" | "contentMarkdown" | "notebookId" | "isFavorite" | "deletedAt"
>;

export function toNoteDraft(note: Note | NoteDraft): NoteDraft {
  return {
    id: note.id,
    version: note.version,
    title: note.title,
    contentMarkdown: note.contentMarkdown,
    notebookId: note.notebookId,
    isFavorite: note.isFavorite,
    deletedAt: note.deletedAt,
  };
}

export function toNoteSummary(note: Note): NoteSummary {
  const { contentMarkdown: _contentMarkdown, ...summary } = note;
  return summary;
}

/** Server metadata stays authoritative; only fields owned by the local draft are overlaid. */
export function applyNoteDraft(note: Note, draft: NoteDraft | null | undefined): Note {
  return draft ? { ...note, ...draft } : note;
}

export const ALL_SAVE_FIELDS = ["title", "contentMarkdown", "notebookId", "isFavorite"] as const;

export type SaveField = (typeof ALL_SAVE_FIELDS)[number];

export type SaveState = "idle" | "saving" | "saved" | "conflict" | "missing" | "error";

export function saveStateLabel(state: SaveState) {
  if (state === "saving") return "保存中";
  if (state === "conflict") return "检测到版本冲突，点击重新载入";
  if (state === "error") return "保存失败，点击重试";
  if (state === "missing") return "笔记已移除";
  return "已保存";
}

type TimerHandle = unknown;

export type NoteSaveTimers = {
  setTimeout: (handler: () => void, delay: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle) => void;
};

export type NoteSaveDraftStorage = {
  listMissing: (userId: string | null) => Note[];
  write: (userId: string | null, draft: NoteDraft) => void | boolean | Promise<boolean>;
  clear: (userId: string | null, noteId: string, savedDraft?: NoteDraft) => void;
  rememberMissing: (userId: string | null, draft: NoteDraft) => void;
  matchesDraft: (note: Note, draft: NoteDraft) => boolean;
};

export type NoteSaveApi = Pick<
  typeof import("../api").api,
  "updateNote" | "getNote" | "getNoteSummary" | "toggleTask" | "deleteNotebook"
>;

export type NoteSaveHost = {
  getSelectedNote: () => Note | null;
  setSelectedNote: (note: Note) => void;
  getActiveNoteId: () => string | null;
  getNoteOpening: () => Promise<void> | null;
  getNotes: () => NoteSummary[];
  replaceList: (notes: NoteSummary[]) => void;
  getTrashOperations: () => ReadonlySet<string>;
  flushEditorDraft: () => void;
  setToast: (message: string) => void;
  getSplitSelectedNote?: () => Note | null;
  setSplitSelectedNote?: (note: Note) => void;
  getSplitNoteId?: () => string | null;
  getSplitNoteOpening?: () => Promise<void> | null;
  setSplitSaveState?: (state: SaveState) => void;
  onSearchableFieldsSaved?: () => void;
  onTaskContentChanged?: (task: TaskSummary, canPatchEditor: boolean) => void;
  cacheNote?: (note: Note) => void;
  patchCachedNote?: (noteId: string, patch: Partial<Note>) => void;
  removeCachedNote?: (noteId: string) => void;
};

export type NoteSaveEngineOptions = {
  userId: string | null;
  api: NoteSaveApi;
  storage: NoteSaveDraftStorage;
  host: NoteSaveHost;
  timers?: NoteSaveTimers;
  isOnline?: () => boolean;
};

export type NoteSaveSnapshot = {
  saveState: SaveState;
  missingDraftNotes: Note[];
};

/** Cross-module contract for the workspace save controller. */
export type NoteSaveQueuePort = {
  saveState: SaveState;
  setSaveState: (value: SaveState | ((current: SaveState) => SaveState)) => void;
  pendingSavesRef: { current: Map<string, NoteDraft> };
  failedSavesRef: { current: Map<string, unknown> };
  missingDraftNotes: Note[];
  persist: (draft: Note | NoteDraft, changedFields?: SaveField[]) => void;
  runSave: (noteId: string, keepalive?: boolean) => Promise<number | undefined>;
  saveImmediately: (
    draft: Note | NoteDraft,
    keepalive?: boolean,
    changedFields?: SaveField[],
  ) => Promise<number | undefined>;
  saveFavorite: (noteId: string, isFavorite: boolean) => Promise<void>;
  moveNoteToNotebook: (id: string, notebookId: string) => Promise<boolean>;
  toggleNoteTask: (task: TaskSummary) => Promise<number>;
  deleteNotebookAndMoveNotes: (
    notebookId: string,
    expectedNoteCount: number | undefined,
    inbox: Notebook,
  ) => Promise<void>;
  saveNoteNow: (noteId?: string) => void;
  cancelSaveTimer: (noteId: string) => void;
  flushPendingSaves: (mode: "now" | "keepalive", noteId?: string) => Promise<void>;
  flushDraftRecoveries: () => void;
  retryFailedSaves: () => Promise<number>;
  hasUnsavedWork: (noteId?: string) => boolean;
  markNoteMissing: (noteId: string, reason: ApiError) => void;
  clearPendingForNote: (noteId: string, savedDraft?: NoteDraft) => void;
};
