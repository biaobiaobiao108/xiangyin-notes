import type { JSONContent } from "@tiptap/core";
import type {
  ImageAssetSummary,
  Note,
  NoteSummary,
  RegisterTaskToggle,
  SemanticNavigation,
} from "../../shared/types";
import type { OutlineItem } from "../editor-metrics";
import type { SaveState } from "../services/note-save-model";
import type { WikiLinkTitleSearch } from "./wiki-link-suggestion";

export type NoteEditorProps = {
  note: Note;
  contentMarkdown?: string;
  searchQuery?: string;
  searchNavigationToken?: number;
  semanticNavigation?: SemanticNavigation | null;
  replaceRequest?: { noteId: string; token: number; query: string } | null;
  onReplaceRequestHandled?: (token: number) => void;
  taskNavigation?: { noteId: string; ordinal: number; text: string; token: number } | null;
  onTaskNavigationMissing?: () => void;
  saveState: SaveState;
  isLoading?: boolean;
  loadingLabel?: string;
  reloadToken?: number;
  focusRequested?: boolean;
  trashBusy?: boolean;
  onFocusHandled?: () => void;
  onChange: (noteId: string, patch: { title?: string; contentMarkdown?: string }) => void;
  onSaveNow: () => void;
  onReloadNote: () => void;
  onExportImage: () => void;
  onToggleFavorite: () => void;
  onMoveToTrash: () => void;
  onRestore: () => void;
  onPermanentDelete?: () => void;
  onOpenList?: () => void;
  onBackToCards?: () => void;
  onBackToKanban?: () => void;
  onUploadImage?: (
    file: File,
    dimensions: { width: number; height: number },
  ) => Promise<{ asset: ImageAssetSummary }>;
  onDeferImage: (noteId: string, image: JSONContent) => void;
  onBackgroundImageError: (filename: string) => void;
  deferredImages?: readonly JSONContent[];
  insertDeferredImages: (noteId: string, insert: (images: JSONContent[]) => boolean) => void;
  isMobileViewport?: boolean;
  mobileBackLabel?: string;
  focusMode?: boolean;
  autoReadingMode?: boolean;
  onToggleAutoReadingMode?: () => void;
  onExitAutoReadingMode?: () => void;
  onClearSearch?: () => void;
  typewriterMode?: boolean;
  outlineOpen: boolean;
  outlineItems: OutlineItem[];
  activeOutlineId?: string | null;
  onToggleOutline: () => void;
  onCloseOutline: () => void;
  onDismissOutline: () => void;
  onOutlineItemsChange: (items: OutlineItem[]) => void;
  onOutlineActiveChange: (id: string | null) => void;
  onOutlineNavigationReady: (navigate: ((id: string) => void) | null) => void;
  availableNotes?: NoteSummary[];
  onNavigateWikiLink?: (id: string) => void;
  onCreateAndLinkNote?: (title: string) => Promise<{ id: string; title: string } | null>;
  onSearchWikiLinkTitles?: WikiLinkTitleSearch;
  onNavigateToNote?: (id: string) => void;
  onMarkdownReaderChange?: (reader: ((noteId: string) => string | null) | null) => void;
  registerTaskToggle?: RegisterTaskToggle;
  onMarkdownDirtyChange?: (noteId: string, isDirty: boolean) => void;
  onToggleSplit?: () => void;
  isSplitActive?: boolean;
  onCloseSplit?: () => void;
  isActivePane?: boolean;
  onActivatePane?: () => void;
};
