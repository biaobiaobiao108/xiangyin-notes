import { SemanticNotePreview } from "./semantic-note-preview";
import {
  memo,
  useRef,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { RotateCcw, Star, Trash2 } from "lucide-react";
import type { NoteSummary } from "../../shared/types";
import { getNoteTags, relativeDate } from "./helpers";
import { NoteTags } from "./note-tags";
import { type NoteSwipeAction, useSwipeActionGesture } from "../ui/swipe-actions";

function NoteThumbnail({ note }: { note: NoteSummary }) {
  const thumbnail = note.thumbnail;
  if (!thumbnail?.url) return null;
  return (
    <span className="note-row-thumbnail" aria-hidden="true">
      <img
        src={thumbnail.url}
        alt=""
        width={76}
        height={76}
        loading="lazy"
        decoding="async"
        draggable={false}
      />
    </span>
  );
}

function NoteRowMeta({ note, showNotebook }: { note: NoteSummary; showNotebook: boolean }) {
  return (
    <span className="note-row-meta">
      {showNotebook && note.notebookName && (
        <span className="note-row-notebook">{note.notebookName}</span>
      )}
      <time>{relativeDate(note.updatedAt)}</time>
    </span>
  );
}

export const NoteListRow = memo(function NoteListRow({
  note,
  isSelected,
  isActive,
  showNotebook,
  onToggleFavorite,
  onSelect,
  rowRef,
  rowStyle,
  rowIndex,
  setSize,
  isMobileViewport,
  isTrashView,
  trashBusy,
  onNoteSwipeAction,
  open,
  setOpenId,
  isDragging,
  onDragStart,
  onDragEnd,
}: {
  note: NoteSummary;
  isSelected: boolean;
  isActive: boolean;
  showNotebook: boolean;
  onToggleFavorite: (note: NoteSummary) => void;
  onSelect: (id: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
  rowRef?: (element: HTMLLIElement | null) => void;
  rowStyle?: CSSProperties;
  rowIndex: number;
  setSize: number;
  isMobileViewport: boolean;
  isTrashView: boolean;
  trashBusy: boolean;
  onNoteSwipeAction: (note: NoteSummary, action: NoteSwipeAction) => void;
  open: boolean;
  setOpenId: (id: string | null) => void;
  isDragging: boolean;
  onDragStart: (note: NoteSummary, event: ReactDragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
}) {
  const actionWidth = isTrashView ? 144 : 96;
  const foregroundRef = useRef<HTMLButtonElement>(null);
  const gesture = useSwipeActionGesture({
    enabled: isMobileViewport && !trashBusy,
    itemId: note.id,
    open,
    actionWidth,
    onOpenChange: setOpenId,
    foregroundRef,
  });

  return (
    <li
      ref={rowRef}
      data-note-id={note.id}
      className={`note-list-item ${isDragging ? "is-dragging" : ""}`.trim()}
      style={rowStyle}
      aria-posinset={rowIndex + 1}
      aria-setsize={setSize}
    >
      <div
        className={`swipe-action-row note-row-swipe${open ? " is-swipe-open" : ""}`}
        style={
          {
            "--swipe-action-width": `${actionWidth}px`,
            "--swipe-action-button-width": isTrashView ? "72px" : "96px",
          } as CSSProperties
        }
        {...gesture}
      >
        {isMobileViewport && (
          <div
            id={`note-actions-${note.id}`}
            className="swipe-action-buttons"
            role="group"
            aria-label={`${note.title || "未命名笔记"}的操作`}
            aria-hidden={!open}
            inert={!open}
          >
            {isTrashView ? (
              <>
                <button
                  type="button"
                  className="swipe-action-button"
                  tabIndex={open ? 0 : -1}
                  aria-label={`恢复笔记：${note.title || "未命名笔记"}`}
                  disabled={trashBusy}
                  onClick={() => {
                    setOpenId(null);
                    onNoteSwipeAction(note, "restore");
                  }}
                >
                  <span className="swipe-action-icon">
                    <RotateCcw size={17} aria-hidden="true" />
                  </span>
                </button>
                <button
                  type="button"
                  className="swipe-action-button is-danger"
                  tabIndex={open ? 0 : -1}
                  aria-label={`彻底删除笔记：${note.title || "未命名笔记"}`}
                  disabled={trashBusy}
                  onClick={() => {
                    setOpenId(null);
                    onNoteSwipeAction(note, "permanent-delete");
                  }}
                >
                  <span className="swipe-action-icon">
                    <Trash2 size={17} aria-hidden="true" />
                  </span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="swipe-action-button is-danger"
                tabIndex={open ? 0 : -1}
                aria-label={`移入回收站：${note.title || "未命名笔记"}`}
                disabled={trashBusy}
                onClick={() => {
                  setOpenId(null);
                  onNoteSwipeAction(note, "trash");
                }}
              >
                <span className="swipe-action-icon">
                  <Trash2 size={17} aria-hidden="true" />
                </span>
              </button>
            )}
          </div>
        )}
        <button
          ref={foregroundRef}
          type="button"
          draggable={!isMobileViewport}
          onDragStart={(event) => onDragStart(note, event)}
          onDragEnd={onDragEnd}
          className={`note-row swipe-action-foreground ${note.thumbnail ? "has-thumbnail" : ""} ${!isTrashView ? "has-favorite-action" : ""} ${isSelected ? "is-selected" : ""} ${isActive ? "is-active" : ""}`}
          aria-current={isActive ? "page" : undefined}
          aria-pressed={isSelected}
          aria-expanded={isMobileViewport ? open : undefined}
          aria-controls={isMobileViewport ? `note-actions-${note.id}` : undefined}
          onClick={(event) => onSelect(note.id, event)}
        >
          <NoteThumbnail note={note} />
          <span className="note-row-main">
            <span className="note-row-title">
              <span className="note-row-title-text">{note.title || "未命名笔记"}</span>
            </span>
            <NoteTags tags={getNoteTags(note)} variant="row" />
            <SemanticNotePreview
              note={note}
              previewClass="note-row-preview"
              emptyClass="note-row-preview"
              emptyText="还没有内容，开始写下第一句话。"
            />
            <NoteRowMeta note={note} showNotebook={showNotebook} />
          </span>
        </button>
        {!isTrashView && (
          <button
            type="button"
            className={`note-row-star-btn ${note.isFavorite ? "is-favorite" : ""}`}
            aria-label={note.isFavorite ? "取消收藏" : "加入收藏"}
            aria-pressed={note.isFavorite}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFavorite(note);
            }}
          >
            <Star size={15} fill={note.isFavorite ? "currentColor" : "none"} />
          </button>
        )}
      </div>
    </li>
  );
});
