import { useCallback, useEffect, useRef, useState } from "react";
import { applySavedTaskToggle } from "./editor/task-navigation";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { NoteSummary } from "../shared/types";
import { dispatchKeyboardContextMenu } from "./context-menu";
import { saveStateLabel } from "./services/note-save-model";
import { countEditorText, getOutlineStructureKey, type EditorStats } from "./editor-metrics";
import { type EditorTextBlockStatsCache, type EditorTextStatsSnapshot } from "./editor-text-stats";
import { EditorHeader } from "./editor/editor-header";
import type { NoteEditorProps } from "./editor/note-editor-props";
import { EditorSwitchOverlay, EditorUploadNotice } from "./editor/editor-overlays";
import { bottomScrollTop, resolveNoteNavigation } from "./editor/document-navigation";
import { FloatingScrollbar } from "./floating-scrollbar";
import { cancelScrollIntent, startScrollIntent } from "./ui/scroll-intent";
import { EditorFloatingTools } from "./editor/editor-panels";
import { BacklinksDialog } from "./editor/backlinks-panel";
import { CardOutline } from "./editor/card-outline";
import { MobileEditorFooter, MobileEditorOutline } from "./editor/mobile-editor-controls";
import { syncEditorActiveOutline, type OutlineScrollAnchor } from "./editor/outline-headings";
import { useEditorOutlineNavigation } from "./editor/use-editor-outline-navigation";
import {
  useEditorScrollCallbacks,
  useEditorScrollEffects,
} from "./editor/use-editor-scroll-effects";
import { prepareMarkdownForEditor } from "./editor/prepare-markdown";
import { EditorDocumentSurface } from "./editor/editor-document-surface";
import { noteContextActions, useEditorContextMenu } from "./editor/use-editor-context-menu";
import { useEditorAnnotations } from "./editor/annotation-overlay";
import { useScrollEdges } from "./ui/use-scroll-edges";
import { AutoReadingHUD } from "./editor/auto-reading-hud";
import { useEditorSearch } from "./editor/use-editor-search";
import { SemanticCitations, useSemanticNavigation } from "./editor/use-semantic-navigation";
import { useEditorImageUpload } from "./editor/use-editor-image-upload";
import { useEditorNoteLifecycle } from "./editor/use-editor-note-lifecycle";
import { useNoteEditorInstance } from "./editor/use-note-editor-instance";
import "./editor/mobile-editor.css";

const NO_AVAILABLE_NOTES: NoteSummary[] = [];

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
  onDismissOutline,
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
}: NoteEditorProps) {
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

  const { beginExternalScroll, scrollToEditorMatch, scrollToEditorTop } = useEditorScrollCallbacks({
    editor,
    editorScrollRef,
    documentRef,
    cancelOutlineSmoothScroll,
    typewriterAnimRef,
    cancelTypewriterAnimation,
  });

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

  useEditorScrollEffects({
    editor,
    editorScrollRef,
    documentRef,
    noteId: note.id,
    reloadToken,
    autoReadingMode,
    typewriterMode,
    beginExternalScroll,
    alignTypewriterRef,
  });

  const { citations, currentCitation, selectCitation } = useSemanticNavigation({
    editor,
    isLoading,
    noteId: note.id,
    noteVersion: note.version,
    reloadToken,
    semanticNavigation,
    wikiLinkTitles,
    editorScrollRef,
    documentRef,
    beginExternalScroll,
  });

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

  const saveLabel = saveStateLabel(saveState);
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
    noteActions: noteContextActions({
      deleted: Boolean(note.deletedAt),
      isFavorite: note.isFavorite,
      locked: editorLocked,
      onExportImage,
      onRestore,
      onToggleFavorite,
      onMoveToTrash,
    }),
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
        <SemanticCitations
          citations={citations}
          currentCitation={currentCitation}
          onSelect={selectCitation}
        />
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
          <EditorDocumentSurface
            note={note}
            editor={editor}
            documentRef={documentRef}
            titleInputRef={titleInputRef}
            editorScrollRef={editorScrollRef}
            editorLocked={editorLocked}
            loadingLocked={loadingLocked}
            trashBusy={trashBusy}
            isMobileViewport={isMobileViewport}
            wikiLinkTitles={wikiLinkTitles}
            annotationsOverlay={annotations.overlay}
            onChange={onChange}
            onRestore={onRestore}
          />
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
          onClose={onDismissOutline}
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
            onClose={onDismissOutline}
          />
        )}
      {annotations.composer}
    </section>
  );
}
