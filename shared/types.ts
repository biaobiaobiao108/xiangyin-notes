export type NoteView = "all" | "inbox" | "favorites" | "trash";

export type NoteSort = "updated" | "created";

export type ImageAssetSummary = {
  id: string;
  url: string;
  originalName: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  createdAt: number;
};

export type User = {
  id: string;
  username: string;
};

export type WorkspaceSession = { configured: false } | { configured: true; user: User };

export type Notebook = {
  id: string;
  name: string;
  color: string;
  icon: string;
  isSystem: boolean;
  count: number;
  totalCount?: number;
  updatedAt: number;
};

export const NOTE_BATCH_LIMIT = 10_000;

export type SemanticAnchor =
  | { kind: "text"; quote: string; before?: string; after?: string }
  | { kind: "diagram"; fingerprint: string };

export type SemanticEvidence = {
  version: 1;
  heading?: string[];
  anchor?: SemanticAnchor;
};

export type SemanticEvidenceType = "direct" | "related" | "heading";

export type SemanticCitation = { snippet: string; evidence: SemanticEvidence };

export type SemanticNavigation =
  | { kind: "evidence"; evidence: SemanticEvidence; token: number; citations?: SemanticCitation[] }
  | { kind: "legacy"; snippet: string; position?: number; version: number; token: number };

export type NoteSummary = {
  id: string;
  title: string;
  preview: string;
  tags: string[];
  thumbnail: ImageAssetSummary | null;
  notebookId: string;
  notebookName: string;
  isFavorite: boolean;
  deletedAt: number | null;
  version: number;
  match?: { field: string; snippet?: string };
  semanticScore?: number;
  semanticSnippet?: string;
  semanticPosition?: number;
  semanticEvidence?: SemanticEvidence;
  semanticEvidenceType?: SemanticEvidenceType;
  semanticRelatedEvidence?: SemanticCitation[];
  createdAt: number;
  updatedAt: number;
};

export type Note = NoteSummary & {
  contentMarkdown: string;
};

export type SemanticSearchResponse = {
  reranked?: boolean;
  rerankStatus?: "success" | "disabled" | "invalid" | "timeout" | "http_error";
  lexicalStatus?: "success" | "error";
  degraded?: boolean;
  degradedReason?:
    | "embedding_timeout"
    | "embedding_error"
    | "rerank_invalid"
    | "rerank_timeout"
    | "rerank_http_error"
    | "lexical_error";
  notes: NoteSummary[];
  total: number;
  incomplete: boolean;
  pending: number;
  failed: number;
  truncated: boolean;
};

export type Memo = {
  id: string;
  contentMarkdown: string;
  tags: string[];
  version: number;
  createdAt: number;
  updatedAt: number;
};

export type MemoTagCount = {
  tag: string;
  count: number;
};

export type MemoDayCount = {
  date: string;
  count: number;
};

export type MemoFacets = {
  days: MemoDayCount[];
  tags: MemoTagCount[];
};

export type TaskSummary = {
  noteId: string;
  noteTitle: string;
  notebookId: string;
  notebookName: string;
  version: number;
  text: string;
  done: boolean;
  ordinal: number;
  depth: number;
};

export type RegisterTaskToggle = (
  noteId: string,
  apply: (task: TaskSummary) => boolean,
) => () => void;

export type ApiErrorPayload = {
  error: {
    code: string;
    message: string;
    fields?: Record<string, string>;
    current?: Note | Memo;
  };
};

export type NoteLinkSummary = {
  id: string;
  sourceNoteId: string;
  sourceNoteTitle: string;
  sourceNotebookName: string;
  targetTitle: string;
  targetNoteId: string;
  snippet: string;
  updatedAt: number;
};

export type UnlinkedMention = {
  snippetOffset: number;
  sourceNoteId: string;
  sourceNoteTitle: string;
  sourceNotebookName: string;
  snippet: string;
  matchIndex: number;
  matchText: string;
  sourceVersion: number;
  updatedAt: number;
};

export type OutgoingUnlinkedMention = UnlinkedMention & {
  targetNoteId: string;
  targetNoteTitle: string;
  targetNotebookName: string;
};

export const IMAGE_MAX_BYTES = 25 * 1024 * 1024;

export type NoteBacklinkCounts = {
  linkedReferences: number;
  unlinkedMentions: number;
  unlinkedMentionsComplete: boolean;
};

export type NoteBacklinksResponse = {
  linkedReferences: NoteLinkSummary[];
  unlinkedMentions: UnlinkedMention[];
  outgoingMentions?: OutgoingUnlinkedMention[];
  counts: NoteBacklinkCounts;
  truncated: boolean;
  nextCursor?: string | null;
};

export type NoteBacklinkCountsResponse = {
  counts: NoteBacklinkCounts;
};

export type KanbanStatus = "inbox" | "doing" | "done";

export type KanbanPlacement =
  | { beforeNoteId: string | null; afterNoteId?: never }
  | { beforeNoteId?: never; afterNoteId: string };

export type KanbanCard = {
  noteId: string;
  userId: string;
  status: KanbanStatus;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  note: NoteSummary;
};

export type KanbanCardsResponse = {
  cards: KanbanCard[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
};
