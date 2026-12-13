import { measureEditor } from "./markdown-config";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import { useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type { NoteSummary } from "../../shared/types";
import type { EditorStats, OutlineItem } from "../editor-metrics";
import type { EditorTextBlockStatsCache, EditorTextStatsSnapshot } from "../editor-text-stats";
import { SearchHighlightExtension } from "../editor-search";
import { CalloutNode } from "./callout-node";
import { createCommonEditorExtensions } from "./common-extensions";
import { editorCoreExtensionOptions } from "./editor-config";
import { NoteAnnotation, NoteHighlight } from "./highlight-annotation";
import { ImageNode } from "./image-node";
import { ImageUploadPositions } from "./image-upload-position";
import { transactionMayChangeOutline } from "./outline-change";
import { SlashCommandExtension } from "./slash-command-menu";
import { TaskNavigationExtension } from "./task-navigation";
import { useEditorCaretScroll } from "./use-editor-caret-scroll";
import { useEditorMarkdownSync } from "./use-editor-markdown-sync";
import { useEditorProps } from "./use-editor-props";
import { useEditorSurfaceSync } from "./use-editor-surface-sync";
import { useEditorTypewriter } from "./use-editor-typewriter";
import { useMobileCaret } from "./use-mobile-caret";
import { EditableWikiLinkNode, useWikiLinkTitles } from "./wiki-link-node";
import { WikiLinkSuggestionExtension, type WikiLinkTitleSearch } from "./wiki-link-suggestion";

type UseNoteEditorInstanceOptions = {
  noteId: string;
  reloadToken: number;
  bodyEditable: boolean;
  isMobileViewport: boolean;
  typewriterMode: boolean;
  outlineItems: OutlineItem[];
  availableNotes: NoteSummary[];
  initialContentRef: MutableRefObject<string | null>;
  editorScrollRef: RefObject<HTMLDivElement | null>;
  titleInputRef: RefObject<HTMLTextAreaElement | null>;
  editorInstanceRef: MutableRefObject<Editor | null>;
  imageFileInputRef: RefObject<HTMLInputElement | null>;
  uploadImageFilesRef: MutableRefObject<(files: File[]) => void>;
  markdownOwnerRef: MutableRefObject<{ noteId: string; reloadToken: number }>;
  onChange: (noteId: string, patch: { title?: string; contentMarkdown?: string }) => void;
  onMarkdownDirtyChange?: (noteId: string, isDirty: boolean) => void;
  onOutlineItemsChange: (items: OutlineItem[]) => void;
  onNavigateWikiLink?: (targetId: string) => void;
  onCreateAndLinkNote?: (title: string) => Promise<{ id: string; title: string } | null>;
  onSearchWikiLinkTitles?: WikiLinkTitleSearch;
  onToggleAnnotationRef: MutableRefObject<(id: string) => void>;
  onClearAnnotationRef: MutableRefObject<() => void>;
  setEditorStats: Dispatch<SetStateAction<EditorStats>>;
  syncOutlineDirtyRef: MutableRefObject<boolean>;
  syncFrameRef: MutableRefObject<number | null>;
  syncStartedAtRef: MutableRefObject<number | null>;
  composingRef: MutableRefObject<boolean>;
  leakedCandidateRef: MutableRefObject<{
    key: string;
    blockStartPos: number;
    emptyAtStart: boolean;
  } | null>;
  imeCleanupTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  typewriterModeRef: MutableRefObject<boolean>;
  typewriterAnimRef: MutableRefObject<number | null>;
  typewriterTargetRef: MutableRefObject<number | null>;
  outlineHeadingElementsRef: MutableRefObject<Map<string, HTMLElement>>;
  outlineSelectionSynchronizedRef: MutableRefObject<boolean>;
  outlineFallbackSyncRef: MutableRefObject<(() => void) | null>;
  editorTextStatsSnapshotRef: MutableRefObject<EditorTextStatsSnapshot | null>;
  editorTextBlockStatsRef: MutableRefObject<EditorTextBlockStatsCache>;
};

export function useNoteEditorInstance({
  noteId,
  reloadToken,
  bodyEditable,
  isMobileViewport,
  typewriterMode,
  outlineItems,
  availableNotes,
  initialContentRef,
  editorScrollRef,
  titleInputRef,
  editorInstanceRef,
  imageFileInputRef,
  uploadImageFilesRef,
  markdownOwnerRef,
  onChange,
  onMarkdownDirtyChange,
  onOutlineItemsChange,
  onNavigateWikiLink,
  onCreateAndLinkNote,
  onSearchWikiLinkTitles,
  onToggleAnnotationRef,
  onClearAnnotationRef,
  setEditorStats,
  syncOutlineDirtyRef,
  syncFrameRef,
  syncStartedAtRef,
  composingRef,
  leakedCandidateRef,
  imeCleanupTimerRef,
  typewriterModeRef,
  typewriterAnimRef,
  typewriterTargetRef,
  outlineHeadingElementsRef,
  outlineSelectionSynchronizedRef,
  outlineFallbackSyncRef,
  editorTextStatsSnapshotRef,
  editorTextBlockStatsRef,
}: UseNoteEditorInstanceOptions) {
  const mobileViewportRef = useRef(isMobileViewport);
  mobileViewportRef.current = isMobileViewport;
  const mobileCaretScrollRef = useRef<() => void>(() => undefined);
  const isPastingRef = useRef(false);
  const smoothScrollToHeadRef = useRef<(view: Editor["view"]) => void>(() => undefined);
  const onChangeRef = useRef(onChange);
  const onMarkdownDirtyChangeRef = useRef(onMarkdownDirtyChange);
  const surfaceSyncRef = useRef<
    (instance: Editor, outlineMayHaveChanged?: boolean, transaction?: Transaction) => void
  >(() => undefined);
  const outlineItemsRef = useRef(outlineItems);
  const availableNotesRef = useRef(availableNotes);
  const onNavigateWikiLinkRef = useRef(onNavigateWikiLink);
  const onCreateAndLinkNoteRef = useRef(onCreateAndLinkNote);
  const onSearchWikiLinkTitlesRef = useRef(onSearchWikiLinkTitles);

  // 最新值与回调统一在 effect 中写入 ref，避免渲染阶段直接赋值在并发渲染下产生非幂等副作用。
  useEffect(() => {
    markdownOwnerRef.current.noteId = noteId;
    markdownOwnerRef.current.reloadToken = reloadToken;
    onChangeRef.current = onChange;
    onMarkdownDirtyChangeRef.current = onMarkdownDirtyChange;
    typewriterModeRef.current = typewriterMode;
    outlineItemsRef.current = outlineItems;
    availableNotesRef.current = availableNotes;
    onNavigateWikiLinkRef.current = onNavigateWikiLink;
    onCreateAndLinkNoteRef.current = onCreateAndLinkNote;
    onSearchWikiLinkTitlesRef.current = onSearchWikiLinkTitles;
  });

  const scheduleEditorSurfaceSync = useEditorSurfaceSync({
    editorTextStatsSnapshotRef,
    editorTextBlockStatsRef,
    setEditorStats,
    outlineHeadingElementsRef,
    onOutlineItemsChange,
    syncOutlineDirtyRef,
    syncFrameRef,
    syncStartedAtRef,
    composingRef,
  });

  const extensions = useMemo(
    () => [
      ...createCommonEditorExtensions({ placeholder: "从一句话开始……" }),
      NoteHighlight,
      NoteAnnotation,
      TaskNavigationExtension,
      CalloutNode,
      ImageNode,
      ImageUploadPositions,
      EditableWikiLinkNode,
      SlashCommandExtension.configure({ onPickImage: () => imageFileInputRef.current?.click() }),
      WikiLinkSuggestionExtension.configure({
        getNotes: () => availableNotesRef.current,
        searchTitles: (query, signal) =>
          onSearchWikiLinkTitlesRef.current?.(query, signal) ??
          Promise.resolve({ matches: [], exactMatch: false }),
        onCreateNote: (title) => onCreateAndLinkNoteRef.current?.(title) ?? Promise.resolve(null),
      }),
      SearchHighlightExtension,
    ],
    [imageFileInputRef],
  );

  const { smoothScrollToHead, alignTypewriter } = useEditorCaretScroll({
    mobileViewportRef,
    mobileCaretScrollRef,
    editorScrollRef,
    typewriterModeRef,
    typewriterAnimRef,
    typewriterTargetRef,
  });
  smoothScrollToHeadRef.current = smoothScrollToHead;

  const { alignTypewriterRef, cancelTypewriterAnimation } = useEditorTypewriter({
    noteId,
    typewriterMode,
    editorScrollRef,
    editorInstanceRef,
    typewriterModeRef,
    typewriterAnimRef,
    typewriterTargetRef,
    alignTypewriter,
  });

  const editorProps = useEditorProps({
    mobileViewportRef,
    onNavigateWikiLinkRef,
    onToggleAnnotationRef,
    onClearAnnotationRef,
    uploadImageFilesRef,
    editorInstanceRef,
    isPastingRef,
    smoothScrollToHeadRef,
    typewriterModeRef,
    alignTypewriterRef,
    mobileCaretScrollRef,
    composingRef,
    leakedCandidateRef,
    imeCleanupTimerRef,
    surfaceSyncRef,
  });
  surfaceSyncRef.current = scheduleEditorSurfaceSync;

  const {
    readDirtyMarkdown,
    flushMarkdownChange,
    clearMarkdownSyncTimer,
    resetMarkdownDirtyState,
    scheduleMarkdownChange,
  } = useEditorMarkdownSync({
    editorInstanceRef,
    markdownOwnerRef,
    onChangeRef,
    onMarkdownDirtyChangeRef,
  });

  if (measureEditor) performance.mark("editor:start");
  const editor = useEditor({
    injectCSS: false,
    editable: bodyEditable,
    extensions,
    coreExtensionOptions: editorCoreExtensionOptions,
    content: initialContentRef.current,
    contentType: "markdown",
    editorProps: {
      ...editorProps,
      attributes: { ...editorProps.attributes, "aria-label": "笔记正文" },
    },
    onUpdate: ({ editor: instance, transaction }) => {
      // The trailing-node plugin can append an empty paragraph on a selection-only update.
      if (transaction.docChanged) scheduleMarkdownChange(instance);
      if (typewriterModeRef.current && !instance.view.composing && !composingRef.current) {
        alignTypewriterRef.current(instance);
      }
      if (instance.view.composing || composingRef.current) return;
      surfaceSyncRef.current(instance, transactionMayChangeOutline(transaction), transaction);
    },
  });

  if (measureEditor) performance.mark("editor:end");
  const wikiLinkTitles = useWikiLinkTitles(editor, availableNotes);

  useLayoutEffect(() => {
    if (!editor) return;
    return () => {
      // Dispose before EditorContent clears its node views and redraws the outgoing document.
      try {
        flushMarkdownChange(editor);
      } finally {
        editor.destroy();
      }
    };
  }, [editor, flushMarkdownChange]);

  mobileCaretScrollRef.current = useMobileCaret(
    editor,
    editorScrollRef,
    titleInputRef,
    isMobileViewport,
  );

  // Keep these refs live for callers that read them through the returned API.
  void outlineSelectionSynchronizedRef;
  void outlineFallbackSyncRef;

  return {
    editor,
    wikiLinkTitles,
    outlineItemsRef,
    onMarkdownDirtyChangeRef,
    scheduleEditorSurfaceSync,
    readDirtyMarkdown,
    flushMarkdownChange,
    clearMarkdownSyncTimer,
    resetMarkdownDirtyState,
    alignTypewriterRef,
    cancelTypewriterAnimation,
  };
}
