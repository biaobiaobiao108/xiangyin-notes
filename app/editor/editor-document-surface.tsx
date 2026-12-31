import type { ReactNode, RefObject } from "react";
import { EditorContent, type Editor } from "@tiptap/react";
import type { Note } from "../../shared/types";
import { BlockDragHandle } from "./block-drag-handle";
import { TableScrollbars } from "./table-scrollbars";
import { WikiLinkTitles } from "./wiki-link-node";

type EditorDocumentSurfaceProps = {
  note: Note;
  editor: Editor | null;
  documentRef: RefObject<HTMLDivElement | null>;
  titleInputRef: RefObject<HTMLTextAreaElement | null>;
  editorScrollRef: RefObject<HTMLDivElement | null>;
  editorLocked: boolean;
  loadingLocked: boolean;
  trashBusy: boolean;
  isMobileViewport: boolean;
  wikiLinkTitles: ReadonlyMap<string, string>;
  annotationsOverlay: ReactNode;
  onChange: (noteId: string, patch: { title?: string }) => void;
  onRestore: () => void;
};

export function EditorDocumentSurface({
  note,
  editor,
  documentRef,
  titleInputRef,
  editorScrollRef,
  editorLocked,
  loadingLocked,
  trashBusy,
  isMobileViewport,
  wikiLinkTitles,
  annotationsOverlay,
  onChange,
  onRestore,
}: EditorDocumentSurfaceProps) {
  return (
    <div
      className="editor-document editor-document--entering"
      ref={documentRef}
      onAnimationEnd={() => documentRef.current?.classList.remove("editor-document--entering")}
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
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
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
      {annotationsOverlay}
    </div>
  );
}
