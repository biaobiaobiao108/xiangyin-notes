import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type { Note } from "../../shared/types";
import { api } from "../api";
import { playEntranceAnimation } from "../animation";
import { countEditorText, type EditorStats, type OutlineItem } from "../editor-metrics";
import { computeElementScrollTop } from "./document-navigation";
import { replaceEditorMarkdown } from "./document-content";
import { prepareMarkdownForEditor } from "./prepare-markdown";
import { findTaskPosition, taskNavigationPluginKey } from "./task-navigation";

function resizeTitleField(field: HTMLTextAreaElement | null) {
  if (!field) return;
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

type UseEditorNoteLifecycleOptions = {
  editor: Editor | null;
  note: Note;
  contentMarkdown: string;
  reloadToken: number;
  isLoading: boolean;
  bodyEditable: boolean;
  editorLocked: boolean;
  focusRequested: boolean;
  isMobileViewport: boolean;
  deferredImages?: readonly JSONContent[];
  taskNavigation: { noteId: string; ordinal: number; text: string; token: number } | null;
  onFocusHandled?: () => void;
  onTaskNavigationMissing?: () => void;
  onCloseOutline: () => void;
  onOutlineItemsChange: (items: OutlineItem[]) => void;
  onOutlineActiveChange: (id: string | null) => void;
  onOutlineNavigationReady: (navigate: ((id: string) => void) | null) => void;
  onMarkdownReaderChange?: (reader: ((noteId: string) => string | null) | null) => void;
  onMarkdownDirtyChangeRef: MutableRefObject<
    ((noteId: string, isDirty: boolean) => void) | undefined
  >;
  insertDeferredImages: (noteId: string, insert: (images: JSONContent[]) => boolean) => void;
  readDirtyMarkdown: (instance: Editor) => string | null;
  flushMarkdownChange: (instance?: Editor, ownerNoteId?: string) => void;
  clearMarkdownSyncTimer: () => void;
  resetMarkdownDirtyState: () => void;
  scheduleEditorSurfaceSync: (
    instance: Editor,
    outlineMayHaveChanged?: boolean,
    transaction?: Transaction,
  ) => void;
  syncSearchNavigation: (instance: Editor) => void;
  syncActiveOutlineFromSelection: (instance: Editor) => boolean;
  cancelOutlineSmoothScroll: () => void;
  setEditorStats: Dispatch<SetStateAction<EditorStats>>;
  editorInstanceRef: MutableRefObject<Editor | null>;
  editorScrollRef: RefObject<HTMLDivElement | null>;
  documentRef: RefObject<HTMLDivElement | null>;
  titleInputRef: RefObject<HTMLTextAreaElement | null>;
  initialContentRef: MutableRefObject<string | null>;
  activeEditorNoteIdRef: MutableRefObject<string>;
  syncFrameRef: MutableRefObject<number | null>;
  syncStartedAtRef: MutableRefObject<number | null>;
  syncOutlineDirtyRef: MutableRefObject<boolean>;
  imeCleanupTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  leakedCandidateRef: MutableRefObject<{
    key: string;
    blockStartPos: number;
    emptyAtStart: boolean;
  } | null>;
  composingRef: MutableRefObject<boolean>;
  outlineHeadingElementsRef: MutableRefObject<Map<string, HTMLElement>>;
  outlineSelectionSynchronizedRef: MutableRefObject<boolean>;
  outlineFallbackSyncRef: MutableRefObject<(() => void) | null>;
  typewriterModeRef: MutableRefObject<boolean>;
  alignTypewriterRef: MutableRefObject<(instance: Editor) => void>;
  markdownOwnerRef: MutableRefObject<{ noteId: string; reloadToken: number }>;
};

/**
 * 管理笔记编辑器与当前笔记之间的生命周期同步：切篇重载、标题自适应、
 * 反向链接计数、任务定位高亮、延迟图片补插以及选区/事务监听。
 */
export function useEditorNoteLifecycle({
  editor,
  note,
  contentMarkdown,
  reloadToken,
  isLoading,
  bodyEditable,
  editorLocked,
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
}: UseEditorNoteLifecycleOptions) {
  const [backlinkCount, setBacklinkCount] = useState(0);
  const [deferredLoading, setDeferredLoading] = useState(false);
  const scheduleEditorSurfaceSyncRef = useRef(scheduleEditorSurfaceSync);
  scheduleEditorSurfaceSyncRef.current = scheduleEditorSurfaceSync;

  useLayoutEffect(() => {
    resizeTitleField(titleInputRef.current);
  }, [note.id, note.title, titleInputRef]);

  useEffect(() => {
    const field = titleInputRef.current;
    if (!field) return;
    let width: number | undefined;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width;
      if (nextWidth === undefined || nextWidth === width) return;
      width = nextWidth;
      resizeTitleField(field);
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [note.id, titleInputRef]);

  useEffect(() => {
    if (note.deletedAt || !note.id) {
      setBacklinkCount(0);
      return;
    }
    let active = true;
    const controller = new AbortController();
    setBacklinkCount(0);
    void api
      .getBacklinks(note.id, { signal: controller.signal })
      .then((response) => {
        if (active)
          setBacklinkCount(response.linkedReferences.length + response.unlinkedMentions.length);
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name === "AbortError") return;
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [note.id, note.deletedAt]);

  useEffect(() => {
    editorInstanceRef.current = editor;
    return () => {
      if (editorInstanceRef.current === editor) editorInstanceRef.current = null;
    };
  }, [editor, editorInstanceRef]);

  useEffect(() => {
    if (!editor) return;
    onMarkdownReaderChange?.((noteId) =>
      noteId === markdownOwnerRef.current.noteId ? readDirtyMarkdown(editor) : null,
    );
    return () => onMarkdownReaderChange?.(null);
  }, [editor, markdownOwnerRef, onMarkdownReaderChange, readDirtyMarkdown]);

  useEffect(() => {
    if (!editor) return;
    const handleTransaction = ({ editor: instance }: { editor: Editor }) => {
      syncSearchNavigation(instance);
    };
    const handleSelection = ({ editor: instance }: { editor: Editor }) => {
      const selectionSynchronized = syncActiveOutlineFromSelection(instance);
      outlineSelectionSynchronizedRef.current = selectionSynchronized;
      if (!selectionSynchronized) {
        outlineFallbackSyncRef.current?.();
      }
      if (typewriterModeRef.current) {
        alignTypewriterRef.current(instance);
      }
    };
    editor.on("transaction", handleTransaction);
    editor.on("selectionUpdate", handleSelection);
    syncSearchNavigation(editor);
    return () => {
      editor.off("transaction", handleTransaction);
      editor.off("selectionUpdate", handleSelection);
    };
  }, [
    alignTypewriterRef,
    editor,
    outlineFallbackSyncRef,
    outlineSelectionSynchronizedRef,
    syncActiveOutlineFromSelection,
    syncSearchNavigation,
    typewriterModeRef,
  ]);

  useEffect(() => {
    if (!editor) return;
    const outlineHeadingElements = outlineHeadingElementsRef.current;
    scheduleEditorSurfaceSyncRef.current(editor);
    return () => {
      if (syncFrameRef.current !== null) {
        window.clearTimeout(syncFrameRef.current);
      }
      syncFrameRef.current = null;
      syncStartedAtRef.current = null;
      syncOutlineDirtyRef.current = false;
      clearMarkdownSyncTimer();
      if (imeCleanupTimerRef.current !== null) clearTimeout(imeCleanupTimerRef.current);
      imeCleanupTimerRef.current = null;
      leakedCandidateRef.current = null;
      composingRef.current = false;
      outlineHeadingElements.clear();
    };
  }, [
    clearMarkdownSyncTimer,
    composingRef,
    editor,
    imeCleanupTimerRef,
    leakedCandidateRef,
    outlineHeadingElementsRef,
    syncFrameRef,
    syncOutlineDirtyRef,
    syncStartedAtRef,
  ]);

  useEffect(() => {
    if (!isLoading) {
      setDeferredLoading(false);
      return;
    }
    const timer = setTimeout(() => {
      setDeferredLoading(true);
    }, 150);
    return () => clearTimeout(timer);
  }, [isLoading]);

  useEffect(() => {
    if (editor && editor.isEditable !== bodyEditable) editor.setEditable(bodyEditable, false);
  }, [editor, bodyEditable]);

  const appliedReloadTokenRef = useRef(reloadToken);
  const taskNavigationRef = useRef(taskNavigation);
  taskNavigationRef.current = taskNavigation;
  const completedTaskNavigationTokenRef = useRef<number | null>(null);
  useEffect(() => {
    if (!editor) return;
    const onMarkdownDirtyChange = onMarkdownDirtyChangeRef.current;
    const previousNoteId = activeEditorNoteIdRef.current;
    const switchedNote = previousNoteId !== note.id;
    if (!switchedNote && appliedReloadTokenRef.current === reloadToken) return;
    let enteringAnimation: Animation | null = null;
    if (switchedNote) flushMarkdownChange(editor, previousNoteId);
    onMarkdownDirtyChange?.(previousNoteId, false);
    appliedReloadTokenRef.current = reloadToken;
    activeEditorNoteIdRef.current = note.id;
    onMarkdownDirtyChange?.(note.id, false);
    if (imeCleanupTimerRef.current !== null) clearTimeout(imeCleanupTimerRef.current);
    imeCleanupTimerRef.current = null;
    leakedCandidateRef.current = null;
    composingRef.current = false;
    cancelOutlineSmoothScroll();
    onCloseOutline();
    onOutlineItemsChange([]);
    onOutlineActiveChange(null);
    onOutlineNavigationReady(null);
    outlineHeadingElementsRef.current.clear();
    outlineSelectionSynchronizedRef.current = false;
    setEditorStats(countEditorText(""));
    resetMarkdownDirtyState();
    initialContentRef.current = prepareMarkdownForEditor(contentMarkdown);
    replaceEditorMarkdown(editor, initialContentRef.current);
    const pendingTaskNavigation = taskNavigationRef.current;
    const hasPendingTaskNavigation =
      pendingTaskNavigation?.noteId === note.id &&
      pendingTaskNavigation.token !== completedTaskNavigationTokenRef.current;
    if (!hasPendingTaskNavigation) {
      editorScrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
    }
    if (switchedNote) {
      const doc = documentRef.current;
      if (doc && !doc.closest(".app-shell.layout-cards"))
        enteringAnimation = playEntranceAnimation(doc, "note-fade-in");
    }
    scheduleEditorSurfaceSyncRef.current(editor);
    return () => {
      onMarkdownDirtyChange?.(note.id, false);
      enteringAnimation?.cancel();
    };
  }, [
    cancelOutlineSmoothScroll,
    contentMarkdown,
    composingRef,
    activeEditorNoteIdRef,
    documentRef,
    editor,
    editorScrollRef,
    flushMarkdownChange,
    imeCleanupTimerRef,
    initialContentRef,
    leakedCandidateRef,
    note.id,
    onMarkdownDirtyChangeRef,
    onCloseOutline,
    onOutlineActiveChange,
    onOutlineItemsChange,
    onOutlineNavigationReady,
    outlineHeadingElementsRef,
    outlineSelectionSynchronizedRef,
    reloadToken,
    resetMarkdownDirtyState,
    setEditorStats,
  ]);

  useEffect(() => {
    if (!editor || editorLocked || note.deletedAt || !deferredImages?.length) return;
    // Tiptap mounts React node views synchronously when inserting images.
    const timer = setTimeout(() => {
      if (editor.isDestroyed) return;
      insertDeferredImages(note.id, (images) => {
        if (
          !editor.commands.insertContentAt(editor.state.doc.content.size, images, {
            updateSelection: false,
          })
        ) {
          return false;
        }
        flushMarkdownChange(editor);
        return true;
      });
    });
    return () => clearTimeout(timer);
  }, [
    deferredImages,
    editor,
    editorLocked,
    flushMarkdownChange,
    insertDeferredImages,
    note.deletedAt,
    note.id,
  ]);

  useEffect(() => {
    if (!editor || !focusRequested || isLoading || note.deletedAt) return;
    if (isMobileViewport) {
      onFocusHandled?.();
      return;
    }
    // Apply focus after the new note's content and editable state are ready.
    if (editor.commands.focus("start")) onFocusHandled?.();
  }, [
    editor,
    focusRequested,
    isLoading,
    isMobileViewport,
    note.id,
    note.deletedAt,
    onFocusHandled,
  ]);

  useEffect(() => {
    if (
      !editor ||
      isLoading ||
      !taskNavigation ||
      taskNavigation.noteId !== note.id ||
      taskNavigation.token === completedTaskNavigationTokenRef.current
    )
      return;
    const position = findTaskPosition(
      editor.state.doc,
      taskNavigation.ordinal,
      taskNavigation.text,
    );
    if (position === null) {
      onTaskNavigationMissing?.();
      return;
    }
    editor.view.dispatch(editor.state.tr.setMeta(taskNavigationPluginKey, position));
    const scrollContainer = editorScrollRef.current;
    const editorDom = editor.view.dom;
    let initialScrollDone = false;
    let trackingLayoutShift = true;
    let lastDocHeight = editorDom.getBoundingClientRect().height;
    let scrollAnimFrame = 0;
    const cancelScrollAnim = () => {
      if (scrollAnimFrame) {
        cancelAnimationFrame(scrollAnimFrame);
        scrollAnimFrame = 0;
      }
    };
    const animateToTask = () => {
      if (editor.isDestroyed || !scrollContainer) return;
      const node = editor.view.nodeDOM(position);
      if (!(node instanceof HTMLElement) || !scrollContainer.contains(node)) return;
      const initialTarget = computeElementScrollTop(scrollContainer, node);
      const startTop = scrollContainer.scrollTop;
      const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (prefersReducedMotion || Math.abs(initialTarget - startTop) < 2) {
        cancelScrollAnim();
        scrollContainer.scrollTop = initialTarget;
        return;
      }
      if (scrollAnimFrame) return;
      const duration = Math.min(
        240,
        Math.max(160, Math.round(Math.abs(initialTarget - startTop) * 0.08 + 140)),
      );
      const startTime = performance.now();
      const easeOutQuart = (t: number) => 1 - Math.pow(1 - t, 4);
      const step = (now: number) => {
        if (editor.isDestroyed) {
          scrollAnimFrame = 0;
          return;
        }
        const currentNode = editor.view.nodeDOM(position);
        if (!(currentNode instanceof HTMLElement) || !scrollContainer.contains(currentNode)) {
          scrollAnimFrame = 0;
          return;
        }
        const targetTop = computeElementScrollTop(scrollContainer, currentNode);
        const progress = Math.min(1, (now - startTime) / duration);
        const eased = easeOutQuart(progress);
        scrollContainer.scrollTop = Math.round(startTop + (targetTop - startTop) * eased);
        if (progress < 1) {
          scrollAnimFrame = requestAnimationFrame(step);
        } else {
          scrollContainer.scrollTop = targetTop;
          scrollAnimFrame = 0;
        }
      };
      scrollAnimFrame = requestAnimationFrame(step);
    };
    let resizeObserver: ResizeObserver | null = null;
    const stopLayoutTracking = () => {
      if (!trackingLayoutShift) return;
      trackingLayoutShift = false;
      resizeObserver?.disconnect();
    };
    const handleUserScrollInput = () => {
      cancelScrollAnim();
      stopLayoutTracking();
    };
    if (scrollContainer && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        if (!trackingLayoutShift || !initialScrollDone || editor.isDestroyed) return;
        const nextHeight = editorDom.getBoundingClientRect().height;
        if (Math.abs(nextHeight - lastDocHeight) < 1) return;
        lastDocHeight = nextHeight;
        animateToTask();
      });
      resizeObserver.observe(editorDom);
      scrollContainer.addEventListener("wheel", handleUserScrollInput, { passive: true });
      scrollContainer.addEventListener("touchstart", handleUserScrollInput, { passive: true });
      scrollContainer.addEventListener("pointerdown", handleUserScrollInput, { passive: true });
    }
    const settleTimer = window.setTimeout(stopLayoutTracking, 2000);
    const frame = requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      lastDocHeight = editorDom.getBoundingClientRect().height;
      initialScrollDone = true;
      animateToTask();
    });
    const clearHighlight = () => {
      if (!editor.isDestroyed)
        editor.view.dispatch(editor.state.tr.setMeta(taskNavigationPluginKey, null));
    };
    const fadeTimer = window.setTimeout(() => {
      if (editor.isDestroyed) return;
      editor.view.dispatch(editor.state.tr.setMeta(taskNavigationPluginKey, { type: "fade" }));
    }, 3600);
    const clearTimer = window.setTimeout(() => {
      completedTaskNavigationTokenRef.current = taskNavigation.token;
      clearHighlight();
    }, 3900);
    return () => {
      cancelAnimationFrame(frame);
      cancelScrollAnim();
      stopLayoutTracking();
      scrollContainer?.removeEventListener("wheel", handleUserScrollInput);
      scrollContainer?.removeEventListener("touchstart", handleUserScrollInput);
      scrollContainer?.removeEventListener("pointerdown", handleUserScrollInput);
      window.clearTimeout(settleTimer);
      window.clearTimeout(fadeTimer);
      window.clearTimeout(clearTimer);
      clearHighlight();
    };
  }, [
    editor,
    editorScrollRef,
    isLoading,
    note.id,
    onTaskNavigationMissing,
    reloadToken,
    taskNavigation,
  ]);

  useEffect(() => {
    if (isLoading) onCloseOutline();
  }, [isLoading, onCloseOutline]);

  return { backlinkCount, setBacklinkCount, deferredLoading };
}
