import { useCallback, useEffect, useRef, useState } from "react";
import { applySavedTaskToggle } from "./editor/task-navigation";
import { EditorContent } from "@tiptap/react";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { ImageDown, Star, Trash2, Undo2 } from "lucide-react";
import {
  type ImageAssetSummary,
  type Note,
  type NoteSummary,
  type SemanticCitation,
  type SemanticNavigation,
  type TaskSummary,
} from "../shared/types";
import { dispatchKeyboardContextMenu } from "./context-menu";
import {
  countEditorText,
  getOutlineStructureKey,
  type EditorStats,
  type OutlineItem,
} from "./editor-metrics";
import { type EditorTextBlockStatsCache, type EditorTextStatsSnapshot } from "./editor-text-stats";
import { EditorHeader } from "./editor/editor-header";
import { EditorSwitchOverlay, EditorUploadNotice } from "./editor/editor-overlays";
import type { SaveState } from "./services/note-save-engine";
import {
  bottomScrollTop,
  computeElementScrollTop,
  resolveNoteNavigation,
} from "./editor/document-navigation";
import { FloatingScrollbar } from "./floating-scrollbar";
import { cancelScrollIntent, hasScrollIntent, startScrollIntent } from "./ui/scroll-intent";
import { EditorFloatingTools } from "./editor/editor-panels";
import { BacklinksDialog } from "./editor/backlinks-panel";
import { WikiLinkTitles } from "./editor/wiki-link-node";
import { type WikiLinkTitleSearch } from "./editor/wiki-link-suggestion";
import { TableScrollbars } from "./editor/table-scrollbars";
import { CardOutline } from "./editor/card-outline";
import { MobileEditorFooter, MobileEditorOutline } from "./editor/mobile-editor-controls";
import { syncEditorActiveOutline, type OutlineScrollAnchor } from "./editor/outline-headings";
import { useEditorOutlineNavigation } from "./editor/use-editor-outline-navigation";
import { prepareMarkdownForEditor } from "./editor/prepare-markdown";
import { BlockDragHandle } from "./editor/block-drag-handle";
import { useEditorContextMenu } from "./editor/use-editor-context-menu";
import { useEditorAnnotations } from "./editor/annotation-overlay";
import { useScrollEdges } from "./ui/use-scroll-edges";
import { AutoReadingHUD } from "./editor/auto-reading-hud";
import { useEditorSearch } from "./editor/use-editor-search";
import {
  findSemanticEvidenceTarget,
  findSemanticNavigationMatch,
} from "./editor/semantic-navigation";
import { searchHighlightPluginKey } from "./editor-search";
import { useEditorImageUpload } from "./editor/use-editor-image-upload";
import { useEditorNoteLifecycle } from "./editor/use-editor-note-lifecycle";
import { useNoteEditorInstance } from "./editor/use-note-editor-instance";
import "./editor/mobile-editor.css";

const NO_AVAILABLE_NOTES: NoteSummary[] = [];

export type RegisterTaskToggle = (
  noteId: string,
  apply: (task: TaskSummary) => boolean,
) => () => void;

export function NoteEditor({
  note,
  contentMarkdown = note.contentMarkdown,
  searchQuery = "",
  searchNavigationToken = 0,
  semanticNavigation = null,
  replaceRequest = null,
  onReplaceRequestHandled,
  taskNavigation = null,
  onTaskNavigationMissing,
  saveState,
  isLoading = false,
  loadingLabel = "正在打开笔记…",
  reloadToken = 0,
  focusRequested = false,
  trashBusy = false,
  onFocusHandled,
  onChange,
  onSaveNow,
  onReloadNote,
  onExportImage,
  onToggleFavorite,
  onMoveToTrash,
  onRestore,
  onPermanentDelete,
  onOpenList,
  onBackToCards,
  onBackToKanban,
  onUploadImage,
  onDeferImage,
  onBackgroundImageError,
  deferredImages,
  insertDeferredImages,
  isMobileViewport = false,
  mobileBackLabel = "笔记列表",
  focusMode = false,
  onClearSearch,
  autoReadingMode = false,
  onToggleAutoReadingMode,
  onExitAutoReadingMode,
  typewriterMode = false,
  outlineOpen,
  outlineItems,
  activeOutlineId,
  onToggleOutline,
  onCloseOutline,
  onOutlineItemsChange,
  onOutlineActiveChange,
  onOutlineNavigationReady,
  availableNotes = NO_AVAILABLE_NOTES,
  onNavigateWikiLink,
  onCreateAndLinkNote,
  onSearchWikiLinkTitles,
  onNavigateToNote,
  onMarkdownReaderChange,
  registerTaskToggle,
  onMarkdownDirtyChange,
  onToggleSplit,
  isSplitActive = false,
  onCloseSplit,
  isActivePane,
  onActivatePane,
}: {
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
}) {
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const editorInstanceRef = useRef<Editor | null>(null);
  const outlineTriggerRef = useRef<HTMLButtonElement>(null);
  const syncFrameRef = useRef<number | null>(null);
  const syncStartedAtRef = useRef<number | null>(null);
  const syncOutlineDirtyRef = useRef(false);
  const editorTextBlockStatsRef = useRef<EditorTextBlockStatsCache>(
    new WeakMap<ProseMirrorNode, EditorStats>(),
  );
  const markdownOwnerRef = useRef({ noteId: note.id, reloadToken });
  const composingRef = useRef(false);
  const leakedCandidateRef = useRef<{
    key: string;
    blockStartPos: number;
    emptyAtStart: boolean;
  } | null>(null);
  const imeCleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeEditorNoteIdRef = useRef(note.id);
  const initialContentRef = useRef<string | null>(null);
  if (initialContentRef.current === null) {
    initialContentRef.current = prepareMarkdownForEditor(contentMarkdown);
  }

  const outlineScrollAnimRef = useRef<number | null>(null);
  const outlineScrollAnchorRef = useRef<OutlineScrollAnchor | null>(null);
  const cancelOutlineSmoothScroll = useCallback(() => {
    if (outlineScrollAnimRef.current !== null) {
      cancelAnimationFrame(outlineScrollAnimRef.current);
      outlineScrollAnimRef.current = null;
    }
    outlineScrollAnchorRef.current = null;
  }, []);
  const [editorStats, setEditorStats] = useState<EditorStats>(() => countEditorText(""));
  const editorScrollEdges = useScrollEdges(
    editorScrollRef,
    `${note.id}\0${note.updatedAt}\0${editorStats.characterCount}`,
  );
  const editorTextStatsSnapshotRef = useRef<EditorTextStatsSnapshot | null>(null);
  const bodyEditable = !note.deletedAt && !trashBusy && !autoReadingMode;
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const backlinksReturnFocusRef = useRef<HTMLElement | null>(null);
  const {
    imageFileInputRef,
    imageUploadMessageRef,
    imageUploadMessageId,
    uploadImageFilesRef,
    imageUploadState,
    imageUploadMessage,
    clearImageUploadMessage,
  } = useEditorImageUpload({
    editorInstanceRef,
    noteId: note.id,
    reloadToken,
    deleted: Boolean(note.deletedAt),
    locked: isLoading || trashBusy || autoReadingMode,
    onUploadImage,
    onDeferImage,
    onBackgroundImageError,
  });
  const typewriterModeRef = useRef(typewriterMode);
  const typewriterAnimRef = useRef<number | null>(null);
  const typewriterTargetRef = useRef<number | null>(null);
  const outlineFallbackSyncRef = useRef<(() => void) | null>(null);
  const outlineHeadingElementsRef = useRef(new Map<string, HTMLElement>());
  const outlineSelectionSynchronizedRef = useRef(false);
  const outlineStructureKey = getOutlineStructureKey(outlineItems);

  const onToggleAnnotationRef = useRef<(id: string) => void>(() => undefined);
  const onClearAnnotationRef = useRef<() => void>(() => undefined);

  const {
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
  } = useNoteEditorInstance({
    noteId: note.id,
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
  });

  useEffect(() => {
    return registerTaskToggle?.(note.id, (task) => {
      const editor = editorInstanceRef.current;
      if (
        !editor ||
        editor.isDestroyed ||
        activeEditorNoteIdRef.current !== task.noteId ||
        !applySavedTaskToggle(editor, task)
      )
        return false;
      resetMarkdownDirtyState();
      onMarkdownDirtyChangeRef.current?.(task.noteId, false);
      return true;
    });
  }, [note.id, onMarkdownDirtyChangeRef, registerTaskToggle, resetMarkdownDirtyState]);

  const beginExternalScroll = useCallback(() => {
    cancelOutlineSmoothScroll();
    if (typewriterAnimRef.current !== null) cancelTypewriterAnimation();
  }, [cancelOutlineSmoothScroll, cancelTypewriterAnimation]);

  const scrollToEditorMatch = useCallback(
    (behavior: ScrollBehavior) => {
      const container = editorScrollRef.current;
      if (!container || !editor || editor.isDestroyed) return;
      beginExternalScroll();
      startScrollIntent({
        container,
        content: documentRef.current,
        behavior,
        resolveTop: () => {
          const element = editor.view.dom.querySelector<HTMLElement>(
            ".editor-search-match--active",
          );
          return element && container.contains(element)
            ? computeElementScrollTop(container, element)
            : null;
        },
      });
    },
    [beginExternalScroll, editor],
  );

  const scrollToEditorTop = useCallback(
    (behavior: ScrollBehavior) => {
      const container = editorScrollRef.current;
      if (!container) return;
      beginExternalScroll();
      cancelScrollIntent(container);
      container.scrollTo({ top: 0, behavior });
    },
    [beginExternalScroll],
  );

  const search = useEditorSearch({
    editor,
    noteId: note.id,
    title: note.title,
    searchQuery,
    searchNavigationToken,
    semanticNavigationActive: Boolean(semanticNavigation),
    reloadToken,
    replaceRequest,
    onReplaceRequestHandled,
    isLoading,
    editorLocked: isLoading || trashBusy || autoReadingMode,
    isMobileViewport,
    editorScrollRef,
    titleInputRef,
    scrollToMatch: scrollToEditorMatch,
    scrollToTop: scrollToEditorTop,
    onClearSearch,
  });
  const {
    searchNavigation,
    replaceOpen,
    replaceQuery,
    replacementText,
    setReplaceQuery,
    setReplacementText,
    syncSearchNavigation,
    moveSearchMatch,
    replaceCurrent,
    replaceAll,
    closeReplace,
    toggleReplace,
  } = search;

  const handleSaveNow = useCallback(() => {
    flushMarkdownChange();
    onSaveNow();
  }, [flushMarkdownChange, onSaveNow]);

  const syncActiveOutlineFromSelection = useCallback(
    (instance: Editor) => {
      const synchronized = syncEditorActiveOutline(
        instance,
        editorScrollRef.current,
        outlineItemsRef.current,
        outlineHeadingElementsRef.current,
        onOutlineActiveChange,
      );
      if (synchronized) cancelOutlineSmoothScroll();
      return synchronized;
    },
    [cancelOutlineSmoothScroll, onOutlineActiveChange, outlineItemsRef],
  );

  const {
    backlinkCount,
    backlinkCountIncomplete,
    setBacklinkCount,
    setBacklinkCountIncomplete,
    deferredLoading,
  } = useEditorNoteLifecycle({
    editor,
    note,
    contentMarkdown,
    reloadToken,
    isLoading,
    bodyEditable,
    editorLocked: isLoading || trashBusy || autoReadingMode,
    focusRequested,
    isMobileViewport,
    deferredImages,
    taskNavigation,
    onFocusHandled,
    onTaskNavigationMissing,
    onCloseOutline,
    onOutlineItemsChange,
    onOutlineActiveChange,
    onOutlineNavigationReady,
    onMarkdownReaderChange,
    onMarkdownDirtyChangeRef,
    insertDeferredImages,
    readDirtyMarkdown,
    flushMarkdownChange,
    clearMarkdownSyncTimer,
    resetMarkdownDirtyState,
    scheduleEditorSurfaceSync,
    syncSearchNavigation,
    syncActiveOutlineFromSelection,
    cancelOutlineSmoothScroll,
    setEditorStats,
    editorInstanceRef,
    editorScrollRef,
    documentRef,
    titleInputRef,
    initialContentRef,
    activeEditorNoteIdRef,
    syncFrameRef,
    syncStartedAtRef,
    syncOutlineDirtyRef,
    imeCleanupTimerRef,
    leakedCandidateRef,
    composingRef,
    outlineHeadingElementsRef,
    outlineSelectionSynchronizedRef,
    outlineFallbackSyncRef,
    typewriterModeRef,
    alignTypewriterRef,
    markdownOwnerRef,
  });
  const loadingLocked = isLoading || deferredLoading;
  const editorLocked = loadingLocked || trashBusy || autoReadingMode;

  useEffect(() => {
    const container = editorScrollRef.current;
    return () => {
      if (container) cancelScrollIntent(container);
    };
  }, [editorScrollRef, note.id, reloadToken]);

  useEffect(() => {
    if (!autoReadingMode) return;
    beginExternalScroll();
    cancelScrollIntent(editorScrollRef.current);
  }, [autoReadingMode, beginExternalScroll, editorScrollRef]);

  useEffect(() => {
    if (!editor || !typewriterMode) return;
    const content = documentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const container = editorScrollRef.current;
        if (!container || editor.isDestroyed || hasScrollIntent(container)) return;
        alignTypewriterRef.current(editor);
      });
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [alignTypewriterRef, editor, editorScrollRef, typewriterMode]);

  const [selectedCitation, setSelectedCitation] = useState<{
    navigation: SemanticNavigation;
    citation: SemanticCitation;
  }>();
  const currentCitation =
    selectedCitation?.navigation === semanticNavigation ? selectedCitation : undefined;
  const citations =
    semanticNavigation?.kind === "evidence" ? semanticNavigation.citations : undefined;

  useEffect(() => {
    if (!editor || isLoading || !semanticNavigation) return;
    if (semanticNavigation.kind === "legacy" && semanticNavigation.version !== note.version) return;
    const container = editorScrollRef.current;
    if (!container) return;
    let frame: number | null = null;
    const resolveTarget = (doc: ProseMirrorNode) => {
      if (semanticNavigation.kind === "evidence")
        return findSemanticEvidenceTarget(
          doc,
          currentCitation?.citation.evidence ?? semanticNavigation.evidence,
          wikiLinkTitles,
        );
      const match = findSemanticNavigationMatch(
        doc,
        semanticNavigation.snippet,
        semanticNavigation.position,
      );
      return match ? { kind: "text" as const, from: match.from, to: match.to } : null;
    };
    const scheduleNavigation = (retry = true) => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        if (editor.isDestroyed || !editor.isInitialized) return;
        const doc = editor.state.doc;
        const target = resolveTarget(doc);
        if (!target) return;
        if (target.kind === "text") {
          editor.view.dispatch(
            editor.state.tr.setMeta(searchHighlightPluginKey, {
              type: "semanticRange",
              match: target,
            }),
          );
        }
        // A newly mounted editor can append its trailing paragraph on this transaction.
        if (editor.state.doc !== doc) {
          if (retry) scheduleNavigation(false);
          return;
        }
        beginExternalScroll();
        startScrollIntent({
          container,
          content: documentRef.current,
          resolveTop: () => {
            if (editor.isDestroyed || editor.state.doc !== doc) return null;
            if (target.kind === "block") {
              const element = editor.view.nodeDOM(target.from);
              return element instanceof HTMLElement
                ? computeElementScrollTop(container, element)
                : null;
            }
            const coordinates = editor.view.coordsAtPos(target.from);
            return (
              container.scrollTop +
              coordinates.top -
              container.getBoundingClientRect().top -
              container.clientHeight / 3
            );
          },
        });
      });
    };
    const navigate = () => scheduleNavigation();
    editor.on("mount", navigate);
    editor.on("create", navigate);
    navigate();
    return () => {
      editor.off("mount", navigate);
      editor.off("create", navigate);
      if (frame !== null) cancelAnimationFrame(frame);
      cancelScrollIntent(container);
      if (container.isConnected && !editor.isDestroyed)
        editor.view.dispatch(
          editor.state.tr.setMeta(searchHighlightPluginKey, { type: "query", query: "" }),
        );
    };
  }, [
    editor,
    isLoading,
    note.id,
    note.version,
    reloadToken,
    semanticNavigation,
    currentCitation,
    wikiLinkTitles,
    beginExternalScroll,
  ]);

  const scrollToOutlineItem = useEditorOutlineNavigation({
    editor,
    editorScrollRef,
    documentRef,
    outlineFallbackSyncRef,
    outlineItemsRef,
    outlineHeadingElementsRef,
    outlineSelectionSynchronizedRef,
    outlineScrollAnchorRef,
    outlineScrollAnimRef,
    outlineItems,
    outlineStructureKey,
    cancelOutlineSmoothScroll,
    onOutlineActiveChange,
  });

  useEffect(() => {
    onOutlineNavigationReady(scrollToOutlineItem);
    return () => onOutlineNavigationReady(null);
  }, [onOutlineNavigationReady, scrollToOutlineItem]);

  const saveLabel =
    saveState === "saving"
      ? "保存中"
      : saveState === "conflict"
        ? "检测到版本冲突，点击重新载入"
        : saveState === "error"
          ? "保存失败，点击重试"
          : saveState === "missing"
            ? "笔记已移除"
            : "已保存";
  const annotations = useEditorAnnotations({
    editor,
    noteId: note.id,
    contentVersion: note.version,
    locked: editorLocked,
    deleted: Boolean(note.deletedAt),
    scrollRef: editorScrollRef,
    layoutMode: onBackToCards ? "cards" : "three-column",
    mobile: isMobileViewport,
  });
  onToggleAnnotationRef.current = annotations.toggleExpanded;
  onClearAnnotationRef.current = annotations.clearActive;
  const contextMenu = useEditorContextMenu({
    editor,
    noteId: note.id,
    locked: editorLocked,
    deleted: Boolean(note.deletedAt),
    onTitleChange: (title) => onChange(note.id, { title }),
    onAddAnnotation: annotations.openCreate,
    onEditAnnotation: annotations.startEdit,
    onDeleteAnnotation: annotations.deleteAnnotations,
    noteActions: [
      { label: "导出图片", icon: ImageDown, disabled: editorLocked, onSelect: onExportImage },
      ...(note.deletedAt
        ? [{ label: "恢复笔记", icon: Undo2, disabled: editorLocked, onSelect: onRestore }]
        : [
            {
              label: note.isFavorite ? "取消收藏" : "收藏笔记",
              icon: Star,
              disabled: editorLocked,
              onSelect: onToggleFavorite,
            },
            {
              label: "移入回收站",
              icon: Trash2,
              separator: true,
              danger: true,
              disabled: editorLocked,
              onSelect: onMoveToTrash,
            },
          ]),
    ],
  });
  return (
    <section
      className={`editor-panel ${deferredLoading ? "is-loading" : ""} ${focusMode ? "is-focus-mode" : ""} ${autoReadingMode ? "is-auto-reading-mode" : ""} ${isMobileViewport ? "is-mobile-editor" : ""} ${isActivePane ? "is-active-pane" : ""}`}
      aria-label="笔记编辑器"
      aria-busy={isLoading || deferredLoading || trashBusy}
      onPointerDown={onActivatePane}
      onFocusCapture={onActivatePane}
      onContextMenu={contextMenu.onContextMenu}
      onKeyDown={(event) => {
        dispatchKeyboardContextMenu(event, "dialog, [role='menu']");
        if (
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229 &&
          (event.ctrlKey || event.metaKey) &&
          event.key === "s"
        ) {
          event.preventDefault();
          handleSaveNow();
        }
      }}
    >
      <EditorHeader
        isMobileViewport={isMobileViewport}
        note={note}
        mobileBackLabel={mobileBackLabel}
        editorLocked={editorLocked}
        trashBusy={trashBusy}
        backlinkCount={backlinkCount}
        backlinkCountIncomplete={backlinkCountIncomplete}
        backlinksOpen={backlinksOpen}
        saveState={saveState}
        saveLabel={saveLabel}
        imageUploadState={imageUploadState}
        imageUploadMessage={imageUploadMessage}
        imageFileInputRef={imageFileInputRef}
        uploadImageFilesRef={uploadImageFilesRef}
        focusMode={focusMode}
        autoReadingMode={autoReadingMode}
        isSplitActive={isSplitActive}
        onUploadImage={onUploadImage}
        onCloseSplit={onCloseSplit}
        onToggleSplit={onToggleSplit}
        onBackToKanban={onBackToKanban}
        onBackToCards={onBackToCards}
        onOpenList={onOpenList}
        onNavigateToNote={onNavigateToNote}
        onOpenBacklinks={(trigger) => {
          backlinksReturnFocusRef.current = trigger;
          setBacklinksOpen(true);
        }}
        onToggleFavorite={onToggleFavorite}
        onMoveToTrash={onMoveToTrash}
        onRestore={onRestore}
        onPermanentDelete={onPermanentDelete}
        onToggleAutoReadingMode={onToggleAutoReadingMode}
        onExportImage={onExportImage}
        onSaveNow={handleSaveNow}
        onReloadNote={onReloadNote}
      />
      {citations && semanticNavigation && !focusMode && !autoReadingMode && (
        <div className="editor-semantic-citations" role="group" aria-label="搜索引文">
          {citations.map((citation) => (
            <button
              key={citation.snippet}
              type="button"
              className="text-button"
              aria-current={
                (currentCitation?.citation ?? citations[0]) === citation ? "location" : undefined
              }
              onClick={() => setSelectedCitation({ navigation: semanticNavigation, citation })}
            >
              {citation.evidence.heading?.at(-1) ? (
                <strong>{citation.evidence.heading.at(-1)} </strong>
              ) : null}
              {citation.snippet}
            </button>
          ))}
        </div>
      )}
      {imageUploadMessage && (
        <EditorUploadNotice
          message={imageUploadMessage}
          messageId={imageUploadMessageId}
          messageRef={imageUploadMessageRef}
          onDismiss={clearImageUploadMessage}
        />
      )}
      {isMobileViewport && onUploadImage && !note.deletedAt && (
        <input
          ref={imageFileInputRef}
          className="visually-hidden"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          tabIndex={-1}
          aria-label="选择要上传的图片文件"
          onChange={(event) => {
            uploadImageFilesRef.current(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
      )}
      <div
        className={`editor-scroll-shell scroll-edge${editorScrollEdges.before ? " has-scroll-before" : ""}${editorScrollEdges.after ? " has-scroll-after" : ""}`}
      >
        <div
          id="editor-scroll-region"
          className={`editor-scroll floating-scrollbar-target ${typewriterMode ? "is-typewriter-mode" : ""} ${autoReadingMode ? "is-auto-reading" : ""}`}
          ref={editorScrollRef}
          onClick={(event) => {
            const target = event.target as HTMLElement | null;
            if (
              !target?.closest(".annotation-card, .note-annotation, [role='dialog'], [role='menu']")
            ) {
              onClearAnnotationRef.current();
            }
          }}
          onKeyDownCapture={(event) => {
            const target = event.target;
            if (!(target instanceof HTMLElement) || editor?.view.composing || composingRef.current)
              return;
            if (target.closest("input, textarea, button, select, [role='dialog'], [role='menu']"))
              return;
            // 在 ProseMirror 处理前滚动整篇笔记，保留正文光标与选区。
            const command = resolveNoteNavigation(event.nativeEvent, event.currentTarget);
            if (!command) return;
            const behavior: ScrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)")
              .matches
              ? "auto"
              : "smooth";
            event.preventDefault();
            event.stopPropagation();
            cancelOutlineSmoothScroll();
            if (typewriterAnimRef.current !== null) cancelTypewriterAnimation();
            const container = event.currentTarget;
            if (command.bottom) {
              startScrollIntent({
                container,
                content: documentRef.current,
                behavior,
                resolveTop: () => bottomScrollTop(container),
              });
            } else {
              cancelScrollIntent(container);
              container.scrollTo({ top: command.top, behavior });
            }
          }}
        >
          <div className="table-edge-controls-anchor" />
          <div
            className="editor-document editor-document--entering"
            ref={documentRef}
            onAnimationEnd={() =>
              documentRef.current?.classList.remove("editor-document--entering")
            }
          >
            {note.deletedAt && (
              <div className="trashed-banner" role="status">
                <span>此笔记已在回收站中，恢复后可继续编辑。</span>
                <button
                  className="text-button"
                  type="button"
                  onClick={onRestore}
                  disabled={editorLocked || trashBusy}
                >
                  立即恢复
                </button>
              </div>
            )}
            <textarea
              ref={titleInputRef}
              className="note-title-input"
              rows={1}
              value={note.title}
              maxLength={200}
              readOnly={Boolean(note.deletedAt) || editorLocked}
              onChange={(event) => onChange(note.id, { title: event.target.value })}
              onBlur={() => {
                const trimmed = note.title.trim();
                if (trimmed !== note.title) onChange(note.id, { title: trimmed });
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  editor?.commands.focus("start");
                }
              }}
              aria-label="笔记标题"
              placeholder="未命名笔记"
            />
            <h1 className="visually-hidden">{note.title.trim() || "未命名笔记"}</h1>
            {/* 临时加载锁通过 inert 阻止交互，避免 Safari 因 contenteditable 变化重排整篇正文。 */}
            <WikiLinkTitles.Provider value={wikiLinkTitles}>
              <EditorContent editor={editor} inert={loadingLocked} />
            </WikiLinkTitles.Provider>
            <BlockDragHandle
              editor={editor}
              containerRef={documentRef}
              scrollRef={editorScrollRef}
              disabled={editorLocked || isMobileViewport || Boolean(note.deletedAt)}
            />
            <TableScrollbars rootRef={documentRef} />
            {annotations.overlay}
          </div>
        </div>
        <FloatingScrollbar
          scrollTargetRef={editorScrollRef}
          contentRef={documentRef}
          controlsId="editor-scroll-region"
          ariaLabel="编辑器滚动条"
          placement="right"
          onBeforeScroll={beginExternalScroll}
        />
        {autoReadingMode && (
          <AutoReadingHUD scrollTargetRef={editorScrollRef} onExit={onExitAutoReadingMode} />
        )}
      </div>
      {deferredLoading && <EditorSwitchOverlay label={loadingLabel} />}
      <EditorFloatingTools
        editor={editor}
        outlineTriggerRef={outlineTriggerRef}
        outlineOpen={outlineOpen}
        editorStats={editorStats}
        onToggleOutline={onToggleOutline}
        hideOutlineTrigger={focusMode || isMobileViewport}
        searchNavigation={searchNavigation}
        searchQuery={searchQuery}
        replaceOpen={replaceOpen}
        replaceQuery={replaceQuery}
        replacementText={replacementText}
        replaceMatchNavigation={searchNavigation}
        onToggleReplace={toggleReplace}
        onChangeReplaceQuery={setReplaceQuery}
        onChangeReplacementText={setReplacementText}
        onMoveReplaceMatch={moveSearchMatch}
        onReplaceCurrent={replaceCurrent}
        onReplaceAll={replaceAll}
        onCloseReplace={closeReplace}
        deferredLoading={editorLocked}
        onMoveSearchMatch={moveSearchMatch}
        onClearSearch={onClearSearch}
      />
      {isMobileViewport && (
        <MobileEditorFooter
          stats={editorStats}
          outlineOpen={outlineOpen}
          outlineTriggerRef={outlineTriggerRef}
          locked={editorLocked}
          onToggleOutline={onToggleOutline}
        />
      )}
      {contextMenu.menu}
      {backlinksOpen && !note.deletedAt && onNavigateToNote && (
        <BacklinksDialog
          key={note.id}
          onClose={() => setBacklinksOpen(false)}
          noteId={note.id}
          returnFocus={backlinksReturnFocusRef.current}
          onNavigateToNote={onNavigateToNote}
          onBacklinkCountChange={(count, incomplete) => {
            setBacklinkCount(count);
            setBacklinkCountIncomplete(incomplete);
          }}
        />
      )}
      {isMobileViewport && !autoReadingMode && outlineOpen && (
        <MobileEditorOutline
          items={outlineItems}
          activeId={activeOutlineId ?? null}
          onNavigate={scrollToOutlineItem}
          onClose={onCloseOutline}
        />
      )}
      {!isMobileViewport &&
        !autoReadingMode &&
        (focusMode || ((onBackToCards || onBackToKanban) && outlineOpen)) && (
          <CardOutline
            key={note.id}
            outlineItems={outlineItems}
            activeOutlineId={activeOutlineId ?? null}
            onNavigate={scrollToOutlineItem}
            onClose={onCloseOutline}
          />
        )}
      {annotations.composer}
    </section>
  );
}
