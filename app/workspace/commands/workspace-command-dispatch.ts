import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import type { NavigateFunction } from "react-router";
import type { Note } from "../../../shared/types";
import type { CommandId } from "../../command-menu";
import { installPwa, type PwaState } from "../../pwa";
import type { ThemePreference } from "../../theme";
import type { ViewLayout } from "../use-workspace-preferences";

export type UseWorkspaceCommandsOptions = {
  ready: boolean;
  selectedRef: MutableRefObject<Note | null>;
  splitSelectedRef: MutableRefObject<Note | null>;
  editorMarkdownReaderRef: MutableRefObject<((noteId: string) => string | null) | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  activePane: "primary" | "secondary";
  splitNoteId: string | null;
  isMobileViewport: boolean;
  viewLayout: ViewLayout;
  pwaState: PwaState;
  flushPendingSaves: (mode: "now") => Promise<void>;
  hasUnsavedWork: () => boolean;
  createNoteInInbox: () => Promise<Note | null | void>;
  openMobileList: () => void;
  openMobileHome: () => void;
  openKanban: () => void | Promise<void>;
  handleToggleSplit: () => void;
  toggleViewLayout: () => void;
  toggleFocusMode: () => void;
  toggleAutoReadingMode: () => void;
  toggleTypewriterMode: () => void;
  toggleFavorite: () => void;
  moveToTrash: () => void;
  restoreFromTrash: () => void;
  handleExportImage: () => void;
  handleExportNote: () => Promise<void>;
  handleExportNoteZip: () => Promise<void>;
  handleExportLibrary: () => Promise<void>;
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>;
  setThemePreference: (preference: ThemePreference) => void;
  setCommandOpen: Dispatch<SetStateAction<boolean>>;
  setCommandInitialQuery: Dispatch<SetStateAction<string>>;
  setTasksOpen: Dispatch<SetStateAction<boolean>>;
  setCardEditingNoteId: Dispatch<SetStateAction<string | null>>;
  setReplaceRequest: Dispatch<
    SetStateAction<{ noteId: string; token: number; query: string } | null>
  >;
  notifyInfo: (message: string) => void;
  notifyWarning: (message: string) => void;
  notifyError: (message: string) => void;
  navigate: NavigateFunction;
};

export function dispatchWorkspaceCommand(
  id: CommandId,
  options: UseWorkspaceCommandsOptions,
  actions: {
    logout: () => Promise<void>;
    copyNoteMarkdown: () => Promise<void>;
  },
) {
  if (id === "logout") void actions.logout();
  if (id === "new-note") void options.createNoteInInbox();
  if (id === "find-in-note") {
    const selectedText = window.getSelection()?.toString().trim() ?? "";
    const initial = selectedText && selectedText.length <= 50 ? selectedText : "";
    options.setCommandInitialQuery(initial);
    options.setCommandOpen(true);
  }
  if (id === "toggle-sidebar") {
    if (options.isMobileViewport) options.openMobileHome();
    else options.setSidebarCollapsed((value) => !value);
  }
  if (id === "toggle-split") options.handleToggleSplit();
  if (id === "toggle-view-layout") options.toggleViewLayout();
  if (id === "toggle-focus-mode") options.toggleFocusMode();
  if (id === "toggle-auto-reading") options.toggleAutoReadingMode();
  if (id === "toggle-typewriter-mode") options.toggleTypewriterMode();
  if (id === "set-theme-light") options.setThemePreference("light");
  if (id === "set-theme-dark") options.setThemePreference("dark");
  if (id === "set-theme-system") options.setThemePreference("system");
  if (id === "copy-note-markdown") void actions.copyNoteMarkdown();
  if (id === "favorite") options.toggleFavorite();
  if (id === "open-kanban") void options.openKanban();
  if (id === "trash") options.moveToTrash();
  if (id === "restore") options.restoreFromTrash();
  if (id === "export-image") options.handleExportImage();
  if (id === "export-note") void options.handleExportNote();
  if (id === "export-note-zip") void options.handleExportNoteZip();
  if (id === "export-library") void options.handleExportLibrary();
  if (id === "install-app") {
    if (options.pwaState.canInstall) void installPwa();
    else if (options.pwaState.showIosInstallHint && !options.pwaState.standalone) {
      options.notifyInfo("请在 Safari 中点击分享，再选择“添加到主屏幕”");
    }
  }
}
