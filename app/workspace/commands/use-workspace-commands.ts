import { useCallback, useEffect, useRef } from "react";
import { api } from "../../api";
import type { CommandId } from "../../command-menu";
import { copyPlainText } from "../../ui/clipboard";
import { clearAllDraftRecoveries } from "../drafts/draft-recovery";
import {
  dispatchWorkspaceCommand,
  type UseWorkspaceCommandsOptions,
} from "./workspace-command-dispatch";

export type { UseWorkspaceCommandsOptions } from "./workspace-command-dispatch";

/** Encapsulates workspace command dispatch, logout, find/replace, and startup URL actions. */
export function useWorkspaceCommands(options: UseWorkspaceCommandsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const shortcutHandledRef = useRef(false);

  const openCommandMenu = useCallback((initialQuery = "") => {
    optionsRef.current.setCommandInitialQuery(initialQuery);
    optionsRef.current.setCommandOpen(true);
  }, []);

  const openReplaceInCurrentNote = useCallback(() => {
    const current = optionsRef.current;
    const note =
      current.activePane === "secondary" && current.splitNoteId
        ? current.splitSelectedRef.current
        : current.selectedRef.current;
    if (!note) {
      current.notifyWarning("当前未打开笔记，无法查找替换");
      return;
    }
    const selection = window.getSelection();
    const selectedText = selection?.anchorNode?.parentElement?.closest(".editor-panel")
      ? selection.toString()
      : "";
    current.setCommandOpen(false);
    current.setTasksOpen(false);
    if (!current.isMobileViewport && current.viewLayout === "cards" && !current.splitNoteId) {
      current.setCardEditingNoteId(note.id);
    }
    current.setReplaceRequest((prev) => ({
      noteId: note.id,
      token: (prev?.token ?? 0) + 1,
      query: selectedText.length <= 50 ? selectedText : "",
    }));
  }, []);

  const copyNoteMarkdown = useCallback(async () => {
    const current = optionsRef.current;
    const note = current.selectedRef.current;
    if (!note) return;
    const markdown = current.editorMarkdownReaderRef.current?.(note.id) ?? note.contentMarkdown;
    try {
      await copyPlainText(markdown);
      current.notifyInfo("笔记 Markdown 已复制");
    } catch {
      current.notifyError("复制失败，请检查浏览器剪贴板权限");
    }
  }, []);

  const logout = useCallback(async () => {
    const current = optionsRef.current;
    await current.flushPendingSaves("now");
    if (current.hasUnsavedWork()) {
      current.notifyWarning("仍有内容未保存，请稍后再退出");
      return;
    }
    try {
      await api.logout();
    } catch {
      current.notifyError("退出登录失败，请检查网络后重试");
      return;
    }
    clearAllDraftRecoveries();
    current.navigate(`/login${window.location.search}`, { replace: true });
  }, []);

  const command = useCallback(
    (id: CommandId) =>
      dispatchWorkspaceCommand(id, optionsRef.current, { logout, copyNoteMarkdown }),
    [copyNoteMarkdown, logout],
  );

  const { ready, createNoteInInbox, openMobileList, searchRef } = options;
  useEffect(() => {
    if (!ready || shortcutHandledRef.current) return;
    const action = new URLSearchParams(window.location.search).get("action");
    if (action === "new-note") void createNoteInInbox();
    if (action === "search") {
      openMobileList();
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    shortcutHandledRef.current = true;
    if (action) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.hash}`,
      );
    }
  }, [createNoteInInbox, openMobileList, ready, searchRef]);

  return { openCommandMenu, openReplaceInCurrentNote, logout, command };
}
