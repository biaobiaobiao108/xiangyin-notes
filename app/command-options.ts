import {
  AlignVerticalSpaceAround,
  Archive,
  Bookmark,
  Columns2,
  Copy,
  Download,
  FilePlus2,
  FileSearch,
  FolderInput,
  ImageDown,
  LayoutGrid,
  LogOut,
  Maximize2,
  Monitor,
  Moon,
  NotebookPen,
  PanelLeft,
  ScrollText,
  Search,
  SquareKanban,
  Sun,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { Notebook } from "../shared/types";
import type { CreateNoteCommand } from "./command-parser";
import { altKey, modKey } from "./platform";
import type { ThemePreference } from "./theme";

export type CommandId =
  | "logout"
  | "new-note"
  | "new-memo"
  | "search-notes"
  | "semantic-search"
  | "find-in-note"
  | "replace-in-note"
  | "toggle-split"
  | "toggle-sidebar"
  | "toggle-view-layout"
  | "toggle-focus-mode"
  | "toggle-auto-reading"
  | "toggle-typewriter-mode"
  | "set-theme-light"
  | "set-theme-dark"
  | "set-theme-system"
  | "copy-note-markdown"
  | "favorite"
  | "trash"
  | "restore"
  | "install-app"
  | "move-to-notebook"
  | "open-kanban"
  | "export-note"
  | "export-note-zip"
  | "export-library"
  | "export-image";

export type CommandOption = {
  key: string;
  label: string;
  shortcut: string;
  icon: LucideIcon;
  kind: "command" | "create-note" | "in-note-search" | "global-search" | "move-note";
  id?: CommandId;
  createNote?: CreateNoteCommand;
  searchTerm?: string;
  detail?: string;
  isCurrent?: boolean;
  notebook?: Notebook;
};

export type CommandItem = {
  id: CommandId;
  label: string;
  shortcut: string;
  icon: LucideIcon;
  detail?: string;
  isCurrent?: boolean;
  keywords?: string;
};

export function buildCommandItems({
  hasSelectedNote,
  canMoveToTrash,
  canRestore,
  isMobileViewport,
  viewLayout,
  isSplitActive,
  focusMode,
  canAutoRead,
  autoReadingMode,
  typewriterMode,
  themePreference,
  standalone,
  canInstallApp,
  showIosInstallHint,
}: {
  hasSelectedNote: boolean;
  canMoveToTrash: boolean;
  canRestore: boolean;
  isMobileViewport: boolean;
  viewLayout: "three-column" | "cards";
  isSplitActive: boolean;
  focusMode: boolean;
  canAutoRead: boolean;
  autoReadingMode: boolean;
  typewriterMode: boolean;
  themePreference: ThemePreference;
  standalone: boolean;
  canInstallApp: boolean;
  showIosInstallHint: boolean;
}): CommandItem[] {
  return [
    { id: "new-note", label: "新建笔记", shortcut: "↵", icon: FilePlus2 },
    { id: "new-memo", label: "新建随记", shortcut: "↵", icon: NotebookPen },
    { id: "open-kanban", label: "打开看板", shortcut: "", icon: SquareKanban },
    { id: "search-notes", label: "全局搜索笔记", shortcut: "↵", icon: Search },
    { id: "semantic-search", label: "语义搜索笔记", shortcut: "", icon: Search },
    ...(hasSelectedNote && canMoveToTrash
      ? [
          {
            id: "move-to-notebook" as const,
            label: "移动到笔记本",
            shortcut: "↵",
            icon: FolderInput,
          },
        ]
      : []),
    ...(hasSelectedNote
      ? [
          {
            id: "replace-in-note" as const,
            label: "在当前笔记中替换",
            shortcut: `${modKey} F`,
            icon: FileSearch,
            keywords: "替换 查找 replace",
          },
        ]
      : []),
    ...(hasSelectedNote
      ? [
          {
            id: "find-in-note" as const,
            label: "在当前笔记中查找",
            shortcut: `${modKey} F`,
            icon: FileSearch,
          },
        ]
      : []),
    {
      id: "toggle-sidebar",
      label: isMobileViewport ? "返回笔记本首页" : "切换侧栏",
      shortcut: `${modKey} \\`,
      icon: PanelLeft,
    },
    ...(!isMobileViewport && viewLayout === "cards"
      ? [
          {
            id: "toggle-split" as const,
            label: isSplitActive ? "关闭分屏" : "分屏显示笔记",
            shortcut: `${altKey} \\`,
            icon: Columns2,
          },
        ]
      : []),
    ...(!isMobileViewport
      ? [
          {
            id: "toggle-view-layout" as const,
            label: viewLayout === "cards" ? "切换到三栏列表视图" : "切换到卡片网格视图",
            shortcut: `${altKey} V`,
            icon: LayoutGrid,
          },
        ]
      : []),
    {
      id: "toggle-focus-mode",
      label: focusMode ? "退出沉浸模式" : "进入沉浸模式",
      shortcut: `${modKey} ⇧ F`,
      icon: Maximize2,
    },
    ...(hasSelectedNote && canAutoRead
      ? [
          {
            id: "toggle-auto-reading" as const,
            label: autoReadingMode ? "退出自动阅读" : "开启自动阅读",
            shortcut: `${altKey} ⇧ R`,
            icon: ScrollText,
            keywords: "自动阅读 读稿 提词 录音 teleprompter reading scroll",
          },
        ]
      : []),
    {
      id: "toggle-typewriter-mode",
      label: typewriterMode ? "退出打字机模式" : "开启打字机模式",
      shortcut: `${altKey} ⇧ T`,
      icon: AlignVerticalSpaceAround,
    },
    {
      id: "set-theme-light",
      label: "浅色模式",
      shortcut: "↵",
      icon: Sun,
      isCurrent: themePreference === "light",
      keywords: "主题 外观",
    },
    {
      id: "set-theme-dark",
      label: "深色模式",
      shortcut: "↵",
      icon: Moon,
      isCurrent: themePreference === "dark",
      keywords: "主题 外观 tokyo night",
    },
    {
      id: "set-theme-system",
      label: "外观跟随系统",
      shortcut: "↵",
      icon: Monitor,
      isCurrent: themePreference === "system",
      keywords: "主题 外观 系统 跟随系统",
    },
    ...(hasSelectedNote
      ? [
          {
            id: "copy-note-markdown" as const,
            label: "复制当前笔记 Markdown",
            shortcut: "↵",
            icon: Copy,
            keywords: "复制 正文 全文 markdown",
          },
        ]
      : []),
    {
      id: "export-library",
      label: "导出全部笔记和随记",
      shortcut: "↵",
      icon: Download,
      keywords: "整库 导出 下载 备份 zip 附件",
    },
    ...(hasSelectedNote
      ? [
          {
            id: "export-note" as const,
            label: "导出当前笔记 Markdown（不含附件）",
            shortcut: "↵",
            icon: Download,
            keywords: "导出 下载 markdown 文件 纯文本",
          },
          {
            id: "export-note-zip" as const,
            label: "导出当前笔记 ZIP（含附件）",
            shortcut: "↵",
            icon: Download,
            keywords: "导出 下载 zip 附件 图片",
          },
        ]
      : []),
    ...(hasSelectedNote
      ? [
          {
            id: "export-image" as const,
            label: "导出图片",
            shortcut: "↵",
            icon: ImageDown,
            keywords: "PNG 图片 导出",
          },
        ]
      : []),
    ...(hasSelectedNote
      ? [{ id: "favorite" as const, label: "切换收藏", shortcut: "↵", icon: Bookmark }]
      : []),
    ...(canMoveToTrash
      ? [{ id: "trash" as const, label: "移入回收站", shortcut: "↵", icon: Trash2 }]
      : []),
    ...(canRestore
      ? [{ id: "restore" as const, label: "恢复笔记", shortcut: "↵", icon: Archive }]
      : []),
    {
      id: "logout",
      label: "退出登录",
      shortcut: "↵",
      icon: LogOut,
      keywords: "登出 注销 logout sign out",
    },
    ...(!standalone && (canInstallApp || showIosInstallHint)
      ? [{ id: "install-app" as const, label: "安装象映笔记", shortcut: "↵", icon: Download }]
      : []),
  ];
}
