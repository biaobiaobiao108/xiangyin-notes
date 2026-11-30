import type { Note, NoteSummary } from "../../shared/types";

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
