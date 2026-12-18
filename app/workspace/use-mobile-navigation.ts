import { useCallback, useEffect, useRef, useState } from "react";
import { createUuid } from "../uuid";
import {
  MobileNavigationHistory,
  type MobileListContext,
  type MobilePage,
} from "./mobile-navigation-history";

export {
  MobileNavigationHistory,
  type MobileListContext,
  type MobilePage,
} from "./mobile-navigation-history";

const MOBILE_VIEWPORT = "(max-width: 900px)";

export function shouldShowTasksPanel(
  tasksOpen: boolean,
  isMobileViewport: boolean,
  page: MobilePage,
) {
  return tasksOpen && (!isMobileViewport || page !== "editor");
}

export function shouldShowKanbanPanel(
  kanbanOpen: boolean,
  isMobileViewport: boolean,
  page: MobilePage,
) {
  return kanbanOpen && (!isMobileViewport || page !== "editor");
}

export function shouldShowMemoPage(
  memosOpen: boolean,
  isMobileViewport: boolean,
  page: MobilePage,
) {
  return memosOpen && (!isMobileViewport || page === "memos");
}

export function shouldShowMobileHome(
  page: MobilePage,
  workbenchOpen: boolean,
  tasksOpen: boolean,
  kanbanOpen: boolean,
  memosOpen: boolean,
) {
  return page === "home" && !workbenchOpen && !tasksOpen && !kanbanOpen && !memosOpen;
}

export function mobilePageForContext(context: MobileListContext): MobilePage {
  if (context.kanbanOpen) return "kanban";
  if (context.tasksOpen) return "tasks";
  if (context.memosOpen) return "memos";
  if (context.workbenchOpen) return "home";
  if (context.noteId) return "editor";
  return "list";
}

export function useMobileNavigation(
  context: MobileListContext,
  onRestore: (context: MobileListContext, page: MobilePage) => void,
) {
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => window.matchMedia(MOBILE_VIEWPORT).matches,
  );
  const [mobilePage, setMobilePage] = useState<MobilePage>("home");
  const [historyRestored, setHistoryRestored] = useState(false);
  const historyRef = useRef<MobileNavigationHistory | null>(null);
  const historyRestoredRef = useRef(false);
  const contextRef = useRef(context);
  const restoreRef = useRef(onRestore);
  const enabledRef = useRef(isMobileViewport);
  contextRef.current = context;
  restoreRef.current = onRestore;
  enabledRef.current = isMobileViewport;

  const ensureHistory = useCallback(() => {
    if (!historyRef.current)
      historyRef.current = new MobileNavigationHistory(
        window.history,
        contextRef.current,
        createUuid(),
      );
    return historyRef.current;
  }, []);
  useEffect(() => {
    const media = window.matchMedia(MOBILE_VIEWPORT);
    const update = () => {
      setIsMobileViewport(media.matches);
      if (!media.matches) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
        return;
      }
      if (!historyRef.current) {
        const navigation = ensureHistory();
        if (contextRef.current.kanbanOpen) navigation.open("kanban", contextRef.current);
        else if (contextRef.current.tasksOpen) navigation.open("tasks", contextRef.current);
        else if (contextRef.current.memosOpen) navigation.open("memos", contextRef.current);
        else if (!contextRef.current.workbenchOpen && contextRef.current.noteId)
          navigation.open("editor", contextRef.current);
        setMobilePage(navigation.page);
        return;
      }
      // 桌面回到移动宽度时按当前真实面板同步，不沿用过期的移动历史页。
      if (!historyRestoredRef.current) {
        const navigation = historyRef.current;
        const current = contextRef.current;
        const page = mobilePageForContext(current);
        if (page !== navigation.page) navigation.open(page, current);
        setMobilePage(navigation.page);
      }
    };
    // A normal mobile launch always starts at home, even when notes auto-select.
    if (media.matches) ensureHistory();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [ensureHistory]);
  useEffect(() => {
    if (isMobileViewport) ensureHistory().update(contextRef.current);
  }, [
    context.view,
    context.notebookId,
    context.query,
    context.noteId,
    context.searchOrigin,
    context.tasksOpen,
    context.kanbanOpen,
    context.workbenchOpen,
    context.memosOpen,
    isMobileViewport,
    ensureHistory,
  ]);
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const entry = historyRef.current?.restore(event.state);
      if (!entry) return;
      restoreRef.current(entry.context, entry.page);
      setHistoryRestored(true);
      historyRestoredRef.current = true;
      setMobilePage(entry.page);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const openMobileList = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      const pushed = ensureHistory().open("list", { ...contextRef.current, ...next });
      if (pushed) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
      }
      setMobilePage("list");
    },
    [ensureHistory],
  );
  const openMobileNote = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      const pushed = ensureHistory().open("editor", { ...contextRef.current, ...next });
      if (pushed) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
      }
      setMobilePage("editor");
    },
    [ensureHistory],
  );
  const openMobileWorkbench = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      const pushed = ensureHistory().open("home", {
        ...contextRef.current,
        ...next,
        workbenchOpen: true,
      });
      if (pushed) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
      }
      setMobilePage("home");
    },
    [ensureHistory],
  );
  const openMobileTasks = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      const pushed = ensureHistory().open("tasks", { ...contextRef.current, ...next });
      if (pushed) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
      }
      setMobilePage("tasks");
    },
    [ensureHistory],
  );
  const openMobileKanban = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      const pushed = ensureHistory().open("kanban", { ...contextRef.current, ...next });
      if (pushed) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
      }
      setMobilePage("kanban");
    },
    [ensureHistory],
  );
  const openMobileMemos = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      const pushed = ensureHistory().open("memos", { ...contextRef.current, ...next });
      if (pushed) {
        setHistoryRestored(false);
        historyRestoredRef.current = false;
      }
      setMobilePage("memos");
    },
    [ensureHistory],
  );
  const backMobilePage = useCallback(() => {
    if (enabledRef.current) ensureHistory().back();
  }, [ensureHistory]);
  const openMobileHome = useCallback(() => {
    if (enabledRef.current) ensureHistory().home();
  }, [ensureHistory]);
  return {
    isMobileViewport,
    mobilePage,
    historyRestored,
    openMobileList,
    openMobileNote,
    openMobileWorkbench,
    openMobileTasks,
    openMobileKanban,
    openMobileMemos,
    backMobilePage,
    openMobileHome,
  };
}
