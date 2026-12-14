import type { Note, NoteSummary, NoteView, Notebook } from "../../../shared/types";
import {
  preserveNewerNoteSummaries,
  shouldInjectActiveNote,
  shouldKeepActiveNoteInList,
  sortNotes,
  toNoteSummary,
  type NoteUpdatedPosition,
} from "../helpers";

type NoteListPage = {
  notes: NoteSummary[];
  total?: number;
  nextCursor?: string | null;
};

type NoteListSnapshotOptions = {
  pages: readonly NoteListPage[];
  currentNotes: readonly NoteSummary[];
  excludedNoteIds: ReadonlySet<string>;
  missingDraftNotes: readonly Note[];
  active: Note | null;
  activeNoteId: string | null;
  selectedId: string | null;
  notebooks: Notebook[];
  view: NoteView;
  query: string;
  notebookId?: string;
  searchMode: "keyword" | "semantic";
  hasNextPage: boolean;
  isMissingDraft: (noteId: string) => boolean;
};

export type NoteListSnapshot = {
  notes: NoteSummary[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
  boundary: NoteUpdatedPosition | null;
  selectedId: string | null;
};

/** 把缓存分页投影成当前可见列表，同时保留本地较新的摘要。 */
export function buildNoteListSnapshot({
  pages,
  currentNotes,
  excludedNoteIds,
  missingDraftNotes,
  active,
  activeNoteId,
  selectedId,
  notebooks,
  view,
  query,
  notebookId,
  searchMode,
  hasNextPage,
  isMissingDraft,
}: NoteListSnapshotOptions): NoteListSnapshot {
  function* summaries() {
    for (const page of pages) yield* page.notes;
  }
  const latest = preserveNewerNoteSummaries(summaries(), currentNotes, excludedNoteIds);
  const injected = new Map<string, NoteSummary>();
  for (const note of searchMode === "semantic" && query ? [] : missingDraftNotes) {
    if (shouldKeepActiveNoteInList(note, notebooks, view, query, notebookId)) {
      injected.set(note.id, toNoteSummary(note));
    }
  }
  const presentInList = Boolean(active && latest.some((note) => note.id === active.id));
  if (
    active &&
    !(searchMode === "semantic" && query) &&
    shouldInjectActiveNote({
      active,
      activeNoteId,
      presentInList,
      missingDraft: Boolean(active && isMissingDraft(active.id)),
      inCurrentScope: Boolean(
        active && shouldKeepActiveNoteInList(active, notebooks, view, query, notebookId),
      ),
    })
  ) {
    injected.set(active.id, toNoteSummary(active));
  }
  if (injected.size) {
    for (const note of latest) injected.delete(note.id);
  }
  const notes = sortNotes(injected.size ? [...injected.values(), ...latest] : latest);
  const lastPage = pages.at(-1);
  return {
    notes,
    total: Math.max(pages[0]?.total ?? 0, notes.length),
    hasMore: hasNextPage,
    nextCursor: lastPage?.nextCursor ?? null,
    boundary: lastPage?.notes.at(-1) ?? null,
    selectedId:
      selectedId && notes.some((note) => note.id === selectedId)
        ? selectedId
        : (notes[0]?.id ?? null),
  };
}
