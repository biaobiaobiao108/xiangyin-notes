import { ApiError } from "../api";
import {
  runDeleteNotebookAndMoveNotes,
  runMoveNoteToNotebook,
  runToggleNoteTask,
} from "./note-save-mutations";
import type { Note, Notebook, TaskSummary } from "../../shared/types";
import {
  ALL_SAVE_FIELDS,
  toNoteDraft,
  toNoteSummary,
  type NoteDraft,
  type NoteSaveApi,
  type NoteSaveDraftStorage,
  type NoteSaveEngineOptions,
  type NoteSaveHost,
  type NoteSaveSnapshot,
  type NoteSaveTimers,
  type SaveField,
  type SaveState,
} from "./note-save-model";

const KEEPALIVE_BODY_MAX_BYTES = 48 * 1024;

type SaveAttempt = { draft: NoteDraft; fields: Set<SaveField> };
type TimerHandle = unknown;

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
  readonly api: NoteSaveApi;
  private readonly storage: NoteSaveDraftStorage;
  readonly host: NoteSaveHost;
  private readonly timers: NoteSaveTimers;
  private readonly isOnline: () => boolean;
  private readonly saveTimers = new Map<string, TimerHandle>();
  private readonly draftRecoveryTimers = new Map<string, TimerHandle>();
  readonly pendingFields = new Map<string, Set<SaveField>>();
  private readonly inFlightSaves = new Map<string, Promise<number | undefined>>();
  readonly unconfirmedSaves = new Map<string, SaveAttempt>();
  readonly noteMutations = new Map<string, Promise<unknown>>();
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

  writeRecovery(draft: NoteDraft) {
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

  recordSaveFailure(noteId: string, reason: unknown) {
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

  getOpenNote(id: string) {
    const primary = this.host.getSelectedNote();
    if (primary?.id === id) return primary;
    const split = this.host.getSplitSelectedNote?.();
    return split?.id === id ? split : undefined;
  }

  saveFavorite = async (noteId: string, isFavorite: boolean) => {
    const localDraft = () => this.pendingSaves.get(noteId) ?? this.getOpenNote(noteId);
    let draft = localDraft();
    if (!draft) {
      const result = await this.api.getNote(noteId);
      draft = localDraft() ?? result.note;
    }
    await this.saveImmediately({ ...draft, isFavorite }, false, ["isFavorite"]);
  };

  moveNoteToNotebook = async (id: string, notebookId: string) =>
    runMoveNoteToNotebook(this, id, notebookId);

  toggleNoteTask = async (task: TaskSummary) => runToggleNoteTask(this, task);

  deleteNotebookAndMoveNotes = async (
    notebookId: string,
    expectedNoteCount: number | undefined,
    inbox: Notebook,
  ) => runDeleteNotebookAndMoveNotes(this, notebookId, expectedNoteCount, inbox);

  dispose = () => {
    for (const draft of this.pendingSaves.values()) this.writeRecovery(draft);
    void this.flushPendingSaves("keepalive");
    for (const timer of this.saveTimers.values()) this.timers.clearTimeout(timer);
    this.saveTimers.clear();
    for (const timer of this.draftRecoveryTimers.values()) this.timers.clearTimeout(timer);
    this.draftRecoveryTimers.clear();
  };
}
