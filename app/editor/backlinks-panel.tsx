import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Network,
  List,
  Maximize,
  Minimize,
  ExternalLink,
  Link2,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { ApiError, api } from "../api";
import { FloatingScrollbar } from "../floating-scrollbar";
import type { NoteBacklinksResponse } from "../../shared/types";
import { relativeDate } from "../format";
import { cleanDisplayTitle, highlightSnippetParts } from "./backlink-display";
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
  onClose: () => void;
  noteId: string;
  noteTitle: string;
  onNavigateToNote: (id: string) => void;
  onBacklinkCountChange?: (count: number, incomplete: boolean) => void;
}

export function BacklinksDialog({
  onClose,
  noteId,
  noteTitle,
  onNavigateToNote,
  onBacklinkCountChange,
}: BacklinksDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState(false);
  const [full, setFull] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  const [revision, setRevision] = useState(0);
  const [NoteGraph, setGraph] = useState<typeof import("./note-graph").default | null>(null);
  const [loadError, setLoadError] = useState(false);
  function loadGraph() {
    setLoadError(false);
    void import("./note-graph").then(
      (module) => setGraph(() => module.default),
      () => setLoadError(true),
    );
  }
  useEffect(loadGraph, []);
  function escape() {
    if (selected) {
      setSelected(null);
      dialogRef.current?.querySelector("canvas")?.focus();
    } else if (full) setFull(false);
    else onClose();
  }
  const bodyRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const restoreListFocusRef = useRef(false);

  const [currentData, setData] = useState<NoteBacklinksResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [currentError, setError] = useState("");
  const requestControllerRef = useRef<AbortController | null>(null);

  async function fetchBacklinks(cursor?: string) {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setLoading(true);
    try {
      setError("");
      const res = await api.getBacklinks(noteId, { signal: controller.signal }, cursor);
      if (controller.signal.aborted) return;
      const previous = cursor ? currentData : null;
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
      setData(merged);
      onBacklinkCountChange?.(
        counts.linkedReferences + counts.unlinkedMentions,
        !counts.unlinkedMentionsComplete,
      );
    } catch {
      if (!controller.signal.aborted) setError("反向链接加载失败，请稍后重试");
    } finally {
      if (!controller.signal.aborted) {
        requestControllerRef.current = null;
        setLoading(false);
      }
    }
  }
  const closeFromEffect = useEffectEvent(onClose);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const handleNativeClose = () => closeFromEffect();
    // 不使用 closedby="any"：早期 Safari 稳定版不支持，遮罩关闭统一走 handleBackdropClick。
    dialog.addEventListener("close", handleNativeClose);
    if (!dialog.open) {
      dialog.showModal();
    }
    return () => {
      requestControllerRef.current?.abort();
      dialog.removeEventListener("close", handleNativeClose);
      if (dialog.open) dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, []);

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
    const isCurrent = () => dialogRef.current?.open;
    try {
      setLinkingKey(key);
      setError("");
      await api.linkMention(noteId, {
        sourceNoteId,
        sourceVersion,
        matchStart,
        matchEnd: matchStart + matchText.length,
        matchText,
      });
      if (isCurrent()) {
        setRevision((v) => v + 1);
        setCount(0);
        setSelected(null);
        await fetchBacklinks();
      }
    } catch (reason) {
      if (!isCurrent()) return;
      const message =
        reason instanceof ApiError &&
        (reason.code === "MENTION_STALE" || reason.code === "VERSION_CONFLICT")
          ? reason.message
          : "添加链接失败，请重试";
      await fetchBacklinks();
      if (isCurrent()) setError(message);
    } finally {
      if (isCurrent()) setLinkingKey(null);
    }
  };

  useLayoutEffect(() => {
    if (!restoreListFocusRef.current || loading) return;
    restoreListFocusRef.current = false;
    if (!currentData?.nextCursor) listRef.current?.focus({ preventScroll: true });
  }, [currentData, loading]);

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

  const totalCount = currentData
    ? currentData.counts.linkedReferences + currentData.counts.unlinkedMentions
    : unifiedItems.length;
  const totalCountLabel = `${totalCount}${
    currentData && !currentData.counts.unlinkedMentionsComplete ? "+" : ""
  }`;

  return (
    <dialog
      ref={dialogRef}
      className={`backlinks-dialog${full ? " graph-full" : ""}`}
      aria-labelledby="backlinks-dialog-title"
      onClick={handleBackdropClick}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          escape();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        escape();
      }}
    >
      <header className="backlinks-dialog-header">
        <div className="backlinks-dialog-header-start">
          <span className="backlinks-dialog-header-icon" aria-hidden="true">
            {list ? <List size={17} /> : <Network size={17} />}
          </span>
          <h2 id="backlinks-dialog-title" className="backlinks-dialog-title">
            {list ? "反向链接" : "关系图谱"}
          </h2>
          {list
            ? totalCount > 0 && <span className="backlinks-count-pill">{totalCountLabel}</span>
            : count > 0 && <span className="graph-count">{count} 篇</span>}
        </div>

        <div className="graph-switch">
          <button
            aria-label="图谱"
            aria-pressed={!list}
            onClick={() => {
              setList(false);
            }}
          >
            <Network size={15} />
            <span>图谱</span>
          </button>
          <button
            aria-label="列表"
            aria-pressed={list}
            onClick={() => {
              setList(true);
              setSelected(null);
              if (!currentData && !loading) void fetchBacklinks();
            }}
          >
            <List size={15} />
            <span>列表</span>
          </button>
        </div>
        <button
          className="icon-button graph-full-toggle"
          aria-label={full ? "退出全屏" : "全屏"}
          onClick={() => setFull((v) => !v)}
        >
          {full ? <Minimize size={17} /> : <Maximize size={17} />}
        </button>
        <button
          className="icon-button backlinks-dialog-close"
          type="button"
          aria-label="关闭反向链接窗口"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>

      {(count > 0 || !list) && (
        <div className="graph-wrap" hidden={list}>
          {NoteGraph ? (
            <NoteGraph
              key={revision}
              noteId={noteId}
              selected={selected}
              onSelect={setSelected}
              onCount={setCount}
              onOpen={handleNavigate}
            />
          ) : (
            <div className="backlinks-loading-state">
              {loadError ? (
                <button className="secondary-button" onClick={loadGraph}>
                  图谱加载失败，重试
                </button>
              ) : (
                "正在加载图谱…"
              )}
            </div>
          )}
        </div>
      )}
      {list && (
        <div className="backlinks-dialog-body-shell">
          <div
            id="backlinks-dialog-scroll-region"
            ref={bodyRef}
            className="backlinks-dialog-body floating-scrollbar-target"
          >
            {currentError && (
              <p className="backlinks-error" role="alert">
                {currentError}
                <button onClick={() => void fetchBacklinks()}>重试</button>
              </p>
            )}
            {loading && !currentData ? (
              <div className="backlinks-loading-state">
                <Loader2 size={18} className="spin-icon" />
                <span>正在加载反向链接…</span>
              </div>
            ) : totalCount === 0 && !currentData?.nextCursor ? (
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
                            <time className="backlink-card-time">
                              {relativeDate(item.updatedAt)}
                            </time>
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
                  aria-disabled={loading}
                  aria-busy={loading}
                  onClick={() => {
                    if (loading) return;
                    restoreListFocusRef.current = document.activeElement === loadMoreRef.current;
                    void fetchBacklinks(currentData.nextCursor!);
                  }}
                >
                  {loading ? "加载中…" : "加载更多"}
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
      )}
    </dialog>
  );
}
