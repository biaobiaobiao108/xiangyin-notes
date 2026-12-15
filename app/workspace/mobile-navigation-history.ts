import type { NoteView } from "../../shared/types";

export type MobilePage = "home" | "list" | "editor" | "tasks" | "kanban" | "memos";

export type MobileListContext = {
  view: NoteView;
  notebookId?: string;
  query: string;
  noteId: string | null;
  searchOrigin: { view: NoteView; notebookId?: string } | null;
  tasksOpen?: boolean;
  kanbanOpen?: boolean;
  workbenchOpen?: boolean;
  memosOpen?: boolean;
};
type NavigationEntry = {
  session: string;
  page: MobilePage;
  depth: number;
  context: MobileListContext;
};
const ENTRY_KEY = "xiangyingMobile";

function readEntry(state: unknown): NavigationEntry | null {
  const entry =
    state && typeof state === "object"
      ? ((state as Record<string, unknown>)[ENTRY_KEY] as NavigationEntry | undefined)
      : undefined;
  if (
    !entry ||
    typeof entry.session !== "string" ||
    !entry.session ||
    !["home", "list", "editor", "tasks", "kanban", "memos"].includes(entry.page) ||
    !Number.isSafeInteger(entry.depth) ||
    entry.depth < 0 ||
    !entry.context ||
    typeof entry.context !== "object"
  )
    return null;
  return entry;
}

/** Keep React Router's history fields intact; entries contain metadata, never note bodies. */
export class MobileNavigationHistory {
  private entry: NavigationEntry;
  constructor(
    private history: Pick<History, "state" | "pushState" | "replaceState" | "go">,
    context: MobileListContext,
    private session: string,
  ) {
    // Reload starts at home, but older entries still share this history's base.
    // Retain its session and depth so back/forward and home remain reachable.
    const previous = readEntry(history.state);
    if (previous) this.session = previous.session;
    if (!previous && context.workbenchOpen) {
      this.entry = {
        session: this.session,
        page: "home",
        depth: 0,
        context: { ...context, workbenchOpen: false },
      };
      this.write(false);
      this.entry = { session: this.session, page: "home", depth: 1, context };
      this.write(true);
      return;
    }
    this.entry = { session: this.session, page: "home", depth: previous?.depth ?? 0, context };
    this.write(false);
  }
  get page() {
    return this.entry.page;
  }
  private write(push: boolean) {
    const state = { ...this.history.state, [ENTRY_KEY]: this.entry };
    if (push) this.history.pushState(state, "");
    else this.history.replaceState(state, "");
  }
  update(context: MobileListContext) {
    this.entry = { ...this.entry, context };
    this.write(false);
  }
  open(page: MobilePage, context: MobileListContext) {
    const sameHomeView =
      page === "home" &&
      this.entry.page === "home" &&
      Boolean(this.entry.context.workbenchOpen) === Boolean(context.workbenchOpen);
    if (this.entry.page === page && (page !== "home" || sameHomeView)) {
      this.update(context);
      return false;
    }
    // Direct links and home compose still have a real list entry to return to.
    if (page === "editor" && this.entry.page === "home" && !this.entry.context.workbenchOpen)
      this.open("list", context);
    this.entry = { session: this.session, page, depth: this.entry.depth + 1, context };
    this.write(true);
    return true;
  }
  back() {
    if (this.entry.depth > 0) this.history.go(-1);
  }
  home() {
    if (this.entry.depth > 0) this.history.go(-this.entry.depth);
  }
  restore(state: unknown): NavigationEntry | null {
    const entry = readEntry(state);
    if (!entry || entry.session !== this.session) return null;
    this.entry = entry;
    return entry;
  }
}
