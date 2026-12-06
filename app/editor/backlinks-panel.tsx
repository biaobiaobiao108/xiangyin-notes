import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { ArrowLeftRight, ExternalLink, Link2, Loader2, Sparkles, X } from "lucide-react";
import { ApiError, api } from "../api";
import { FloatingScrollbar } from "../floating-scrollbar";
import type { NoteBacklinksResponse } from "../../shared/types";
import {
  decodeWikiLinkComponent,
  WIKI_LINK_PATTERN,
  wikiLinkDisplayText,
} from "../../shared/wiki-links";
import { relativeDate } from "../format";

export function cleanDisplayTitle(title: string | null | undefined): string {
  return title?.trim() || "未命名笔记";
}

export function cleanSnippetForDisplay(
  snippet: string,
  targetId?: string,
  targetTitle?: string,
): string {
  return snippet
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(WIKI_LINK_PATTERN, (_match, id: string, label?: string, alias?: string) =>
      wikiLinkDisplayText(
        id === targetId ? targetTitle : label && decodeWikiLinkComponent(label),
        alias && decodeWikiLinkComponent(alias),
      ),
    )
    .replace(/^#{1,6}\s+/, "");
}

export type SnippetHighlightPart = { text: string; highlighted: boolean };

export function highlightSnippetParts(
  snippet: string,
  highlight: string,
  targetId?: string,
): SnippetHighlightPart[] {
  const cleanHighlight = highlight.trim();
  const candidates = new Set<string>([cleanHighlight]);

  if (targetId) {
    for (const match of snippet.matchAll(WIKI_LINK_PATTERN)) {
      if (match[1] === targetId && match[3]) candidates.add(decodeWikiLinkComponent(match[3]));
    }
  }

  const cleaned = cleanSnippetForDisplay(snippet, targetId, cleanHighlight);
  const sortedCandidates = Array.from(candidates)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  if (!sortedCandidates.length) return [{ text: cleaned, highlighted: false }];

  const pattern = sortedCandidates.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const regex = new RegExp(`(${pattern})`, "i");
  const parts = cleaned.split(regex);
  return parts.map((text, index) => ({ text, highlighted: index % 2 === 1 }));
}

function HighlightSnippet({
  snippet,
  highlight,
  targetId,
}: {
  snippet: string;
  highlight: string;
  targetId?: string;
}) {
  const parts = highlightSnippetParts(snippet, highlight, targetId);
  return (
    <span className="backlink-snippet-text">
      {parts.map((part, index) =>
        part.highlighted ? (
          <mark key={index} className="backlink-snippet-mark">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </span>
  );
}

export type BacklinkUnifiedItem =
  | {
      kind: "linked";
      id: string;
      sourceNoteId: string;
      sourceNoteTitle: string;
      sourceNotebookName: string;
      updatedAt: number;
      snippet: string;
    }
  | {
      kind: "unlinked";
      id: string;
      sourceNoteId: string;
      sourceNoteTitle: string;
      sourceNotebookName: string;
      updatedAt: number;
      snippet: string;
      matchIndex: number;
      matchText: string;
      sourceVersion: number;
    };

export interface BacklinksDialogProps {
  open: boolean;
  onClose: () => void;
  noteId: string;
  noteTitle: string;
  onNavigateToNote: (id: string) => void;
  onBacklinkCountChange?: (count: number, incomplete: boolean) => void;
}

export function BacklinksDialog({
  open,
  onClose,
  noteId,
  noteTitle,
  onNavigateToNote,
  onBacklinkCountChange,
}: BacklinksDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const restoreListFocusRef = useRef(false);
  const [data, setData] = useState<{ noteId: string; response: NoteBacklinksResponse } | null>(
    null,
  );
  const dataRef = useRef(data);
  dataRef.current = data;
  const [loadingNoteId, setLoadingNoteId] = useState<string | null>(null);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [error, setError] = useState<{ noteId: string; message: string } | null>(null);
  const noteIdRef = useRef(noteId);
  const openRef = useRef(open);
  const contextGenerationRef = useRef(0);
  const requestIdRef = useRef(0);
  const requestControllerRef = useRef<AbortController | null>(null);
  noteIdRef.current = noteId;
  openRef.current = open;

  const fetchBacklinks = async (
    requestedNoteId = noteId,
    contextGeneration = contextGenerationRef.current,
    cursor?: string,
  ) => {
    if (
      contextGenerationRef.current !== contextGeneration ||
      !openRef.current ||
      noteIdRef.current !== requestedNoteId
    )
      return;
    const requestId = ++requestIdRef.current;
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setLoadingNoteId(requestedNoteId);
    try {
      setError(null);
      const res = await api.getBacklinks(requestedNoteId, { signal: controller.signal }, cursor);
      if (
        controller.signal.aborted ||
        requestId !== requestIdRef.current ||
        contextGenerationRef.current !== contextGeneration ||
        !openRef.current ||
        noteIdRef.current !== requestedNoteId
      )
        return;
      const previous =
        cursor && dataRef.current?.noteId === requestedNoteId ? dataRef.current.response : null;
      const counts = previous
        ? {
            ...res.counts,
            unlinkedMentions: previous.counts.unlinkedMentions + res.counts.unlinkedMentions,
          }
        : res.counts;
      const merged = previous
        ? {
            ...res,
            counts,
            linkedReferences: [...previous.linkedReferences, ...res.linkedReferences],
            unlinkedMentions: [...previous.unlinkedMentions, ...res.unlinkedMentions],
          }
        : res;
      const nextData = { noteId: requestedNoteId, response: merged };
      dataRef.current = nextData;
      setData(nextData);
      onBacklinkCountChange?.(
        counts.linkedReferences + counts.unlinkedMentions,
        !counts.unlinkedMentionsComplete,
      );
    } catch {
      if (
        controller.signal.aborted ||
        requestId !== requestIdRef.current ||
        contextGenerationRef.current !== contextGeneration ||
        !openRef.current ||
        noteIdRef.current !== requestedNoteId
      )
        return;
      setError({ noteId: requestedNoteId, message: "反向链接加载失败，请稍后重试" });
    } finally {
      if (
        requestId === requestIdRef.current &&
        contextGenerationRef.current === contextGeneration &&
        openRef.current &&
        noteIdRef.current === requestedNoteId
      ) {
        requestControllerRef.current = null;
        setLoadingNoteId(null);
      }
    }
  };
  const fetchBacklinksFromEffect = useEffectEvent(fetchBacklinks);
  const closeFromEffect = useEffectEvent(onClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      const contextGeneration = ++contextGenerationRef.current;
      setLinkingKey(null);
      const returnFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const handleNativeClose = () => closeFromEffect();
      // 不使用 closedby="any"：早期 Safari 稳定版不支持，遮罩关闭统一走 handleBackdropClick。
      dialog.addEventListener("close", handleNativeClose);
      if (!dialog.open) {
        dialog.showModal();
      }
      void fetchBacklinksFromEffect(noteId, contextGeneration);
      return () => {
        contextGenerationRef.current += 1;
        requestIdRef.current += 1;
        requestControllerRef.current?.abort();
        requestControllerRef.current = null;
        setLoadingNoteId(null);
        setLinkingKey(null);
        dialog.removeEventListener("close", handleNativeClose);
        if (dialog.open) dialog.close();
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      };
    } else {
      contextGenerationRef.current += 1;
      if (dialog.open) dialog.close();
    }
  }, [open, noteId]);

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!inside) onClose();
  };

  const handleNavigate = (sourceNoteId: string) => {
    onNavigateToNote(sourceNoteId);
    onClose();
  };

  const handleLinkMention = async (
    sourceNoteId: string,
    sourceVersion: number,
    matchStart: number,
    matchText: string,
    key: string,
  ) => {
    const contextGeneration = contextGenerationRef.current;
    const isCurrent = () =>
      contextGenerationRef.current === contextGeneration &&
      openRef.current &&
      noteIdRef.current === noteId;
    if (!isCurrent()) return;
    try {
      setLinkingKey(key);
      setError(null);
      await api.linkMention(noteId, {
        sourceNoteId,
        sourceVersion,
        matchStart,
        matchEnd: matchStart + matchText.length,
        matchText,
      });
      if (isCurrent()) await fetchBacklinks(noteId, contextGeneration);
    } catch (reason) {
      if (!isCurrent()) return;
      const message =
        reason instanceof ApiError &&
        (reason.code === "MENTION_STALE" || reason.code === "VERSION_CONFLICT")
          ? reason.message
          : "添加链接失败，请重试";
      await fetchBacklinks(noteId, contextGeneration);
      if (isCurrent()) setError({ noteId, message });
    } finally {
      if (isCurrent()) setLinkingKey(null);
    }
  };

  const currentData = data?.noteId === noteId ? data.response : null;
  useLayoutEffect(() => {
    if (!restoreListFocusRef.current || loadingNoteId === noteId) return;
    restoreListFocusRef.current = false;
    if (!currentData?.nextCursor) listRef.current?.focus({ preventScroll: true });
  }, [currentData, loadingNoteId, noteId]);
  const currentError = error?.noteId === noteId ? error.message : "";
  const unifiedItems: BacklinkUnifiedItem[] = useMemo(() => {
    if (!currentData) return [];
    const linked: BacklinkUnifiedItem[] = (currentData.linkedReferences || []).map((item) => ({
      kind: "linked",
      id: item.id,
      sourceNoteId: item.sourceNoteId,
      sourceNoteTitle: item.sourceNoteTitle,
      sourceNotebookName: item.sourceNotebookName,
      updatedAt: item.updatedAt,
      snippet: item.snippet,
    }));
    const unlinked: BacklinkUnifiedItem[] = (currentData.unlinkedMentions || []).map((item) => ({
      kind: "unlinked",
      id: `${item.sourceNoteId}-${item.matchIndex}`,
      sourceNoteId: item.sourceNoteId,
      sourceNoteTitle: item.sourceNoteTitle,
      sourceNotebookName: item.sourceNotebookName,
      updatedAt: item.updatedAt,
      snippet: item.snippet,
      matchIndex: item.matchIndex,
      matchText: item.matchText,
      sourceVersion: item.sourceVersion,
    }));
    return [...linked, ...unlinked].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [currentData]);

  if (!open) return null;

  const totalCount = currentData
    ? currentData.counts.linkedReferences + currentData.counts.unlinkedMentions
    : unifiedItems.length;
  const totalCountLabel = `${totalCount}${
    currentData && !currentData.counts.unlinkedMentionsComplete ? "+" : ""
  }`;

  return (
    <dialog
      ref={dialogRef}
      className="backlinks-dialog"
      aria-labelledby="backlinks-dialog-title"
      onClick={handleBackdropClick}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            event.preventDefault();
            return;
          }
          onClose();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="backlinks-dialog-header">
        <div className="backlinks-dialog-header-start">
          <span className="backlinks-dialog-header-icon" aria-hidden="true">
            <ArrowLeftRight size={17} strokeWidth={2} />
          </span>
          <h2 id="backlinks-dialog-title" className="backlinks-dialog-title">
            反向链接
          </h2>
          {totalCount > 0 && <span className="backlinks-count-pill">{totalCountLabel}</span>}
        </div>

        <button
          className="icon-button backlinks-dialog-close"
          type="button"
          aria-label="关闭反向链接窗口"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>

      <div className="backlinks-dialog-body-shell">
        <div
          id="backlinks-dialog-scroll-region"
          ref={bodyRef}
          className="backlinks-dialog-body floating-scrollbar-target"
        >
          {currentError && (
            <p className="backlinks-error" role="alert">
              {currentError}
            </p>
          )}
          {loadingNoteId === noteId && !currentData ? (
            <div className="backlinks-loading-state">
              <Loader2 size={18} className="spin-icon" />
              <span>正在加载反向链接…</span>
            </div>
          ) : totalCount === 0 ? (
            <div className="backlinks-empty-state">
              <p>暂无其他笔记引用当前文档</p>
              <small>
                在其他笔记中输入 <code>[[</code>，再选择这篇笔记
              </small>
            </div>
          ) : (
            <ul ref={listRef} className="backlinks-list" role="list" tabIndex={-1}>
              {unifiedItems.map((item) => {
                const isUnlinked = item.kind === "unlinked";
                const isLinking = isUnlinked && linkingKey === item.id;
                const displayTitle = cleanDisplayTitle(item.sourceNoteTitle);
                return (
                  <li key={item.id} className="backlink-card">
                    <div className="backlink-card-header">
                      <button
                        type="button"
                        className="backlink-card-title-button"
                        onClick={() => handleNavigate(item.sourceNoteId)}
                      >
                        <span className="backlink-card-title">{displayTitle}</span>
                        <span className="backlink-card-meta">
                          {item.sourceNotebookName && (
                            <span className="backlink-card-notebook">
                              {item.sourceNotebookName}
                            </span>
                          )}
                          <span
                            className={`backlink-kind-badge ${
                              isUnlinked ? "is-unlinked" : "is-linked"
                            }`}
                            {...(isUnlinked ? {} : { role: "img", "aria-label": "已链接" })}
                          >
                            {isUnlinked ? (
                              <>
                                <Sparkles size={11} aria-hidden="true" />
                                <span>提及</span>
                              </>
                            ) : (
                              <Link2 size={13} aria-hidden="true" />
                            )}
                          </span>
                          <time className="backlink-card-time">{relativeDate(item.updatedAt)}</time>
                        </span>
                      </button>

                      {isUnlinked ? (
                        <button
                          type="button"
                          className="backlink-link-button"
                          disabled={isLinking}
                          onClick={() =>
                            handleLinkMention(
                              item.sourceNoteId,
                              item.sourceVersion,
                              item.matchIndex,
                              item.matchText,
                              item.id,
                            )
                          }
                        >
                          {isLinking ? (
                            <Loader2 size={12} className="spin-icon" />
                          ) : (
                            <Link2 size={12} />
                          )}
                          <span>添加链接</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="backlink-card-open-btn"
                          onClick={() => handleNavigate(item.sourceNoteId)}
                          aria-label={`打开笔记「${displayTitle}」`}
                        >
                          <ExternalLink size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    {item.snippet && (
                      <div className="backlink-card-snippet">
                        <HighlightSnippet
                          snippet={item.snippet}
                          targetId={isUnlinked ? undefined : noteId}
                          highlight={isUnlinked ? item.matchText : cleanDisplayTitle(noteTitle)}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {currentData?.nextCursor && (
            <div className="backlinks-load-more">
              <button
                ref={loadMoreRef}
                type="button"
                className="secondary-button note-list-load-more-button"
                aria-disabled={loadingNoteId === noteId}
                aria-busy={loadingNoteId === noteId}
                onClick={() => {
                  if (loadingNoteId === noteId) return;
                  restoreListFocusRef.current = document.activeElement === loadMoreRef.current;
                  void fetchBacklinks(
                    noteId,
                    contextGenerationRef.current,
                    currentData.nextCursor!,
                  );
                }}
              >
                {loadingNoteId === noteId ? "加载中…" : "加载更多"}
              </button>
            </div>
          )}
        </div>
        <FloatingScrollbar
          scrollTargetRef={bodyRef}
          controlsId="backlinks-dialog-scroll-region"
          ariaLabel="反向链接窗口滚动条"
          placement="right"
        />
      </div>
    </dialog>
  );
}
