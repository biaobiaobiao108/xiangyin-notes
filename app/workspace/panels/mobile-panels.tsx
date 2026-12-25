import { Fragment, memo, useRef, type CSSProperties, type RefObject } from "react";
import {
  ChevronRight,
  FolderPlus,
  LoaderCircle,
  LogOut,
  ListTodo,
  NotebookPen,
  SquareKanban,
  Pencil,
  BrainCircuit,
  House,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import type { Notebook, NoteView } from "../../../shared/types";
import { BrandMark } from "../../brand-mark";
import { FloatingScrollbar } from "../../floating-scrollbar";
import { getNotebookIconComponent, navItems } from "../helpers";
import { useScrollEdges } from "../../ui/use-scroll-edges";
import { useSwipeActionGesture, useSwipeActionGroup } from "../../ui/swipe-actions";
import "./mobile-panels.css";

import { useNotebookReorder } from "../use-notebook-reorder";

export type MobileNotebookHomeProps = {
  onReorderNotebooks: (ids: string[], expectedIds: string[]) => Promise<void>;
  reorderingNotebooks: boolean;
  view: NoteView;
  setView: (view: NoteView) => void;
  notebooks: Notebook[];
  notebookId?: string;
  setNotebookId: (id: string) => void;
  onCreateNotebook: () => void;
  onEditNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
  onLogout: () => void;
  onWorkbench?: () => void;
  onOpenTasks?: () => void;
  onOpenMemo?: () => void;
  onOpenKanban?: () => void;
  active?: boolean;
};

export const MobileNotebookHome = memo(function MobileNotebookHome({
  onReorderNotebooks,
  reorderingNotebooks,
  view,
  setView,
  notebooks,
  notebookId,
  setNotebookId,
  onCreateNotebook,
  onEditNotebook,
  onDeleteNotebook,
  onLogout,
  onWorkbench,
  onOpenTasks,
  onOpenMemo,
  onOpenKanban,
  active = true,
}: MobileNotebookHomeProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollEdges = useScrollEdges(scrollRef, notebooks.length);
  const swipeActions = useSwipeActionGroup(scrollRef, active, active ? "home" : "inactive");
  const customNotebooks = notebooks.filter((notebook) => !notebook.isSystem);

  const sortHandle = useNotebookReorder(
    scrollRef,
    customNotebooks.map((n) => n.id),
    onReorderNotebooks,
    reorderingNotebooks || !active,
  );

  return (
    <section className="mobile-notebook-home" aria-labelledby="mobile-notebooks-title">
      <h1
        id="mobile-notebooks-title"
        className="mobile-home-title"
        tabIndex={-1}
        data-mobile-heading
      >
        <BrandMark className="mobile-home-brand-mark" />
        <span>象映笔记</span>
      </h1>
      <div
        className={`mobile-home-scroll-shell scroll-edge${scrollEdges.before ? " has-scroll-before" : ""}${scrollEdges.after ? " has-scroll-after" : ""}`}
      >
        <div
          ref={scrollRef}
          id="mobile-notebooks-scroll"
          className="mobile-home-scroll floating-scrollbar-target"
        >
          <nav aria-label="笔记分类" className="mobile-home-group">
            <ul>
              {onWorkbench && (
                <li>
                  <button type="button" className="mobile-notebook-link" onClick={onWorkbench}>
                    <span className="mobile-notebook-icon">
                      <House size={22} />
                    </span>
                    <span className="mobile-notebook-name">工作台</span>
                    <ChevronRight className="mobile-notebook-chevron" size={18} />
                  </button>
                </li>
              )}
              {navItems.map((item) => {
                const Icon = item.icon;
                const count =
                  item.id === "inbox"
                    ? notebooks.find((notebook) => notebook.isSystem)?.count
                    : item.id === "all"
                      ? notebooks.reduce((sum, notebook) => sum + notebook.count, 0)
                      : undefined;
                return (
                  <Fragment key={item.id}>
                    {item.id === "trash" && onOpenTasks && (
                      <li>
                        <button
                          type="button"
                          className="mobile-notebook-link"
                          onClick={onOpenTasks}
                        >
                          <span className="mobile-notebook-icon">
                            <ListTodo size={22} />
                          </span>
                          <span className="mobile-notebook-name">任务</span>
                          <ChevronRight className="mobile-notebook-chevron" size={18} />
                        </button>
                      </li>
                    )}
                    {item.id === "trash" && onOpenKanban && (
                      <li>
                        <button
                          type="button"
                          className="mobile-notebook-link"
                          onClick={onOpenKanban}
                        >
                          <span className="mobile-notebook-icon">
                            <SquareKanban size={22} />
                          </span>
                          <span className="mobile-notebook-name">看板</span>
                          <ChevronRight className="mobile-notebook-chevron" size={18} />
                        </button>
                      </li>
                    )}
                    <li>
                      <button
                        type="button"
                        className="mobile-notebook-link"
                        aria-label={
                          count === undefined ? item.label : `${item.label}，${count} 篇笔记`
                        }
                        aria-current={view === item.id && !notebookId ? "true" : undefined}
                        onClick={() => setView(item.id)}
                      >
                        <span className="mobile-notebook-icon">
                          <Icon size={22} />
                        </span>
                        <span className="mobile-notebook-name">{item.label}</span>
                        {count !== undefined && (
                          <span className="mobile-notebook-count">{count}</span>
                        )}
                        <ChevronRight className="mobile-notebook-chevron" size={18} />
                      </button>
                    </li>
                    {item.id === "favorites" && onOpenMemo && (
                      <li>
                        <button type="button" className="mobile-notebook-link" onClick={onOpenMemo}>
                          <span className="mobile-notebook-icon">
                            <NotebookPen size={22} />
                          </span>
                          <span className="mobile-notebook-name">随记</span>
                          <ChevronRight className="mobile-notebook-chevron" size={18} />
                        </button>
                      </li>
                    )}
                  </Fragment>
                );
              })}
            </ul>
          </nav>
          <div className="mobile-home-section-heading">
            <h2>我的笔记本</h2>
            <button
              className="mobile-plain-button"
              type="button"
              aria-label="新建笔记本"
              onClick={onCreateNotebook}
            >
              <FolderPlus size={20} />
            </button>
          </div>
          {customNotebooks.length > 0 ? (
            <nav className="mobile-home-group" aria-label="自定义笔记本">
              <ul>
                {customNotebooks.map((notebook) => {
                  return (
                    <li
                      key={notebook.id}
                      className="mobile-notebook-row"
                      data-sort-id={notebook.id}
                    >
                      <MobileNotebookLink
                        sortHandle={sortHandle(notebook.id)}
                        notebook={notebook}
                        selected={notebook.id === notebookId}
                        onOpen={setNotebookId}
                        onEdit={onEditNotebook}
                        onDelete={onDeleteNotebook}
                        open={swipeActions.openId === notebook.id}
                        setOpenId={swipeActions.setOpenId}
                      />
                    </li>
                  );
                })}
              </ul>
            </nav>
          ) : (
            <div className="mobile-notebooks-empty">
              <p>为生活与灵感，留一本手记。</p>
              <button type="button" onClick={onCreateNotebook}>
                新建笔记本
              </button>
            </div>
          )}
          <button className="mobile-logout-button" type="button" onClick={onLogout}>
            <LogOut size={18} aria-hidden="true" />
            退出登录
          </button>
        </div>
        <FloatingScrollbar
          scrollTargetRef={scrollRef}
          controlsId="mobile-notebooks-scroll"
          ariaLabel="笔记本首页滚动条"
          placement="right"
        />
      </div>
    </section>
  );
});

function MobileNotebookLink({
  sortHandle,
  notebook,
  selected,
  onOpen,
  onEdit,
  onDelete,
  open,
  setOpenId,
}: {
  sortHandle: ReturnType<ReturnType<typeof useNotebookReorder>>;
  notebook: Notebook;
  selected: boolean;
  onOpen: (id: string) => void;
  onEdit: (notebook: Notebook) => void;
  onDelete: (notebook: Notebook) => void;
  open: boolean;
  setOpenId: (id: string | null) => void;
}) {
  const foregroundRef = useRef<HTMLButtonElement>(null);
  const actionWidth = 112;
  const gesture = useSwipeActionGesture({
    enabled: true,
    itemId: notebook.id,
    open,
    actionWidth,
    onOpenChange: setOpenId,
    foregroundRef,
  });
  const Icon = getNotebookIconComponent(notebook.icon);
  return (
    <div
      className={`swipe-action-row mobile-notebook-swipe${open ? " is-swipe-open" : ""}`}
      style={{ "--swipe-action-width": `${actionWidth}px` } as CSSProperties}
      {...gesture}
    >
      <div
        id={`notebook-actions-${notebook.id}`}
        className="swipe-action-buttons"
        role="group"
        aria-label={`${notebook.name}的操作`}
        aria-hidden={!open}
        inert={!open}
      >
        <button
          type="button"
          className="swipe-action-button"
          tabIndex={open ? 0 : -1}
          aria-label={`编辑笔记本：${notebook.name}`}
          onClick={() => {
            setOpenId(null);
            onEdit(notebook);
          }}
        >
          <span className="swipe-action-icon">
            <Pencil size={19} aria-hidden="true" />
          </span>
        </button>
        <button
          type="button"
          className="swipe-action-button is-danger"
          tabIndex={open ? 0 : -1}
          aria-label={`删除笔记本：${notebook.name}`}
          onClick={() => {
            setOpenId(null);
            onDelete(notebook);
          }}
        >
          <span className="swipe-action-icon">
            <Trash2 size={19} aria-hidden="true" />
          </span>
        </button>
      </div>
      <button
        {...sortHandle}
        ref={foregroundRef}
        type="button"
        className="mobile-notebook-link mobile-notebook-link--editable swipe-action-foreground"
        data-notebook-id={notebook.id}
        aria-label={`${notebook.name}，${notebook.count} 篇笔记，向左轻扫显示编辑和删除操作`}
        aria-current={selected ? "true" : undefined}
        aria-expanded={open}
        aria-controls={`notebook-actions-${notebook.id}`}
        onKeyDown={(event) => {
          sortHandle.onKeyDown(event);
          if (event.key === "F2") {
            event.preventDefault();
            onEdit(notebook);
          }
        }}
        onClick={() => onOpen(notebook.id)}
      >
        <span className="mobile-notebook-icon" style={{ color: notebook.color }}>
          <Icon size={22} />
        </span>
        <span className="mobile-notebook-name">{notebook.name}</span>
        <span className="mobile-notebook-count">{notebook.count}</span>
        <ChevronRight className="mobile-notebook-chevron" size={18} />
      </button>
    </div>
  );
}

export type MobileBottomBarProps = {
  query: string;
  setQuery: (query: string) => void;
  onSubmitQuery: () => void;
  searchMode: "keyword" | "semantic";
  onToggleSearchMode: () => void;
  onNewNote?: () => void;
  creatingNote?: boolean;
  searchRef?: RefObject<HTMLInputElement | null>;
};

export function MobileBottomBar({
  query,
  setQuery,
  onSubmitQuery,
  searchMode,
  onToggleSearchMode,
  onNewNote,
  creatingNote = false,
  searchRef,
}: MobileBottomBarProps) {
  return (
    <footer className="mobile-bottom-bar mobile-bar-fade" aria-label="全局搜索与新建笔记">
      <div className="mobile-bottom-search">
        <button
          type="button"
          className="search-mode-toggle"
          onClick={onToggleSearchMode}
          aria-label={searchMode === "semantic" ? "切换为普通搜索" : "切换为语义搜索"}
          aria-pressed={searchMode === "semantic"}
        >
          <Search className="search-mode-keyword" size={21} aria-hidden="true" />
          <BrainCircuit className="search-mode-semantic" size={21} aria-hidden="true" />
        </button>
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            event.preventDefault();
            onSubmitQuery();
          }}
          enterKeyHint="search"
          placeholder={searchMode === "semantic" ? "语义搜索，按回车" : "全局搜索笔记或 #标签"}
          aria-label={searchMode === "semantic" ? "语义搜索笔记" : "全局搜索笔记或标签"}
        />
        {query && (
          <button
            type="button"
            className="mobile-search-clear"
            aria-label="清空搜索"
            onClick={() => setQuery("")}
          >
            <X size={18} />
          </button>
        )}
      </div>
      {onNewNote && (
        <button
          type="button"
          className="mobile-compose-button"
          aria-label={creatingNote ? "正在新建笔记" : "新建笔记"}
          aria-busy={creatingNote || undefined}
          disabled={creatingNote}
          onClick={onNewNote}
        >
          {creatingNote ? (
            <LoaderCircle className="spin-icon" size={24} aria-hidden="true" />
          ) : (
            <SquarePen size={24} aria-hidden="true" />
          )}
        </button>
      )}
    </footer>
  );
}
