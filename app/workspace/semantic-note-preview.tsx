import type { NoteSummary } from "../../shared/types";

export function SemanticNotePreview({
  note,
  previewClass,
  emptyClass,
  emptyText,
}: {
  note: NoteSummary;
  previewClass: string;
  emptyClass: string;
  emptyText: string;
}) {
  const evidence = note.semanticEvidence;
  const heading = evidence?.heading?.join(" / ");
  const text = evidence ? note.semanticSnippet : note.semanticSnippet || note.preview;
  if (!evidence) {
    return text ? (
      <span className={previewClass}>{text}</span>
    ) : (
      <span className={emptyClass}>{emptyText}</span>
    );
  }
  if (!heading && !text) return null;
  return (
    <span className="note-semantic-preview">
      {heading ? <span className="note-semantic-heading">{heading}</span> : null}
      {text ? <span className={previewClass}>{text}</span> : null}
    </span>
  );
}
