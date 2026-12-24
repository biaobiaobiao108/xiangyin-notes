import { SemanticNotePreview } from "./semantic-note-preview";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Archive, Menu, Search, Star } from "lucide-react";
import type { NoteSummary, NoteView, Notebook } from "../../shared/types";
import { playEntranceAnimation } from "../animation";
import { FloatingScrollbar } from "../floating-scrollbar";
import { resolveNoteClickAction, type NoteSelectionClick } from "./note-list-selection";
import { EmptyTrashButton, SemanticConfigEmpty } from "./panels/empty-state-buttons";
import { getNoteTags, relativeDate, type SemanticSearchNotice, sortNotes } from "./helpers";
import { NOTE_DRAG_MIME_TYPE, setNoteDragImage } from "../ui/note-drag-drop";
import { NoteTags } from "./note-tags";
import { useVirtualCardMasonry } from "./use-virtual-card-masonry";
import { useScrollEdges } from "../ui/use-scroll-edges";
import { canAutoLoadMore } from "./load-more";

export type NoteCardGridPanelProps = {
  notes: NoteSummary[];
  listStatus: "loading" | "error" | "ready";
  onRetryList: () => void;
  total: number;
  hasMore: boolean;
  isMobileViewport?: boolean;
  selectedIds: ReadonlySet<string>;
  onOpenNote: (id: string) => void;
  onToggleSelectNote: (
    id: string,
    modifiers: Pick<NoteSelectionClick, "metaKey" | "ctrlKey" | "shiftKey">,
  ) => void;
  onDeleteSelected: () => void;
  view: NoteView;
  query: string;
  semanticSearch?: boolean;
  semanticNotice?: SemanticSearchNotice | null;
  semanticConfigError?: boolean;
  onSwitchToKeywordSearch?: () => void;
  onClearQuery: () => void;
  notebooks: Notebook[];
  onToggleFavoriteNote: (note: NoteSummary) => void;
  onEmptyTrash?: () => void;
  trashBusy?: boolean;
  transitionToken?: number;
  onOpenSidebar?: () => void;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  loadMoreError?: string | null;
  scrollScope: string;
  initialScrollTop: number;
  onScrollPositionChange: (scope: string, scrollTop: number) => void;
  inert?: boolean;
};

export const NoteCardGridPanel = memo(function NoteCardGridPanel({
  notes,
  listStatus,
  onRetryList,
  total,
  hasMore,
  isMobileViewport = false,
  selectedIds,
  onOpenNote,
  onToggleSelectNote,
  onDeleteSelected,
  view,
  query,
  semanticSearch = false,
  semanticNotice = null,
  semanticConfigError = false,
  onSwitchToKeywordSearch,
  onClearQuery,
  notebooks,
  onToggleFavoriteNote,
  onEmptyTrash,
  trashBusy = false,
  transitionToken,
  onOpenSidebar,
  onLoadMore,
  isLoadingMore = false,
  loadMoreError = null,
  scrollScope,
  initialScrollTop,
  onScrollPositionChange,
  inert = false,
}: NoteCardGridPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const sortedNotes = useMemo(() => sortNotes(notes), [notes]);
  const notebooksById = useMemo(
    () => new Map(notebooks.map((notebook) => [notebook.id, notebook])),
    [notebooks],
  );
  const isTrashView = view === "trash";
  const showNotebook = true;
  const masonry = useVirtualCardMasonry(sortedNotes, gridScrollRef, isMobileViewport);
  const refreshMasonryViewport = masonry.refreshViewport;
  const cardGridScrollEdges = useScrollEdges(
    gridScrollRef,
    `${sortedNotes.length}\0${masonry.totalHeight}`,
  );

  const [draggingNoteIds, setDraggingNoteIds] = useState<ReadonlySet<string> | null>(null);
  const dragFrameRef = useRef<number | null>(null);

  const handleCardDragStart = useCallback(
    (note: NoteSummary, event: ReactDragEvent<HTMLElement>) => {
      if (isMobileViewport) return;
      const ids = selectedIds.has(note.id) ? Array.from(selectedIds) : [note.id];

      const serialized = JSON.stringify(ids);
      event.dataTransfer.setData(NOTE_DRAG_MIME_TYPE, serialized);
      event.dataTransfer.setData("text/plain", serialized);
      event.dataTransfer.effectAllowed = "move";
      setNoteDragImage(event.dataTransfer, event.currentTarget, ids.length);

      // 延迟到下一动画帧设置 is-dragging，避免在 dragstart 事件同微任务内重渲染 DOM 打断 Chromium 的拖拽初始化
      dragFrameRef.current = requestAnimationFrame(() => {
        dragFrameRef.current = null;
        setDraggingNoteIds(new Set(ids));
      });
    },
    [isMobileViewport, selectedIds],
  );

  const handleCardDragEnd = useCallback(() => {
    if (dragFrameRef.current !== null) cancelAnimationFrame(dragFrameRef.current);
    dragFrameRef.current = null;
    setDraggingNoteIds(null);
  }, []);

  const renderCard = useCallback(
    (note: NoteSummary, index: number) => (
      <NoteCardItem
        key={note.id}
        isMobileViewport={isMobileViewport}
        note={note}
        position={index + 1}
        setSize={Math.max(total, notes.length)}
        isSelected={selectedIds.has(note.id)}
        hasSelectionActive={selectedIds.size > 0}
        showNotebook={showNotebook}
        onOpen={onOpenNote}
        onToggleSelect={onToggleSelectNote}
        onToggleFavorite={onToggleFavoriteNote}
        notebook={notebooksById.get(note.notebookId)}
        isTrashView={isTrashView}
        isDragging={draggingNoteIds?.has(note.id) ?? false}
        onDragStart={handleCardDragStart}
        onDragEnd={handleCardDragEnd}
      />
    ),
    [
      draggingNoteIds,
      handleCardDragEnd,
      handleCardDragStart,
      isMobileViewport,
      isTrashView,
      notebooksById,
      notes.length,
      onOpenNote,
      onToggleFavoriteNote,
      onToggleSelectNote,
      selectedIds,
      showNotebook,
      total,
    ],
  );

  const mountedRef = useRef(false);

  useLayoutEffect(() => {
    // 首次渲染由页面入场动效负责，这里只处理面板保持挂载时的视图切换。
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;

    const targets = panel.querySelectorAll<HTMLElement>(".card-masonry, .card-grid-empty");
    const animations = [...targets]
      .map((target) => playEntranceAnimation(target, "page-content-in"))
      .filter((animation): animation is Animation => animation !== null);
    return () => animations.forEach((animation) => animation.cancel());
  }, [transitionToken]);

  useLayoutEffect(() => {
    if (gridScrollRef.current) gridScrollRef.current.scrollTop = initialScrollTop;
    refreshMasonryViewport();
  }, [initialScrollTop, refreshMasonryViewport, scrollScope]);

  const handleGridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"))
    )
      return;
    if ((event.key === "Delete" || event.key === "Backspace") && selectedIds.size > 0) {
      event.preventDefault();
      onDeleteSelected();
    }
  };

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const container = gridScrollRef.current;
    if (
      inert ||
      !sentinel ||
      !container ||
      !onLoadMore ||
      !canAutoLoadMore({ hasMore, isLoadingMore, loadMoreError })
    )
      return;
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting) {
          onLoadMore();
        }
      },
      {
        root: container,
        rootMargin: "280px",
      },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, inert, loadMoreError, onLoadMore, isLoadingMore]);

  return (
    <section
      ref={panelRef}
      className={`note-card-grid-panel${isMobileViewport ? " is-mobile-card-grid" : ""}`}
      aria-label="笔记卡片网格"
      aria-hidden={inert || undefined}
      inert={inert}
    >
      {listStatus === "ready" && semanticSearch && query && semanticNotice && (
        <header className="list-header">
          <p role={semanticNotice.failed ? "alert" : "status"}>{semanticNotice.text}</p>
          {semanticNotice.canRetry && (
            <div className="list-header-controls">
              <button className="secondary-button" type="button" onClick={onRetryList}>
                重试搜索
              </button>
            </div>
          )}
        </header>
      )}
      <div
        className={`card-grid-scroll-shell scroll-edge${cardGridScrollEdges.before ? " has-scroll-before" : ""}${cardGridScrollEdges.after ? " has-scroll-after" : ""}`}
      >
        {!isMobileViewport && onOpenSidebar && (
          <button
            className="icon-button card-grid-mobile-menu mobile-only"
            type="button"
            aria-label="打开导航"
            onClick={onOpenSidebar}
          >
            <Menu size={20} />
          </button>
        )}
        {!isMobileViewport && onEmptyTrash && (
          <EmptyTrashButton
            className="card-grid-empty-trash"
            onClick={onEmptyTrash}
            disabled={trashBusy || total === 0}
          />
        )}
        <div
          id="card-grid-scroll-region"
          ref={gridScrollRef}
          className={`card-grid-container floating-scrollbar-target ${onEmptyTrash ? "has-trash-action" : ""}`}
          tabIndex={0}
          onKeyDown={handleGridKeyDown}
          onKeyDownCapture={masonry.onKeyDownCapture}
          onFocusCapture={masonry.onFocusCapture}
          onBlurCapture={masonry.onBlurCapture}
          onScroll={(event) => onScrollPositionChange(scrollScope, event.currentTarget.scrollTop)}
        >
          {listStatus !== "ready" ? (
            <div className="card-grid-empty">
              {listStatus === "loading" ? (
                <span role="status">{query ? "正在搜索…" : "正在加载笔记…"}</span>
              ) : semanticSearch && semanticConfigError ? (
                <SemanticConfigEmpty onSwitchToKeywordSearch={onSwitchToKeywordSearch} />
              ) : (
                <>
                  <span role="alert">加载笔记失败</span>
                  <button className="secondary-button" type="button" onClick={onRetryList}>
                    重试
                  </button>
                </>
              )}
            </div>
          ) : sortedNotes.length > 0 ? (
            <div
              className="card-masonry"
              role="list"
              style={{ height: masonry.totalHeight, width: masonry.config.width }}
            >
              {masonry.visibleCards.map((placement) => (
                <div
                  key={placement.note.id}
                  ref={masonry.getCardRef(placement.note.id)}
                  className="card-masonry-slot"
                  data-card-masonry-note-id={placement.note.id}
                  role="presentation"
                  style={{
                    top: placement.top,
                    insetInlineStart:
                      placement.lane * (masonry.config.laneWidth + masonry.config.gap),
                    width: masonry.config.laneWidth,
                  }}
                >
                  {renderCard(placement.note, placement.index)}
                </div>
              ))}
            </div>
          ) : (
            <div className="card-grid-empty">
              <span className="empty-icon">
                {query ? <Search size={28} /> : <Archive size={28} />}
              </span>
              <strong>
                {query ? "没有找到匹配的笔记" : isTrashView ? "回收站是空的" : "这里还没有笔记"}
              </strong>
              <span>
                {query
                  ? "试试更短的关键词，或清空搜索查看全部内容。"
                  : isTrashView
                    ? "移入回收站的笔记会显示在这里。"
                    : isMobileViewport
                      ? "点击下方新建笔记，让一个想法有地方落脚。"
                      : "从侧栏新建笔记，让一个想法有地方落脚。"}
              </span>
              {query && (
                <button className="secondary-button" type="button" onClick={onClearQuery}>
                  清空搜索
                </button>
              )}
            </div>
          )}

          {hasMore && onLoadMore && (
            <div ref={loadMoreSentinelRef} className="card-grid-load-more">
              <button
                type="button"
                className="secondary-button"
                onClick={onLoadMore}
                disabled={isLoadingMore}
              >
                {isLoadingMore
                  ? "正在加载……"
                  : loadMoreError
                    ? "加载失败，点击重试"
                    : `加载更多（已显示 ${notes.length}${total > notes.length ? ` / ${total}` : ""}）`}
              </button>
            </div>
          )}
        </div>

        <FloatingScrollbar
          scrollTargetRef={gridScrollRef}
          controlsId="card-grid-scroll-region"
          ariaLabel="笔记卡片网格滚动条"
          placement="right"
        />
      </div>
    </section>
  );
});

type NoteCardItemProps = {
  isMobileViewport: boolean;
  note: NoteSummary;
  position: number;
  setSize: number;
  isSelected: boolean;
  hasSelectionActive: boolean;
  showNotebook: boolean;
  onOpen: (id: string) => void;
  onToggleSelect: (
    id: string,
    modifiers: Pick<NoteSelectionClick, "metaKey" | "ctrlKey" | "shiftKey">,
  ) => void;
  onToggleFavorite: (note: NoteSummary) => void;
  notebook?: Notebook;
  isTrashView: boolean;
  isDragging: boolean;
  onDragStart: (note: NoteSummary, event: ReactDragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
};

const NoteCardItem = memo(function NoteCardItem({
  isMobileViewport,
  note,
  position,
  setSize,
  isSelected,
  hasSelectionActive,
  showNotebook,
  onOpen,
  onToggleSelect,
  onToggleFavorite,
  notebook,
  isTrashView,
  isDragging,
  onDragStart,
  onDragEnd,
}: NoteCardItemProps) {
  const handleCardClick = (event: ReactMouseEvent) => {
    const intent = resolveNoteClickAction(event, { hasSelectionActive, isMobileViewport });
    if (intent.action === "toggle") {
      event.preventDefault();
      onToggleSelect(note.id, intent.modifiers);
      return;
    }
    onOpen(note.id);
  };

  const handleStarClick = (event: ReactMouseEvent) => {
    event.stopPropagation();
    onToggleFavorite(note);
  };

  const displayTitle = note.title.trim() || "未命名笔记";
  const hasThumbnail = Boolean(note.thumbnail?.id);
  const displayNotebook = notebook;
  const tags = getNoteTags(note);

  return (
    <article
      data-note-id={note.id}
      draggable={!isMobileViewport}
      onDragStart={(event) => onDragStart(note, event)}
      onDragEnd={onDragEnd}
      className={`note-card ${isSelected ? "is-selected" : ""} ${hasThumbnail ? "has-thumbnail" : ""} ${isDragging ? "is-dragging" : ""}`.trim()}
      onClick={handleCardClick}
      role="listitem"
      aria-posinset={position}
      aria-setsize={setSize}
      aria-label={
        isMobileViewport
          ? undefined
          : `${displayTitle}，${isSelected ? "已选择" : "未选择"}；空格键切换选择，回车打开笔记`
      }
      tabIndex={isMobileViewport ? undefined : 0}
      onKeyDown={(event: ReactKeyboardEvent) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === " ") {
          event.preventDefault();
          onToggleSelect(note.id, {
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey || (!event.shiftKey && !event.metaKey),
            shiftKey: event.shiftKey,
          });
        } else if (event.key === "Enter") {
          event.preventDefault();
          onOpen(note.id);
        }
      }}
    >
      <div className="note-card-foreground">
        {isMobileViewport && (
          <button
            className="note-card-open"
            type="button"
            aria-label={`打开笔记：${displayTitle}`}
          />
        )}
        {hasThumbnail && (
          <div className="note-card-cover">
            <img
              src={`/api/assets/${encodeURIComponent(note.thumbnail!.id)}`}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              className="note-card-cover-image"
            />
          </div>
        )}

        <div className="note-card-body">
          <div className={`note-card-header ${!isTrashView ? "has-favorite-action" : ""}`}>
            <h3 className="note-card-title">{displayTitle}</h3>
            {!isTrashView && (
              <button
                type="button"
                className={`note-card-star-btn ${note.isFavorite ? "is-favorite" : ""}`}
                onClick={handleStarClick}
                aria-label={note.isFavorite ? "取消收藏" : "加入收藏"}
                aria-pressed={note.isFavorite}
              >
                <Star size={15} fill={note.isFavorite ? "currentColor" : "none"} />
              </button>
            )}
          </div>

          <NoteTags tags={tags} variant="card" />

          <SemanticNotePreview
            note={note}
            previewClass="note-card-preview-text"
            emptyClass="note-card-preview-empty"
          />

          <div className="note-card-footer">
            {showNotebook && displayNotebook && (
              <span className="note-card-notebook-badge">
                <span
                  className="notebook-color-dot"
                  style={{ backgroundColor: displayNotebook.color }}
                  aria-hidden="true"
                />
                <span className="notebook-badge-name">{displayNotebook.name}</span>
              </span>
            )}
            <time className="note-card-date">{relativeDate(note.updatedAt)}</time>
          </div>
        </div>
      </div>
    </article>
  );
});
