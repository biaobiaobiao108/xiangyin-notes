import { useReadingHistory } from "./reading-history";
import { Workbench } from "./workbench";
import type { SemanticSearchNotice } from "./helpers";
import {
  useRef,
  lazy,
  Suspense,
  useCallback,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import type { CommandId } from "../command-options";
import type { NoteSummary } from "../../shared/types";
import { dispatchKeyboardContextMenu } from "../context-menu";
import { MemoWorkspaceProvider } from "../memos/memo-workspace";
import type { ThemePreference } from "../theme";
import type { NoteSaveQueuePort } from "../services/note-save-model";
import { shouldShowCardsGrid, viewLabel } from "./helpers";
import { MobileBottomBar } from "./panels/mobile-panels";
import { NoteCardGridPanel } from "./note-card-grid";
import { NoteListPanel } from "./panels/note-list-panel";
import { Sidebar } from "./sidebar";
import { useNotices } from "./use-notices";
import { useTrashActions } from "./actions/use-trash-actions";
import { useWorkspaceCollectionActions } from "./actions/use-workspace-collection-actions";
import { useWorkspaceCollectionState } from "./notes/use-workspace-collection-state";
import { useWorkspaceCommands } from "./commands/use-workspace-commands";
import { useWorkspaceDialogs } from "./use-workspace-dialogs";
import { useWorkspaceEditorState } from "./use-workspace-editor-state";
import type { RegisterTaskToggle } from "../../shared/types";
import { useWorkspaceEditorDrafts } from "./drafts/use-workspace-editor-drafts";
import { useWorkspaceExport } from "./actions/use-workspace-export";
import { useWorkspaceLifecycle } from "./use-workspace-lifecycle";
import { useWorkspaceKanbanData } from "./panels/use-workspace-kanban-data";
import { useMobileNavigation } from "./use-mobile-navigation";
import { useWorkspaceNavigation } from "./commands/use-workspace-navigation";
import { useWorkspaceNoteCreation } from "./notes/use-workspace-note-creation";
import { useWorkspaceNoteSync } from "./notes/use-workspace-note-sync";
import { useWorkspaceNotebookData } from "./use-workspace-notebook-data";
import { useWorkspaceNotebookEditor } from "./use-workspace-notebook-editor";
import { useWorkspacePanels } from "./panels/use-workspace-panels";
import { useWorkspacePreferences } from "./use-workspace-preferences";
import { useWorkspaceSearch } from "./commands/use-workspace-search";
import { useWorkspaceSearchState } from "./commands/use-workspace-search-state";
import { useWorkspaceSplit } from "./split/use-workspace-split";
import { useWorkspaceSplitState } from "./split/use-workspace-split-state";
import { useWorkspaceTaskActions } from "./actions/use-workspace-task-actions";
import { useWorkspaceTaskData } from "./panels/use-workspace-task-data";
import { useWorkspaceUiActions } from "./actions/use-workspace-ui-actions";
import { useWorkspaceWikiLinks } from "./actions/use-workspace-wiki-links";
import { WorkspaceCollections } from "./panels/workspace-collections";
import { WorkspaceDialogs } from "./workspace-dialogs";
import { WorkspaceEditorArea } from "../workspace-editor-area";

type NoteListState = {
  visibleNotes: NoteSummary[];
  semanticNotice: SemanticSearchNotice | null;
  semanticConfigError: boolean;
  status: "loading" | "ready" | "error";
  total: number;
  hasMore: boolean;
  loadMore: () => void;
  loadMoreError: string | null;
  isLoadingMore: boolean;
  reload: () => void;
  scope: string;
  transitionToken: number;
};

export type WorkspaceLayoutInput = {
  currentUserKey: string;
  handleUnauthorized: () => void;
  mobile: ReturnType<typeof useMobileNavigation>;
  themePreference: ThemePreference;
  collection: ReturnType<typeof useWorkspaceCollectionState>;
  taskData: ReturnType<typeof useWorkspaceTaskData>;
  kanbanData: ReturnType<typeof useWorkspaceKanbanData>;
  editorState: ReturnType<typeof useWorkspaceEditorState>;
  editorDrafts: ReturnType<typeof useWorkspaceEditorDrafts>;
  registerTaskToggle: RegisterTaskToggle;
  splitState: ReturnType<typeof useWorkspaceSplitState>;
  notebookData: ReturnType<typeof useWorkspaceNotebookData>;
  notices: ReturnType<typeof useNotices>;
  lifecycle: ReturnType<typeof useWorkspaceLifecycle>;
  noteList: NoteListState;
  noteCreation: ReturnType<typeof useWorkspaceNoteCreation>;
  notebookEditor: ReturnType<typeof useWorkspaceNotebookEditor>;
  noteSync: ReturnType<typeof useWorkspaceNoteSync>;
  trashActions: ReturnType<typeof useTrashActions>;
  collectionActions: ReturnType<typeof useWorkspaceCollectionActions>;
  splitActions: ReturnType<typeof useWorkspaceSplit>;
  navigation: Pick<
    ReturnType<typeof useWorkspaceNavigation>,
    | "selectView"
    | "openTasks"
    | "openKanban"
    | "openWorkbench"
    | "openWorkbenchNote"
    | "openMemos"
    | "openKanbanNote"
    | "selectNotebook"
    | "handleQueryDraftChange"
    | "submitQuery"
  >;
  commands: Pick<
    ReturnType<typeof useWorkspaceCommands>,
    "logout" | "command" | "openReplaceInCurrentNote"
  >;
  searchActions: Pick<
    ReturnType<typeof useWorkspaceSearch>,
    | "closeCommandMenu"
    | "handleSearchInCurrentNote"
    | "handleSearchGlobal"
    | "handleClearInNoteSearch"
    | "locateSearchResult"
  >;
  wikiActions: Pick<
    ReturnType<typeof useWorkspaceWikiLinks>,
    "handleNavigateWikiLinkPrimary" | "handleNavigateWikiLinkSplit" | "handleCreateAndLinkNote"
  >;
  taskActions: Pick<
    ReturnType<typeof useWorkspaceTaskActions>,
    "selectTask" | "handleToggleTask" | "handleTaskNavigationMissing"
  >;
  uiActions: ReturnType<typeof useWorkspaceUiActions>;
  saveQueue: Pick<NoteSaveQueuePort, "saveState" | "saveNoteNow">;
  exportState: ReturnType<typeof useWorkspaceExport>;
  dialogs: ReturnType<typeof useWorkspaceDialogs>;
  workspaceMenu: ReactNode;
  onNoteChange: (noteId: string, patch: { title?: string; contentMarkdown?: string }) => void;
  kanbanReturnRef: MutableRefObject<boolean>;
  editorRegionRef: RefObject<HTMLElement | null>;
  cardGridScrollPositionRef: MutableRefObject<Map<string, number>>;
  splitMarkdownReaderRef: MutableRefObject<((noteId: string) => string | null) | null>;
  splitMarkdownDirtyNoteRef: MutableRefObject<string | null>;
  trashOperationsRef: MutableRefObject<Set<string>>;
};

const LazyQuickMemoDialog = lazy(() => import("../memos/quick-memo-dialog"));

export function WorkspaceLayout({
  currentUserKey,
  handleUnauthorized,
  mobile,
  themePreference,
  collection,
  taskData,
  kanbanData,
  editorState,
  editorDrafts,
  registerTaskToggle,
  splitState,
  notebookData,
  notices,
  lifecycle,
  noteList,
  noteCreation,
  notebookEditor,
  noteSync,
  trashActions,
  collectionActions,
  splitActions,
  navigation,
  commands,
  searchActions,
  wikiActions,
  taskActions,
  uiActions,
  saveQueue,
  exportState,
  dialogs,
  workspaceMenu,
  onNoteChange,
  kanbanReturnRef,
  editorRegionRef,
  cardGridScrollPositionRef,
  splitMarkdownReaderRef,
  splitMarkdownDirtyNoteRef,
  trashOperationsRef,
}: WorkspaceLayoutInput) {
  const [quickMemo, setQuickMemo] = useState<{ trigger: HTMLButtonElement | null } | null>(null);
  const openQuickMemo = useCallback(
    (trigger: HTMLButtonElement | null = null) => setQuickMemo({ trigger }),
    [],
  );
  const closeQuickMemo = useCallback(() => setQuickMemo(null), []);
  const searchState = useWorkspaceSearchState();
  const handleCommand = useCallback(
    (id: CommandId) => {
      if (id === "semantic-search") {
        collection.setSearchMode("semantic");
        if (collection.view === "trash") navigation.selectView("all");
        mobile.openMobileList();
        requestAnimationFrame(() => searchState.searchRef.current?.focus());
      } else if (id === "new-memo") openQuickMemo();
      else commands.command(id);
    },
    [commands, openQuickMemo, collection, navigation, mobile, searchState],
  );
  const panels = useWorkspacePanels();
  const preferences = useWorkspacePreferences();
  const { isMobileViewport, mobilePage } = mobile;
  const { tasksOpen, kanbanOpen, memosOpen, memoRefreshToken, cardEditingNoteId } = panels;
  const { sidebarCollapsed, toggleSidebar, focusMode, typewriterMode, viewLayout } = preferences;
  const { commandOpen, commandInitialQuery, inNoteSearchQuery, resultSearch, replaceRequest } =
    searchState;
  const {
    view,
    notebookId,
    query,
    queryDraft,
    notes,
    selectedNoteIds,
    listTransitionToken,
    listScope,
  } = collection;
  const {
    selectedId,
    outlineOpen,
    outlineItems,
    activeOutlineId,
    renderedNote,
    renderedNoteContent,
    isNoteLoading,
    editorFocusNoteId,
    handleEditorFocus,
  } = editorState;
  const {
    taskStatus,
    taskNotebookId,
    currentTaskSnapshot,
    tasks,
    tasksLoading,
    tasksError,
    tasksMoreLoading,
    tasksMoreError,
    busyTasks,
  } = taskData;
  const {
    splitNoteId,
    splitSelectedNote,
    splitSelectedRef,
    autoReadingMode,
    toggleAutoReadingMode,
    exitAutoReadingMode,
    splitSaveState,
    splitIsNoteLoading,
    splitNoteReloadToken,
    activePane,
    splitRatio,
    splitOutlineItems,
    splitActiveOutlineId,
    splitEditorFocusNoteId,
    handleSplitEditorFocus,
    splitPickerOpen,
  } = splitState;
  const { notebooks, reorderingNotebooks, handleReorderNotebooks } = notebookData;
  const { notice, dismiss, setPaused } = notices;
  const { isOffline, pwaState } = lifecycle;
  const { registerEditorMarkdownReader, registerEditorMarkdownDirty } = editorDrafts;
  const { mobileEditorVisitedRef } = panels;
  const currentNotebook = notebookId
    ? notebooks.find((notebook) => notebook.id === notebookId)
    : undefined;
  const splitRenderedNote =
    splitSelectedNote && splitSelectedRef.current?.id === splitSelectedNote.id
      ? splitSelectedNote
      : (splitSelectedRef.current ?? splitSelectedNote);
  const splitRenderedNoteContent =
    splitRenderedNote && splitSelectedRef.current?.id === splitRenderedNote.id
      ? splitSelectedRef.current.contentMarkdown
      : (splitRenderedNote?.contentMarkdown ?? "");
  const commandNoteReady = Boolean(
    (!isMobileViewport || mobilePage === "editor") &&
    renderedNote &&
    editorState.selectedRef.current?.id === renderedNote.id &&
    !isNoteLoading,
  );
  const isCardsLayout = !isMobileViewport && viewLayout === "cards";
  const scroll = useRef(0);
  const [deskDate, setDeskDate] = useState<string | null>(null);
  const [deskYear, setDeskYear] = useState<number | null>(null);
  const home = panels.workbenchOpen && (!isMobileViewport || mobilePage === "home");
  const showCardsGrid = shouldShowCardsGrid({
    home,
    tasksOpen,
    kanbanOpen,
    memosOpen,
    isCardsLayout,
    cardEditingNoteId,
  });
  const editorContentInert = isMobileViewport && mobilePage !== "editor";
  if (mobilePage === "editor") mobileEditorVisitedRef.current = true;
  const mountEditor = !isMobileViewport || mobileEditorVisitedRef.current;
  // 主副栏同 ID 时不渲染第二个编辑器；状态转换另行拦截，此处是最后防线。
  const isSplitEditor = Boolean(splitNoteId && splitNoteId !== selectedId && !isMobileViewport);
  const [recent, setRecent] = useState(false);
  const reading =
    isSplitEditor && activePane === "secondary"
      ? splitRenderedNote
      : commandNoteReady && renderedNote?.id === selectedId
        ? renderedNote
        : null;
  useReadingHistory(
    currentUserKey,
    !home &&
      !showCardsGrid &&
      !memosOpen &&
      !editorContentInert &&
      (!kanbanOpen || isMobileViewport) &&
      reading &&
      !reading.deletedAt
      ? reading.id
      : null,
  );
  const mobileBackLabel = kanbanReturnRef.current
    ? "看板"
    : !isSplitEditor && tasksOpen
      ? "任务"
      : query
        ? "搜索结果"
        : (currentNotebook?.name ?? viewLabel(view));

  return (
    <MemoWorkspaceProvider
      active={memosOpen}
      userKey={currentUserKey}
      externalRevision={memoRefreshToken}
      onUnauthorized={handleUnauthorized}
    >
      <div
        onContextMenu={uiActions.handleWorkspaceContextMenu}
        onKeyDown={(event) =>
          dispatchKeyboardContextMenu(
            event,
            "dialog, input, textarea, [contenteditable='true'], .editor-panel",
          )
        }
        data-mobile-page={isMobileViewport ? mobilePage : undefined}
        data-mobile-history-restore={isMobileViewport && mobile.historyRestored ? "" : undefined}
        className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${focusMode || autoReadingMode ? "is-focus-mode" : ""} ${autoReadingMode ? "is-auto-reading-mode" : ""} ${isCardsLayout ? "layout-cards" : ""} ${tasksOpen ? "is-tasks-open" : ""} ${kanbanOpen ? "is-kanban-open" : ""} ${memosOpen ? "is-memos-open" : ""}`}
      >
        {!isMobileViewport && (
          <Sidebar
            onReorderNotebooks={handleReorderNotebooks}
            reorderingNotebooks={reorderingNotebooks}
            view={view}
            setView={navigation.selectView}
            notebooks={notebooks}
            notebookId={notebookId}
            setNotebookId={navigation.selectNotebook}
            query={queryDraft}
            setQuery={navigation.handleQueryDraftChange}
            onSubmitQuery={navigation.submitQuery}
            searchMode={view === "trash" ? "keyword" : collection.searchMode}
            onToggleSearchMode={() => {
              if (view === "trash") navigation.selectView("all");
              collection.setSearchMode(
                view === "trash" || collection.searchMode === "keyword" ? "semantic" : "keyword",
              );
            }}
            searchRef={searchState.searchRef}
            onNewInboxNote={uiActions.handleNewInboxNote}
            onNewMemo={openQuickMemo}
            creatingNote={noteCreation.creatingNote}
            onCreateNotebook={uiActions.handleCreateNotebook}
            collapsed={sidebarCollapsed}
            onCollapse={toggleSidebar}
            onMoveNotesToNotebook={collectionActions.handleMoveNotesToNotebook}
            onTrashNotes={collectionActions.handleTrashNotes}
            workbenchActive={home}
            onWorkbench={navigation.openWorkbench}
            tasksActive={tasksOpen}
            onOpenTasks={navigation.openTasks}
            memoActive={memosOpen}
            onOpenMemo={navigation.openMemos}
            kanbanActive={kanbanOpen}
            onOpenKanban={navigation.openKanban}
          />
        )}
        {home && (
          <Workbench
            recent={recent}
            setRecent={setRecent}
            scroll={scroll}
            user={currentUserKey}
            mobile={isMobileViewport}
            library={() =>
              isMobileViewport ? mobile.openMobileHome() : panels.setWorkbenchOpen(false)
            }
            create={uiActions.handleNewInboxNote}
            creating={noteCreation.creatingNote}
            quick={openQuickMemo}
            note={navigation.openWorkbenchNote}
            view={navigation.selectView}
            memos={navigation.openMemos}
            date={deskDate}
            year={deskYear}
            setDate={setDeskDate}
            setYear={setDeskYear}
            tasks={navigation.openTasks}
            select={(task) => {
              panels.setWorkbenchOpen(false);
              taskActions.selectTask(task);
            }}
            toggle={taskActions.handleToggleTask}
          />
        )}
        {(!home || isMobileViewport) && (
          <WorkspaceCollections
            onWorkbench={navigation.openWorkbench}
            isMobileViewport={isMobileViewport}
            mobilePage={mobilePage}
            workbenchOpen={home}
            memosOpen={memosOpen}
            quickMemoOpen={quickMemo !== null}
            tasksOpen={tasksOpen}
            kanbanOpen={kanbanOpen}
            view={view}
            notebooks={notebooks}
            notebookId={notebookId}
            reorderingNotebooks={reorderingNotebooks}
            notes={notes}
            tasks={tasks}
            tasksTotal={currentTaskSnapshot?.total ?? 0}
            hasMoreTasks={currentTaskSnapshot !== null && currentTaskSnapshot.nextCursor !== null}
            tasksMoreLoading={tasksMoreLoading}
            tasksMoreError={tasksMoreError}
            taskNotebookId={taskNotebookId}
            taskStatus={taskStatus}
            tasksLoading={tasksLoading}
            busyTasks={busyTasks}
            tasksError={tasksError}
            kanbanColumns={kanbanData.kanbanColumns}
            kanbanLoading={kanbanData.kanbanLoading}
            onReorderNotebooks={handleReorderNotebooks}
            onSelectView={navigation.selectView}
            onSelectNotebook={navigation.selectNotebook}
            onCreateNotebook={uiActions.handleCreateNotebook}
            onEditNotebook={uiActions.handleEditNotebook}
            onDeleteNotebook={uiActions.handleDeleteNotebook}
            onLogout={commands.logout}
            onOpenTasks={navigation.openTasks}
            onOpenMemos={navigation.openMemos}
            onOpenKanban={navigation.openKanban}
            onBackMobilePage={mobile.backMobilePage}
            onMemoConverted={uiActions.handleMemoConverted}
            onRetryTasks={uiActions.handleRetryTasks}
            onTaskNotebookChange={taskData.setTaskNotebookId}
            onTaskStatusChange={taskData.setTaskStatus}
            onSelectTask={taskActions.selectTask}
            onToggleTask={taskActions.handleToggleTask}
            onLoadMoreTasks={taskData.loadMoreTasks}
            onOpenKanbanNote={navigation.openKanbanNote}
            onCreateKanbanNote={kanbanData.handleCreateNoteInColumn}
            onAddExistingKanbanNote={kanbanData.handleAddExistingNote}
            onMoveKanbanCard={kanbanData.handleMoveCard}
            onTrashKanbanCard={kanbanData.handleTrashCard}
            onLoadMoreKanbanColumn={kanbanData.loadMoreKanbanColumn}
            onToggleFavoriteKanbanCard={kanbanData.handleToggleFavoriteCard}
          />
        )}
        {!home && !tasksOpen && !kanbanOpen && !memosOpen && !isCardsLayout && (
          <NoteListPanel
            notes={noteList.visibleNotes}
            listStatus={noteList.status}
            onRetryList={noteList.reload}
            total={noteList.status === "ready" ? noteList.total : 0}
            hasMore={noteList.status === "ready" && noteList.hasMore}
            selectedId={selectedId}
            selectedIds={selectedNoteIds}
            onSelect={uiActions.handleSelectListNote}
            onToggleFavoriteNote={collectionActions.handleToggleFavoriteNote}
            onDeleteSelected={trashActions.deleteSelectedNotes}
            onNoteSwipeAction={trashActions.handleNoteSwipeAction}
            view={view}
            query={query}
            semanticSearch={collection.searchMode === "semantic" && view !== "trash"}
            semanticNotice={noteList.semanticNotice}
            semanticConfigError={noteList.semanticConfigError}
            onSwitchToKeywordSearch={() => collection.setSearchMode("keyword")}
            currentNotebookName={currentNotebook?.name}
            onEmptyTrash={view === "trash" ? trashActions.emptyTrash : undefined}
            trashBusy={collection.pendingTrashCount > 0 || collection.emptyingTrash}
            onNewNote={currentNotebook ? uiActions.handleNewNote : undefined}
            creatingNote={noteCreation.creatingNote}
            onClearQuery={uiActions.handleClearQuery}
            isMobileViewport={isMobileViewport}
            onOpenSidebar={uiActions.handleOpenSidebar}
            transitionToken={listTransitionToken}
            outlineOpen={!isMobileViewport && outlineOpen}
            outlineItems={
              activePane === "secondary" && splitNoteId ? splitOutlineItems : outlineItems
            }
            activeOutlineId={
              activePane === "secondary" && splitNoteId ? splitActiveOutlineId : activeOutlineId
            }
            onScrollToOutlineItem={
              activePane === "secondary" && splitNoteId
                ? uiActions.handleScrollToSplitOutlineItem
                : uiActions.handleScrollToOutlineItem
            }
            onCloseOutline={editorState.closeOutlineAndRestoreFocus}
            onLoadMore={noteList.loadMore}
            isLoadingMore={noteList.isLoadingMore}
            loadMoreError={noteList.loadMoreError}
            virtualizationScope={listScope}
            onFocusEditor={uiActions.handleFocusSelectedEditor}
            inert={isMobileViewport && mobilePage !== "list"}
          />
        )}
        {showCardsGrid && (
          <NoteCardGridPanel
            notes={noteList.visibleNotes}
            listStatus={noteList.status}
            onRetryList={noteList.reload}
            total={noteList.status === "ready" ? noteList.total : 0}
            hasMore={noteList.status === "ready" && noteList.hasMore}
            isMobileViewport={isMobileViewport}
            selectedIds={selectedNoteIds}
            onOpenNote={uiActions.handleOpenCardNote}
            onToggleSelectNote={uiActions.handleToggleCardSelection}
            onDeleteSelected={trashActions.deleteSelectedNotes}
            view={view}
            query={query}
            semanticSearch={collection.searchMode === "semantic" && view !== "trash"}
            semanticNotice={noteList.semanticNotice}
            semanticConfigError={noteList.semanticConfigError}
            onSwitchToKeywordSearch={() => collection.setSearchMode("keyword")}
            onClearQuery={uiActions.handleClearQuery}
            notebooks={notebooks}
            onToggleFavoriteNote={collectionActions.handleToggleFavoriteNote}
            onEmptyTrash={view === "trash" ? trashActions.emptyTrash : undefined}
            trashBusy={collection.pendingTrashCount > 0 || collection.emptyingTrash}
            transitionToken={listTransitionToken}
            onOpenSidebar={uiActions.handleOpenSidebar}
            onLoadMore={noteList.loadMore}
            isLoadingMore={noteList.isLoadingMore}
            loadMoreError={noteList.loadMoreError}
            scrollScope={listScope}
            initialScrollTop={cardGridScrollPositionRef.current.get(listScope) ?? 0}
            onScrollPositionChange={uiActions.handleCardGridScrollPositionChange}
            inert={isMobileViewport && mobilePage !== "list"}
          />
        )}
        {!home &&
          !memosOpen &&
          (!showCardsGrid || isMobileViewport) &&
          (!kanbanOpen || (isMobileViewport && mobilePage === "editor")) && (
            <WorkspaceEditorArea
              editorRegionRef={editorRegionRef}
              editorContentInert={editorContentInert}
              mountEditor={mountEditor}
              renderedNote={renderedNote}
              renderedNoteContent={renderedNoteContent}
              splitRenderedNote={splitRenderedNote}
              splitRenderedNoteContent={splitRenderedNoteContent}
              isMobileViewport={isMobileViewport}
              isSplitEditor={isSplitEditor}
              splitRatio={splitRatio}
              setSplitRatio={splitState.setSplitRatio}
              activePane={activePane}
              setActivePane={splitState.setActivePane}
              notes={notes}
              handleNavigateWikiLinkPrimary={wikiActions.handleNavigateWikiLinkPrimary}
              handleNavigateWikiLinkSplit={wikiActions.handleNavigateWikiLinkSplit}
              handleCreateAndLinkNote={wikiActions.handleCreateAndLinkNote}
              selectNote={editorState.selectNote}
              openInSplit={splitActions.openInSplit}
              resultSearch={resultSearch}
              inNoteSearchQuery={inNoteSearchQuery}
              replaceRequest={replaceRequest}
              handleReplaceRequestHandled={searchState.handleReplaceRequestHandled}
              taskNavigation={taskData.taskNavigation}
              handleTaskNavigationMissing={taskActions.handleTaskNavigationMissing}
              handleClearInNoteSearch={searchActions.handleClearInNoteSearch}
              registerEditorMarkdownReader={registerEditorMarkdownReader}
              registerEditorMarkdownDirty={registerEditorMarkdownDirty}
              splitMarkdownReaderRef={splitMarkdownReaderRef}
              splitMarkdownDirtyNoteRef={splitMarkdownDirtyNoteRef}
              saveState={saveQueue.saveState}
              splitSaveState={splitSaveState}
              isNoteLoading={isNoteLoading}
              splitIsNoteLoading={splitIsNoteLoading}
              creatingNote={noteCreation.creatingNote}
              registerTaskToggle={registerTaskToggle}
              emptyingTrash={collection.emptyingTrash}
              pendingTrashCount={collection.pendingTrashCount}
              trashOperationsRef={trashOperationsRef}
              noteReloadToken={editorState.noteReloadToken}
              splitNoteReloadToken={splitNoteReloadToken}
              editorFocusNoteId={editorFocusNoteId}
              splitEditorFocusNoteId={splitEditorFocusNoteId}
              commandOpen={commandOpen}
              handleEditorFocus={handleEditorFocus}
              handleSplitEditorFocus={handleSplitEditorFocus}
              onNoteChange={onNoteChange}
              onSplitNoteChange={splitActions.onSplitNoteChange}
              requestDraftRecovery={collectionActions.requestDraftRecovery}
              saveNoteNow={saveQueue.saveNoteNow}
              requestConflictReload={noteSync.requestConflictReload}
              requestSplitConflictReload={splitActions.requestSplitConflictReload}
              handleExportImage={exportState.handleExportImage}
              toggleFavorite={collectionActions.toggleFavorite}
              handleToggleFavoriteNote={collectionActions.handleToggleFavoriteNote}
              moveToTrash={trashActions.moveToTrash}
              restoreFromTrash={trashActions.restoreFromTrash}
              permanentDeleteNote={trashActions.permanentDeleteNote}
              handleSplitMoveToTrash={uiActions.handleSplitMoveToTrash}
              handleSplitRestore={uiActions.handleSplitRestore}
              handleSplitPermanentDelete={uiActions.handleSplitPermanentDelete}
              handleOpenList={uiActions.handleOpenList}
              mobileBackLabel={mobileBackLabel}
              onBackToKanban={kanbanReturnRef.current ? uiActions.handleBackToKanban : undefined}
              onBackToCards={
                !kanbanReturnRef.current && isCardsLayout && !tasksOpen
                  ? uiActions.handleBackToCards
                  : undefined
              }
              handleUploadImage={uiActions.handleUploadImage}
              deferredImages={uiActions.deferredImages}
              onDeferImage={uiActions.onDeferImage}
              onBackgroundImageError={uiActions.onBackgroundImageError}
              insertDeferredImages={uiActions.insertDeferredImages}
              focusMode={focusMode}
              autoReadingMode={autoReadingMode}
              toggleAutoReadingMode={toggleAutoReadingMode}
              exitAutoReadingMode={exitAutoReadingMode}
              typewriterMode={typewriterMode}
              outlineOpen={outlineOpen}
              outlineItems={outlineItems}
              activeOutlineId={activeOutlineId}
              splitOutlineItems={splitOutlineItems}
              splitActiveOutlineId={splitActiveOutlineId}
              toggleOutline={editorState.toggleOutline}
              closeOutline={editorState.closeOutline}
              dismissOutline={editorState.closeOutlineAndRestoreFocus}
              handleOutlineItemsChange={editorState.handleOutlineItemsChange}
              handleOutlineActiveChange={editorState.handleOutlineActiveChange}
              handleOutlineNavigationReady={editorState.handleOutlineNavigationReady}
              handleSplitOutlineItemsChange={splitState.handleSplitOutlineItemsChange}
              handleSplitOutlineActiveChange={splitState.handleSplitOutlineActiveChange}
              handleSplitOutlineNavigationReady={splitState.handleSplitOutlineNavigationReady}
              handleToggleSplit={
                !isMobileViewport && viewLayout === "cards"
                  ? splitActions.handleToggleSplit
                  : undefined
              }
              closeSplit={splitActions.closeSplitAndRestoreFocus}
              view={view}
              handleNewNote={uiActions.handleNewNote}
              listTransitionToken={listTransitionToken}
            />
          )}
        {!home && isMobileViewport && mobilePage !== "editor" && mobilePage !== "memos" && (
          <MobileBottomBar
            query={queryDraft}
            setQuery={navigation.handleQueryDraftChange}
            onSubmitQuery={navigation.submitQuery}
            searchMode={view === "trash" ? "keyword" : collection.searchMode}
            onToggleSearchMode={() => {
              if (view === "trash") navigation.selectView("all");
              collection.setSearchMode(
                view === "trash" || collection.searchMode === "keyword" ? "semantic" : "keyword",
              );
            }}
            searchRef={searchState.searchRef}
            creatingNote={noteCreation.creatingNote}
            onNewNote={
              mobilePage === "home"
                ? uiActions.handleNewInboxNote
                : view === "trash"
                  ? undefined
                  : uiActions.handleNewNote
            }
          />
        )}
        {quickMemo && (
          <Suspense fallback={null}>
            <LazyQuickMemoDialog
              trigger={quickMemo.trigger}
              onClose={closeQuickMemo}
              onSaved={() => notices.notifyInfo("随记已保存")}
            />
          </Suspense>
        )}
        <WorkspaceDialogs
          isMobileViewport={isMobileViewport}
          commandOpen={commandOpen}
          commandInitialQuery={commandInitialQuery}
          commandNoteReady={commandNoteReady}
          renderedNote={renderedNote}
          notebooks={notebooks}
          focusMode={focusMode}
          autoReadingMode={autoReadingMode}
          splitNoteId={splitNoteId}
          typewriterMode={typewriterMode}
          viewLayout={viewLayout}
          pwaState={pwaState}
          themePreference={themePreference}
          imageExportSnapshot={exportState.imageExportSnapshot}
          editingNotebook={dialogs.editingNotebook}
          confirmRequest={dialogs.confirmRequest}
          splitPickerOpen={splitPickerOpen}
          notes={notes}
          selectedId={selectedId}
          notice={notice}
          offline={isOffline}
          workspaceMenu={workspaceMenu}
          onCloseCommandMenu={searchActions.closeCommandMenu}
          onCommand={handleCommand}
          onCreateNoteInNotebook={noteCreation.createNoteInNotebook}
          onMoveCurrentNoteToNotebook={uiActions.handleMoveCurrentNoteToNotebook}
          onSearchInCurrentNote={searchActions.handleSearchInCurrentNote}
          onReplaceInCurrentNote={commands.openReplaceInCurrentNote}
          onSearchGlobal={searchActions.handleSearchGlobal}
          onCloseImageExport={exportState.closeImageExport}
          onCloseNotebookDialog={uiActions.handleCloseNotebookDialog}
          onSaveNotebookDraft={notebookEditor.saveNotebookDraft}
          onSavedNotebook={notebookEditor.saveNotebook}
          onRequestDeleteNotebook={uiActions.handleRequestDeleteNotebook}
          onCloseConfirm={uiActions.handleCloseConfirm}
          onCloseSplitPicker={uiActions.handleCloseSplitPicker}
          onSelectSplitNote={(id) => {
            splitActions.handleSelectSplitNote(id);
            if (collection.searchMode === "semantic" && view !== "trash")
              searchActions.locateSearchResult(id);
          }}
          onDismissNotice={dismiss}
          onPauseNotice={setPaused}
        />
      </div>
    </MemoWorkspaceProvider>
  );
}
