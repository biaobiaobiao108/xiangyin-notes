import { ChevronLeft, LoaderCircle, Plus } from "lucide-react";
import { BrandMark } from "../brand-mark";
import { commandMenuShortcutLabel } from "../platform";

export function NoteLoadingState({ panel }: { panel?: string } = {}) {
  return (
    <section
      className="editor-panel editor-loading-shell"
      aria-label={panel ?? "笔记编辑器"}
      aria-busy="true"
    >
      <div
        className="editor-switch-overlay editor-switch-overlay--visible"
        role="status"
        aria-live="polite"
      >
        <div className="editor-switch-card">
          <BrandMark className="editor-switch-mark" />
          <div className="editor-switch-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <strong>{panel ? `正在加载${panel}…` : "正在打开笔记…"}</strong>
        </div>
      </div>
    </section>
  );
}

export function EmptyEditor({
  isTrash,
  onNewNote,
  creatingNote = false,
  onOpenList,
  transitionToken,
}: {
  isTrash: boolean;
  onNewNote: () => void;
  creatingNote?: boolean;
  onOpenList: () => void;
  transitionToken: number;
}) {
  return (
    <section key={transitionToken} className="empty-editor">
      <button
        className="icon-button mobile-only empty-back"
        type="button"
        aria-label="打开笔记列表"
        onClick={onOpenList}
      >
        <ChevronLeft size={20} />
      </button>
      <BrandMark className="empty-editor-mark" />
      <h1 tabIndex={-1}>{isTrash ? "回收站是空的" : "让想法有地方落脚"}</h1>
      <p>{isTrash ? "没有需要清理或恢复的笔记。" : "创建一篇笔记，记录此刻值得留下的东西。"}</p>
      {!isTrash && (
        <>
          <button
            className="primary-button"
            type="button"
            aria-busy={creatingNote || undefined}
            disabled={creatingNote}
            onClick={onNewNote}
          >
            {creatingNote ? (
              <LoaderCircle className="spin-icon" size={18} aria-hidden="true" />
            ) : (
              <Plus size={18} aria-hidden="true" />
            )}
            {creatingNote ? "正在新建…" : "新建笔记"}
          </button>
          <span className="empty-shortcut">或按 {commandMenuShortcutLabel} 打开命令菜单</span>
        </>
      )}
    </section>
  );
}
