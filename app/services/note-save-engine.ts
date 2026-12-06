import { ApiError } from "../api";
import type { Note, NoteSummary, Notebook, TaskSummary } from "../../shared/types";
import { mergeTaskToggleIntoDraft } from "../../shared/tasks";
import { toNoteDraft, toNoteSummary, type NoteDraft } from "./note-save-model";

const KEEPALIVE_BODY_MAX_BYTES = 48 * 1024;
const ALL_SAVE_FIELDS = [
  "title",
  "contentMarkdown",
  "notebookId",
  "isFavorite",
  "deleted",
] as const;

export type SaveField = (typeof ALL_SAVE_FIELDS)[number];
export type SaveState = "idle" | "saving" | "saved" | "conflict" | "missing" | "error";

type SaveAttempt = { draft: NoteDraft; fields: Set<SaveField> };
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

class OfflineSaveError extends Error {
  constructor() {
    super("网络已断开，修改已保存在本地草稿");
    this.name = "OfflineSaveError";
  }
}

export function isMissingNoteError(reason: unknown): reason is ApiError {
  return reason instanceof ApiError && reason.status === 404 && reason.code === "NOTE_NOT_FOUND";
}

export function noteSaveFailureState(reason: unknown) {
  if (isMissingNoteError(reason)) return "missing";
  return reason instanceof ApiError && reason.code === "VERSION_CONFLICT" ? "conflict" : "error";
}

function saveErrorMessage(reason: unknown, fallback: string) {
  return reason instanceof ApiError && reason.message ? reason.message : fallback;
}

export class NoteSaveEngine {
  readonly pendingSaves = new Map<string, NoteDraft>();
  readonly failedSaves = new Map<string, unknown>();

  private readonly userId: string | null;
  private readonly api: NoteSaveApi;
  private readonly storage: NoteSaveDraftStorage;
  private readonly host: NoteSaveHost;
  private readonly timers: NoteSaveTimers;
  private readonly isOnline: () => boolean;
  private readonly saveTimers = new Map<string, TimerHandle>();
  private readonly draftRecoveryTimers = new Map<string, TimerHandle>();
  private readonly pendingFields = new Map<string, Set<SaveField>>();
  private readonly inFlightSaves = new Map<string, Promise<number | undefined>>();
  private readonly unconfirmedSaves = new Map<string, SaveAttempt>();
  private readonly noteMutations = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<() => void>();
  private saveState: SaveState = "idle";
  private draftRecoveryWarningShown = false;
  private missingDraftNotes: Note[];
  private snapshot: NoteSaveSnapshot;

  constructor({
    userId,
    api,
    storage,
    host,
    timers = {
      setTimeout: (handler, delay) => globalThis.setTimeout(handler, delay),
      clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false,
  }: NoteSaveEngineOptions) {
    this.userId = userId;
    this.api = api;
    this.storage = storage;
    this.host = host;
    this.timers = timers;
    this.isOnline = isOnline;
    this.missingDraftNotes = storage.listMissing(userId);
    this.snapshot = {
      saveState: this.saveState,
      missingDraftNotes: this.missingDraftNotes,
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = {
      saveState: this.saveState,
      missingDraftNotes: this.missingDraftNotes,
    };
    for (const listener of this.listeners) listener();
  }

  private emitSplitSaveState(state: SaveState) {
    this.host.setSplitSaveState?.(state);
  }

  setSaveState = (value: SaveState | ((current: SaveState) => SaveState)) => {
    const next = typeof value === "function" ? value(this.saveState) : value;
    if (next === this.saveState) return;
    this.saveState = next;
    this.emit();
  };

  private refreshMissingDraftNotes() {
    this.missingDraftNotes = this.storage.listMissing(this.userId);
    this.emit();
  }

  private writeRecovery(draft: NoteDraft) {
    const result = this.storage.write(this.userId, draft);
    if (!this.userId) return;
    const reportFailure = () => {
      if (this.draftRecoveryWarningShown) return;
      this.draftRecoveryWarningShown = true;
      this.host.setToast("本地草稿恢复副本写入失败，请保持页面打开并尽快保存当前笔记");
    };
    if (result === false) reportFailure();
    else if (result instanceof Promise)
      void result.then((written) => {
        if (!written) reportFailure();
      }, reportFailure);
  }

  private recordSaveFailure(noteId: string, reason: unknown) {
    const previous = this.failedSaves.get(noteId);
    this.failedSaves.set(noteId, reason);
    const state = noteSaveFailureState(reason);
    if (this.host.getActiveNoteId() === noteId) this.setSaveState(state);
    if (this.host.getSplitSelectedNote?.()?.id === noteId) this.emitSplitSaveState(state);
    if (state === "missing") {
      this.host.removeCachedNote?.(noteId);
      const draft = this.pendingSaves.get(noteId);
      if (draft) {
        this.writeRecovery(draft);
        this.storage.rememberMissing(this.userId, draft);
        this.refreshMissingDraftNotes();
      }
      if (isMissingNoteError(previous)) return;
    }
    if (!this.host.getTrashOperations().has(noteId)) {
      this.host.setToast(
        state === "missing"
          ? "原笔记已删除，可以将本地草稿另存为新笔记"
          : state === "conflict"
            ? "这篇笔记已在别处更新，请重新载入"
            : saveErrorMessage(reason, "保存失败，请检查网络后重试"),
      );
    }
  }

  markNoteMissing = (noteId: string, reason: ApiError) => {
    this.host.flushEditorDraft();
    if (this.pendingSaves.has(noteId)) this.recordSaveFailure(noteId, reason);
  };

  hasUnsavedWork = (noteId?: string) => {
    this.host.flushEditorDraft();
    if (noteId) return this.pendingSaves.has(noteId) || this.failedSaves.has(noteId);
    return this.pendingSaves.size > 0 || this.failedSaves.size > 0;
  };

  runSave = async (noteId: string, keepalive = false): Promise<number | undefined> => {
    let mutation: Promise<unknown> | undefined;
    while ((mutation = this.noteMutations.get(noteId))) {
      await mutation.catch(() => undefined);
    }
    const failure = this.failedSaves.get(noteId);
    if (isMissingNoteError(failure)) throw failure;
    const running = this.inFlightSaves.get(noteId);
    if (running) return running;

    const task = (async () => {
      let savedVersion: number | undefined;
      let searchableFieldsSaved = false;
      let attempt: SaveAttempt | undefined;
      let requestSent = false;
      try {
        while (this.pendingSaves.has(noteId)) {
          const unconfirmed = this.unconfirmedSaves.get(noteId);
          attempt = unconfirmed ?? {
            draft: this.pendingSaves.get(noteId)!,
            fields: this.pendingFields.get(noteId) ?? new Set<SaveField>(ALL_SAVE_FIELDS),
          };
          if (!unconfirmed) this.pendingFields.delete(noteId);
          const { draft, fields } = attempt;
          if (!this.isOnline()) {
            requestSent = false;
            throw new OfflineSaveError();
          }
          const payload: Parameters<NoteSaveApi["updateNote"]>[1] = {
            version: draft.version,
          };
          if (fields.has("title")) payload.title = draft.title;
          if (fields.has("contentMarkdown")) payload.contentMarkdown = draft.contentMarkdown;
          if (fields.has("notebookId")) payload.notebookId = draft.notebookId;
          if (fields.has("isFavorite")) payload.isFavorite = draft.isFavorite;
          if (fields.has("deleted")) payload.deleted = Boolean(draft.deletedAt);

          const keepaliveRequest =
            keepalive &&
            new TextEncoder().encode(JSON.stringify(payload)).byteLength <=
              KEEPALIVE_BODY_MAX_BYTES;
          requestSent = true;
          const result = await this.api
            .updateNote(noteId, payload, { keepalive: keepaliveRequest, response: "summary" })
            .catch((reason: unknown): Awaited<ReturnType<NoteSaveApi["updateNote"]>> => {
              if (reason instanceof ApiError && reason.code === "VERSION_CONFLICT") {
                const current = (reason.details?.error as { current?: Note } | undefined)?.current;
                if (current && this.storage.matchesDraft(current, draft)) return { note: current };
              }
              throw reason;
            });
          if (!result?.note) throw new Error("保存响应缺少笔记");
          const failure = this.failedSaves.get(noteId);
          if (isMissingNoteError(failure)) throw failure;
          this.unconfirmedSaves.delete(noteId);
          attempt = undefined;
          const savedNote: Note =
            "contentMarkdown" in result.note
              ? result.note
              : { ...result.note, contentMarkdown: draft.contentMarkdown };
          savedVersion = savedNote.version;
          searchableFieldsSaved ||= fields.has("title") || fields.has("contentMarkdown");
          const savedSummary = toNoteSummary(savedNote);

          const latest = this.pendingSaves.get(noteId);
          const next =
            latest && latest !== draft
              ? {
                  ...savedNote,
                  ...latest,
                  version: savedNote.version,
                }
              : undefined;

          if (next) this.pendingSaves.set(noteId, next);
          else this.pendingSaves.delete(noteId);

          const recoveryTimer = this.draftRecoveryTimers.get(noteId);
          if (recoveryTimer) this.timers.clearTimeout(recoveryTimer);
          this.draftRecoveryTimers.delete(noteId);

          if (next) this.writeRecovery(next);
          else {
            this.storage.clear(this.userId, noteId, draft);
            this.refreshMissingDraftNotes();
          }

          this.failedSaves.delete(noteId);
          this.host.cacheNote?.(savedNote);
          const nextSummary = next ? toNoteSummary(next) : undefined;
          this.host.replaceList(
            this.host
              .getNotes()
              .map((note) =>
                note.id === noteId ? { ...note, ...savedSummary, ...nextSummary } : note,
              ),
          );

          if (this.host.getActiveNoteId() === noteId) {
            this.host.setSelectedNote(next ?? savedNote);
            this.setSaveState(next ? "saving" : "saved");
          }
          if (this.host.setSplitSelectedNote && this.host.getSplitNoteId?.() === noteId) {
            this.host.setSplitSelectedNote(next ?? savedNote);
            this.emitSplitSaveState(next ? "saving" : "saved");
          }
        }
        return savedVersion;
      } catch (reason) {
        if (!this.pendingSaves.has(noteId)) throw reason;
        const latestPending = this.pendingSaves.get(noteId);
        if (latestPending) {
          const recoveryTimer = this.draftRecoveryTimers.get(noteId);
          if (recoveryTimer) this.timers.clearTimeout(recoveryTimer);
          this.draftRecoveryTimers.delete(noteId);
          this.writeRecovery(latestPending);
        }
        const failure = this.failedSaves.get(noteId);
        const latestFailure = isMissingNoteError(failure) ? failure : reason;
        if (attempt) {
          if (
            requestSent &&
            (!(latestFailure instanceof ApiError) || latestFailure.status >= 500)
          ) {
            this.unconfirmedSaves.set(noteId, attempt);
          } else {
            this.unconfirmedSaves.delete(noteId);
            const pendingFields = this.pendingFields.get(noteId) ?? new Set<SaveField>();
            for (const field of attempt.fields) pendingFields.add(field);
            this.pendingFields.set(noteId, pendingFields);
          }
        }
        this.recordSaveFailure(noteId, latestFailure);
        throw latestFailure;
      } finally {
        if (searchableFieldsSaved) this.host.onSearchableFieldsSaved?.();
      }
    })();

    this.inFlightSaves.set(noteId, task);
    try {
      return await task;
    } finally {
      if (this.inFlightSaves.get(noteId) === task) this.inFlightSaves.delete(noteId);
    }
  };

  persist = (draft: Note | NoteDraft, changedFields?: SaveField[]) => {
    const pendingDraft = toNoteDraft(draft);
    this.pendingSaves.set(pendingDraft.id, pendingDraft);
    const fields = this.pendingFields.get(pendingDraft.id) ?? new Set<SaveField>();
    for (const field of changedFields ?? ALL_SAVE_FIELDS) fields.add(field);
    this.pendingFields.set(pendingDraft.id, fields);
    const missing = isMissingNoteError(this.failedSaves.get(pendingDraft.id));
    if (missing && (!changedFields || changedFields.includes("title"))) {
      this.storage.rememberMissing(this.userId, pendingDraft);
      this.refreshMissingDraftNotes();
    }
    if (!missing) {
      if (this.host.getActiveNoteId() === pendingDraft.id) this.setSaveState("saving");
      if (this.host.getSplitSelectedNote?.()?.id === pendingDraft.id)
        this.emitSplitSaveState("saving");
    }

    const existingRecoveryTimer = this.draftRecoveryTimers.get(pendingDraft.id);
    if (existingRecoveryTimer) this.timers.clearTimeout(existingRecoveryTimer);
    const recoveryTimer = this.timers.setTimeout(() => {
      this.draftRecoveryTimers.delete(pendingDraft.id);
      const latestDraft = this.pendingSaves.get(pendingDraft.id);
      if (latestDraft) this.writeRecovery(latestDraft);
    }, 1200);
    this.draftRecoveryTimers.set(pendingDraft.id, recoveryTimer);

    const existingTimer = this.saveTimers.get(pendingDraft.id);
    if (existingTimer) this.timers.clearTimeout(existingTimer);
    if (missing) {
      this.saveTimers.delete(pendingDraft.id);
      return;
    }
    const timer = this.timers.setTimeout(() => {
      this.saveTimers.delete(pendingDraft.id);
      const requestDraft = this.pendingSaves.get(pendingDraft.id);
      if (!requestDraft) return;
      void this.runSave(pendingDraft.id).catch(() => undefined);
    }, 800);
    this.saveTimers.set(pendingDraft.id, timer);
  };

  saveNoteNow = (noteId?: string) => {
    const targetId = noteId ?? this.host.getSelectedNote()?.id;
    if (!targetId) return;
    const pending = this.pendingSaves.get(targetId);
    if (!pending || isMissingNoteError(this.failedSaves.get(targetId))) return;
    const timer = this.saveTimers.get(targetId);
    if (timer) this.timers.clearTimeout(timer);
    this.saveTimers.delete(targetId);
    if (this.host.getActiveNoteId() === targetId) this.setSaveState("saving");
    if (this.host.getSplitSelectedNote?.()?.id === targetId) this.emitSplitSaveState("saving");
    void this.runSave(targetId).catch(() => undefined);
  };

  flushPendingSaves = async (mode: "now" | "keepalive", noteId?: string) => {
    this.host.flushEditorDraft();
    if (mode === "keepalive") {
      for (const draft of this.pendingSaves.values()) this.writeRecovery(draft);
    }
    const ids = noteId ? [noteId] : [...this.pendingSaves.keys()];
    if (!ids.length) return;
    await Promise.all(
      ids.map(async (id) => {
        const timer = this.saveTimers.get(id);
        if (timer) this.timers.clearTimeout(timer);
        this.saveTimers.delete(id);
        const draft = this.pendingSaves.get(id);
        if (!draft) return;
        if (this.failedSaves.has(id)) return;
        await this.runSave(id, mode === "keepalive").catch(() => undefined);
      }),
    );
  };

  flushDraftRecoveries = () => {
    this.host.flushEditorDraft();
    for (const [noteId, draft] of this.pendingSaves.entries()) {
      const recoveryTimer = this.draftRecoveryTimers.get(noteId);
      if (recoveryTimer) this.timers.clearTimeout(recoveryTimer);
      this.draftRecoveryTimers.delete(noteId);
      this.writeRecovery(draft);
    }
  };

  retryFailedSaves = async () => {
    if (!this.isOnline()) return 0;
    const ids = [...this.failedSaves.entries()]
      .filter(([, reason]) => noteSaveFailureState(reason) === "error")
      .map(([id]) => id)
      .filter((id) => this.pendingSaves.has(id));
    if (!ids.length) return 0;
    await Promise.all(ids.map((id) => this.runSave(id).catch(() => undefined)));
    return ids.length;
  };

  clearPendingForNote = (noteId: string, savedDraft?: NoteDraft) => {
    const timer = this.saveTimers.get(noteId);
    if (timer) this.timers.clearTimeout(timer);
    this.saveTimers.delete(noteId);

    const recoveryTimer = this.draftRecoveryTimers.get(noteId);
    if (recoveryTimer) this.timers.clearTimeout(recoveryTimer);
    this.draftRecoveryTimers.delete(noteId);

    this.pendingSaves.delete(noteId);
    this.pendingFields.delete(noteId);
    this.unconfirmedSaves.delete(noteId);
    this.failedSaves.delete(noteId);
    this.storage.clear(this.userId, noteId, savedDraft);
    this.refreshMissingDraftNotes();
  };

  cancelSaveTimer = (noteId: string) => {
    const timer = this.saveTimers.get(noteId);
    if (timer) this.timers.clearTimeout(timer);
    this.saveTimers.delete(noteId);
  };

  saveImmediately = async (
    draft: Note | NoteDraft,
    keepalive = false,
    changedFields?: SaveField[],
  ) => {
    const pendingDraft = toNoteDraft(draft);
    const failure = this.failedSaves.get(pendingDraft.id);
    if (isMissingNoteError(failure)) throw failure;
    this.cancelSaveTimer(pendingDraft.id);
    this.pendingSaves.set(pendingDraft.id, pendingDraft);
    const fields = this.pendingFields.get(pendingDraft.id) ?? new Set<SaveField>();
    for (const field of changedFields ?? ALL_SAVE_FIELDS) fields.add(field);
    this.pendingFields.set(pendingDraft.id, fields);
    if (this.host.getActiveNoteId() === pendingDraft.id) this.setSaveState("saving");
    return this.runSave(pendingDraft.id, keepalive);
  };

  saveFavorite = async (noteId: string, isFavorite: boolean) => {
    const localDraft = () =>
      this.pendingSaves.get(noteId) ??
      (this.host.getSelectedNote()?.id === noteId ? this.host.getSelectedNote()! : undefined);
    let draft = localDraft();
    if (!draft) {
      const result = await this.api.getNote(noteId);
      draft = localDraft() ?? result.note;
    }
    await this.saveImmediately({ ...draft, isFavorite }, false, ["isFavorite"]);
  };

  moveNoteToNotebook = async (id: string, notebookId: string) => {
    const currentNote = () =>
      (this.host.getSelectedNote()?.id === id ? this.host.getSelectedNote() : undefined) ??
      (this.host.getSplitSelectedNote?.()?.id === id
        ? this.host.getSplitSelectedNote?.()
        : undefined) ??
      this.host.getNotes().find((note) => note.id === id);
    const fallback = currentNote() ?? (await this.api.getNoteSummary(id)).note;
    if (this.host.getActiveNoteId() === id || this.host.getSplitNoteId?.() === id)
      this.host.flushEditorDraft();
    const savedVersion = await this.runSave(id);

    const current = currentNote() ?? fallback;
    const version = savedVersion ?? current.version;
    if (current.deletedAt !== null || this.host.getTrashOperations().has(id))
      throw new ApiError(409, "NOTE_MOVE_UNAVAILABLE", "这篇笔记当前无法移动");
    if (current.notebookId === notebookId) return false;

    const task = this.api
      .updateNote(id, { version, notebookId }, { response: "summary" })
      .then(async ({ note }) => {
        await Promise.all([
          this.host.getActiveNoteId() === id ? this.host.getNoteOpening() : null,
          this.host.getSplitNoteId?.() === id ? this.host.getSplitNoteOpening?.() : null,
        ]);
        const summary = "contentMarkdown" in note ? toNoteSummary(note) : note;
        const draft = this.pendingSaves.get(id);
        const localDraft = draft?.version === version ? draft : undefined;
        if (localDraft) {
          this.pendingSaves.set(id, {
            ...localDraft,
            notebookId: summary.notebookId,
            version: summary.version,
          });
        }
        const fields = this.pendingFields.get(id);
        const applySummary = <T extends NoteSummary>(local: T): T =>
          local.id === id && local.version < summary.version
            ? {
                ...local,
                ...summary,
                ...(localDraft && fields?.has("title") ? { title: localDraft.title } : {}),
                ...(localDraft && fields?.has("isFavorite")
                  ? { isFavorite: localDraft.isFavorite }
                  : {}),
              }
            : local;
        const selected = this.host.getSelectedNote();
        if (selected?.id === id && this.host.getActiveNoteId() === id) {
          this.host.setSelectedNote(applySummary(selected));
          this.host.patchCachedNote?.(id, summary);
        }
        const split = this.host.getSplitSelectedNote?.();
        if (split?.id === id && this.host.getSplitNoteId?.() === id) {
          this.host.setSplitSelectedNote?.(applySummary(split));
          this.host.patchCachedNote?.(id, summary);
        }
        this.host.replaceList(this.host.getNotes().map(applySummary));
      });
    this.noteMutations.set(id, task);
    try {
      await task;
      return true;
    } finally {
      if (this.noteMutations.get(id) === task) this.noteMutations.delete(id);
    }
  };

  toggleNoteTask = async (task: TaskSummary) => {
    const id = task.noteId;
    const previousMutation = this.noteMutations.get(id);
    const mutation = (async () => {
      if (previousMutation) await previousMutation.catch(() => undefined);
      const { note } = await this.api.toggleTask({
        noteId: id,
        version: task.version,
        ordinal: task.ordinal,
        text: task.text,
        completed: task.done,
      });
      await Promise.all([
        this.host.getActiveNoteId() === id ? this.host.getNoteOpening() : null,
        this.host.getSplitNoteId?.() === id ? this.host.getSplitNoteOpening?.() : null,
      ]);
      this.host.flushEditorDraft();
      const draft = this.pendingSaves.get(id);
      const fields = this.pendingFields.get(id);
      let next: Note = note;
      if (draft) {
        const contentMarkdown =
          draft.version !== task.version
            ? null
            : fields?.has("contentMarkdown") || !fields
              ? mergeTaskToggleIntoDraft(note.contentMarkdown, draft.contentMarkdown, task.ordinal)
              : note.contentMarkdown;
        if (contentMarkdown === null) {
          this.writeRecovery(draft);
          this.recordSaveFailure(
            id,
            new ApiError(409, "VERSION_CONFLICT", "任务已更新，本地编辑与服务器版本冲突"),
          );
          return note.version;
        }
        const rebased = { ...draft, version: note.version, contentMarkdown };
        this.unconfirmedSaves.delete(id);
        this.pendingSaves.set(id, rebased);
        this.writeRecovery(rebased);
        next = { ...note, ...rebased };
      }
      const summary = toNoteSummary(next);
      this.host.cacheNote?.(note);
      this.host.replaceList(
        this.host
          .getNotes()
          .map((item) =>
            item.id === id && item.version < note.version ? { ...item, ...summary } : item,
          ),
      );
      let changedEditorContent: Note | undefined;
      const selected = this.host.getSelectedNote();
      if (
        this.host.getActiveNoteId() === id &&
        selected?.id === id &&
        selected.version <= note.version
      ) {
        if (selected.contentMarkdown !== next.contentMarkdown) changedEditorContent = selected;
        this.host.setSelectedNote(next);
      }
      const split = this.host.getSplitSelectedNote?.();
      if (
        this.host.setSplitSelectedNote &&
        this.host.getSplitNoteId?.() === id &&
        split?.id === id &&
        split.version <= note.version
      ) {
        if (split.contentMarkdown !== next.contentMarkdown) changedEditorContent = split;
        this.host.setSplitSelectedNote(next);
      }
      if (changedEditorContent) {
        this.host.onTaskContentChanged?.(
          task,
          changedEditorContent.version === task.version &&
            (!draft || changedEditorContent.contentMarkdown === draft.contentMarkdown),
        );
      }
      return note.version;
    })();
    this.noteMutations.set(id, mutation);
    try {
      return await mutation;
    } finally {
      if (this.noteMutations.get(id) === mutation) this.noteMutations.delete(id);
    }
  };

  deleteNotebookAndMoveNotes = async (
    notebookId: string,
    expectedNoteCount: number | undefined,
    inbox: Notebook,
  ) => {
    while (true) {
      this.host.flushEditorDraft();
      const drafts = [...this.pendingSaves.values()].filter(
        (draft) => draft.notebookId === notebookId,
      );
      if (drafts.length === 0) break;
      await Promise.all(drafts.map((draft) => this.runSave(draft.id)));
    }
    const trackedIds = [
      ...new Set(
        [this.host.getSelectedNote(), this.host.getSplitSelectedNote?.()]
          .filter((note): note is Note => note?.notebookId === notebookId)
          .map((note) => note.id),
      ),
    ];
    const previousMutations = trackedIds.map((id) => this.noteMutations.get(id));
    const mutation = (async () => {
      await Promise.all(previousMutations.map((previous) => previous?.catch(() => undefined)));
      const { movedNotes } = await this.api.deleteNotebook(
        notebookId,
        expectedNoteCount,
        trackedIds,
      );
      this.host.flushEditorDraft();
      for (const move of movedNotes ?? []) {
        const matchesMove = (note: Note | NoteDraft | undefined | null) =>
          note?.id === move.id &&
          note.notebookId === notebookId &&
          note.version === move.previousVersion;
        const patch = {
          notebookId: inbox.id,
          notebookName: inbox.name,
          version: move.version,
        };
        const draft = this.pendingSaves.get(move.id);
        if (draft && matchesMove(draft)) {
          const rebased = { ...draft, notebookId: inbox.id, version: move.version };
          this.pendingSaves.set(move.id, rebased);
          this.writeRecovery(rebased);
        }
        const primary = this.host.getSelectedNote();
        if (primary && this.host.getActiveNoteId() === move.id && matchesMove(primary)) {
          this.host.setSelectedNote({ ...primary, ...patch });
          this.host.patchCachedNote?.(move.id, patch);
        }
        const secondary = this.host.getSplitSelectedNote?.();
        if (
          this.host.setSplitSelectedNote &&
          secondary &&
          this.host.getSplitNoteId?.() === move.id &&
          matchesMove(secondary)
        ) {
          this.host.setSplitSelectedNote({ ...secondary, ...patch });
          this.host.patchCachedNote?.(move.id, patch);
        }
      }
    })();
    for (const id of trackedIds) this.noteMutations.set(id, mutation);
    try {
      await mutation;
    } finally {
      for (const id of trackedIds) {
        if (this.noteMutations.get(id) === mutation) this.noteMutations.delete(id);
      }
    }
  };

  dispose = () => {
    for (const draft of this.pendingSaves.values()) this.writeRecovery(draft);
    void this.flushPendingSaves("keepalive");
    for (const timer of this.saveTimers.values()) this.timers.clearTimeout(timer);
    this.saveTimers.clear();
    for (const timer of this.draftRecoveryTimers.values()) this.timers.clearTimeout(timer);
    this.draftRecoveryTimers.clear();
  };
}
