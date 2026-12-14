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

export function useMobileNavigation(
  context: MobileListContext,
  onRestore: (context: MobileListContext, page: MobilePage) => void,
) {
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => window.matchMedia(MOBILE_VIEWPORT).matches,
  );
  const [mobilePage, setMobilePage] = useState<MobilePage>("home");
  const historyRef = useRef<MobileNavigationHistory | null>(null);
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
      if (media.matches && !historyRef.current) {
        const navigation = ensureHistory();
        if (contextRef.current.kanbanOpen) navigation.open("kanban", contextRef.current);
        else if (contextRef.current.tasksOpen) navigation.open("tasks", contextRef.current);
        else if (contextRef.current.memosOpen) navigation.open("memos", contextRef.current);
        else if (!contextRef.current.workbenchOpen && contextRef.current.noteId)
          navigation.open("editor", contextRef.current);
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
      setMobilePage(entry.page);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const openMobileList = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      ensureHistory().open("list", { ...contextRef.current, ...next });
      setMobilePage("list");
    },
    [ensureHistory],
  );
  const openMobileNote = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      ensureHistory().open("editor", { ...contextRef.current, ...next });
      setMobilePage("editor");
    },
    [ensureHistory],
  );
  const openMobileWorkbench = useCallback(
    (next?: Partial<MobileListContext>) => {
      if (!enabledRef.current) return;
      ensureHistory().open("home", {
        ...contextRef.current,
        ...next,
        workbenchOpen: true,
      });
      setMobilePage("home");
    },
    [ensureHistory],
  );
  const openMobileTasks = useCallback(
    (next?: Partial<MobileListContext>) => {
      ensureHistory().open("tasks", { ...contextRef.current, ...next });
      setMobilePage("tasks");
    },
    [ensureHistory],
  );
  const openMobileKanban = useCallback(
    (next?: Partial<MobileListContext>) => {
      ensureHistory().open("kanban", { ...contextRef.current, ...next });
      setMobilePage("kanban");
    },
    [ensureHistory],
  );
  const openMobileMemos = useCallback(
    (next?: Partial<MobileListContext>) => {
      ensureHistory().open("memos", { ...contextRef.current, ...next });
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
