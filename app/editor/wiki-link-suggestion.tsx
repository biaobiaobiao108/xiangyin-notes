import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { Extension, type Editor } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { ReactRenderer } from "@tiptap/react";
import Suggestion, { type SuggestionKeyDownProps, type SuggestionMatch } from "@tiptap/suggestion";
import { FilePlus2, FileText } from "lucide-react";
import type { NoteSummary } from "../../shared/types";
import { FloatingScrollbar } from "../floating-scrollbar";
import { suggestionPopupBounds, suggestionViewport } from "./suggestion-popup.helpers";

export function findWikiLinkSuggestionMatch(config: {
  $position: ResolvedPos;
  allowedPrefixes?: string[] | null;
  startOfLine?: boolean;
}): SuggestionMatch {
  const { allowedPrefixes, startOfLine, $position } = config;
  const prefix = startOfLine ? "^" : "";
  const regexp = new RegExp(`${prefix}(?:\\[\\[|【【)[^\\[\\]【】\\r\\n]*$`, "gm");
  const text = $position.nodeBefore?.isText && $position.nodeBefore.text;
  if (!text) return null;

  const textFrom = $position.pos - text.length;
  const match = Array.from(text.matchAll(regexp)).pop() as RegExpMatchArray | undefined;
  if (!match || match.input === undefined || match.index === undefined) return null;

  const matchPrefix = match.input.slice(Math.max(0, match.index - 1), match.index);
  const matchPrefixIsAllowed = new RegExp(`^[${allowedPrefixes?.join("") || ""}\0]?$`).test(
    matchPrefix,
  );
  if (allowedPrefixes !== null && allowedPrefixes !== undefined && !matchPrefixIsAllowed)
    return null;

  const from = textFrom + match.index;
  const to = from + match[0].length;

  if (from < $position.pos && to >= $position.pos) {
    const matchedText = match[0];
    const triggerLen = 2; // both "[[" and "【【" have length 2
    return {
      range: { from, to },
      query: matchedText.slice(triggerLen),
      text: matchedText,
    };
  }
  return null;
}

export type WikiLinkSuggestionItem = {
  id?: string;
  title: string;
  notebookName?: string;
  isCreate?: boolean;
};

export type WikiLinkTitleSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<{
  matches: Array<{ id: string; title: string; notebookName: string }>;
  exactMatch: boolean;
}>;

export type WikiLinkSuggestionListRef = {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
};

type WikiLinkSuggestionListProps = {
  items: WikiLinkSuggestionItem[];
  command: (item: WikiLinkSuggestionItem) => void;
  editor: Editor;
};

export const WikiLinkSuggestionList = forwardRef<
  WikiLinkSuggestionListRef,
  WikiLinkSuggestionListProps
>((props, ref) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const items = props.items;
  const listboxId = `wiki-link-suggestion-listbox-${useId().replaceAll(":", "")}`;
  const listRef = useRef<HTMLDivElement>(null);
  const lastMousePositionRef = useRef<{ x: number; y: number } | null>(null);
  const candidatePressRef = useRef<{
    pointerType: string;
    x: number;
    y: number;
    cancelled: boolean;
  } | null>(null);

  useEffect(() => {
    lastMousePositionRef.current = null;
    setSelectedIndex(0);
  }, [items]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const activeItem = list.querySelector<HTMLElement>(".wiki-link-item.is-selected");
    if (activeItem) {
      activeItem.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIndex]);

  const activeItemId = items[selectedIndex] ? `${listboxId}-option-${selectedIndex}` : undefined;
  useEffect(() => {
    const editorElement = props.editor?.view?.dom as HTMLElement | undefined;
    if (!editorElement || !items.length) return;
    const previousAttributes = {
      activeDescendant: editorElement.getAttribute("aria-activedescendant"),
      autocomplete: editorElement.getAttribute("aria-autocomplete"),
      controls: editorElement.getAttribute("aria-controls"),
      hasPopup: editorElement.getAttribute("aria-haspopup"),
    };
    if (activeItemId) editorElement.setAttribute("aria-activedescendant", activeItemId);
    else editorElement.removeAttribute("aria-activedescendant");
    editorElement.setAttribute("aria-autocomplete", "list");
    editorElement.setAttribute("aria-controls", listboxId);
    editorElement.setAttribute("aria-haspopup", "listbox");
    return () => {
      const restore = (attribute: string, value: string | null) => {
        if (value === null) editorElement.removeAttribute(attribute);
        else editorElement.setAttribute(attribute, value);
      };
      if (editorElement.getAttribute("aria-activedescendant") === activeItemId)
        restore("aria-activedescendant", previousAttributes.activeDescendant);
      if (editorElement.getAttribute("aria-autocomplete") === "list")
        restore("aria-autocomplete", previousAttributes.autocomplete);
      if (editorElement.getAttribute("aria-controls") === listboxId)
        restore("aria-controls", previousAttributes.controls);
      if (editorElement.getAttribute("aria-haspopup") === "listbox")
        restore("aria-haspopup", previousAttributes.hasPopup);
    };
  }, [activeItemId, items.length, listboxId, props.editor]);

  const isExecutingRef = useRef(false);

  useEffect(() => {
    isExecutingRef.current = false;
  }, [items]);

  const handleSelect = (item: WikiLinkSuggestionItem) => {
    if (isExecutingRef.current) return;
    isExecutingRef.current = true;
    props.command(item);
  };

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (!items.length) return false;
      if (event.isComposing || (event as KeyboardEvent).keyCode === 229) return false;

      if (event.key === "ArrowUp") {
        event.preventDefault();
        lastMousePositionRef.current = null;
        setSelectedIndex((current) => (current + items.length - 1) % items.length);
        return true;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        lastMousePositionRef.current = null;
        setSelectedIndex((current) => (current + 1) % items.length);
        return true;
      }

      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const selected = items[selectedIndex];
        if (selected) {
          handleSelect(selected);
        }
        return true;
      }

      return false;
    },
  }));

  const handleItemMouseMove = (index: number, event: React.MouseEvent) => {
    if (!lastMousePositionRef.current) {
      lastMousePositionRef.current = { x: event.clientX, y: event.clientY };
      return;
    }
    const deltaX = Math.abs(event.clientX - lastMousePositionRef.current.x);
    const deltaY = Math.abs(event.clientY - lastMousePositionRef.current.y);
    if (deltaX + deltaY >= 4) {
      lastMousePositionRef.current = { x: event.clientX, y: event.clientY };
      if (selectedIndex !== index) {
        setSelectedIndex(index);
      }
    }
  };

  if (!items.length) return null;

  return (
    <div
      id={listboxId}
      className="wiki-link-suggestion-dropdown"
      role="listbox"
      aria-label="双向链接推荐笔记"
      aria-activedescendant={activeItemId}
    >
      <div className="wiki-link-suggestion-header">
        <span>双向链接至笔记</span>
        <kbd>↵ 确认</kbd>
      </div>
      <div className="wiki-link-suggestion-list-shell">
        <div
          id={`${listboxId}-scroll-region`}
          className="wiki-link-suggestion-list floating-scrollbar-target"
          ref={listRef}
        >
          {items.map((item, index) => {
            const isSelected = index === selectedIndex;
            return (
              <button
                key={item.isCreate ? `create-${item.title}` : item.id}
                id={`${listboxId}-option-${index}`}
                type="button"
                className={`wiki-link-item ${isSelected ? "is-selected" : ""} ${item.isCreate ? "is-create" : ""}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  candidatePressRef.current = {
                    pointerType: e.pointerType,
                    x: e.clientX,
                    y: e.clientY,
                    cancelled: false,
                  };
                  // 鼠标保持编辑器选区；触屏起手必须允许原生滚动，抬手点击再确认。
                  if (e.pointerType === "mouse") {
                    e.preventDefault();
                    handleSelect(item);
                  }
                }}
                onPointerMove={(e) => {
                  const press = candidatePressRef.current;
                  if (
                    press &&
                    press.pointerType !== "mouse" &&
                    Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8
                  )
                    press.cancelled = true;
                }}
                onPointerCancel={() => {
                  if (candidatePressRef.current) candidatePressRef.current.cancelled = true;
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const press = candidatePressRef.current;
                  candidatePressRef.current = null;
                  if (!press || (press.pointerType !== "mouse" && !press.cancelled))
                    handleSelect(item);
                }}
                onMouseMove={(e) => {
                  if (
                    !candidatePressRef.current ||
                    candidatePressRef.current.pointerType === "mouse"
                  )
                    handleItemMouseMove(index, e);
                }}
                role="option"
                aria-selected={isSelected}
              >
                {item.isCreate ? (
                  <FilePlus2 className="wiki-link-item-icon" size={15} />
                ) : (
                  <FileText className="wiki-link-item-icon" size={15} />
                )}
                <span className="wiki-link-item-title">
                  {item.isCreate ? `新建笔记并链接为「${item.title}」` : item.title}
                </span>
                {item.notebookName && (
                  <span className="wiki-link-item-meta">{item.notebookName}</span>
                )}
              </button>
            );
          })}
        </div>
        <FloatingScrollbar
          scrollTargetRef={listRef}
          controlsId={`${listboxId}-scroll-region`}
          ariaLabel="双向链接推荐笔记滚动条"
          placement="right"
        />
      </div>
    </div>
  );
});

export type WikiLinkSuggestionOptions = {
  getNotes: () => NoteSummary[];
  searchTitles: WikiLinkTitleSearch;
  onCreateNote?: (title: string) => Promise<{ id: string; title: string } | null>;
};

export const WikiLinkSuggestionExtension = Extension.create<WikiLinkSuggestionOptions>({
  name: "wikiLinkSuggestion",

  addOptions() {
    return {
      getNotes: () => [],
      searchTitles: async () => ({ matches: [], exactMatch: false }),
      onCreateNote: undefined,
    };
  },

  addProseMirrorPlugins() {
    const getNotes = this.options.getNotes;
    const searchTitles = this.options.searchTitles;
    const onCreateNote = this.options.onCreateNote;
    let pendingCreation: typeof this.editor.state.doc | null = null;

    const imeEscapeGuard = new Plugin({
      props: {
        handleDOMEvents: {
          keydown: (_view, event) => {
            if (!(
              (event.isComposing || (event as KeyboardEvent).keyCode === 229) &&
              (event as KeyboardEvent).key === "Escape"
            ))
              return false;
            event.stopPropagation();
            return true;
          },
        },
      },
      view: (view) => {
        let refreshFrame: number | null = null;
        const refreshSuggestionAfterComposition = () => {
          if (refreshFrame !== null) window.cancelAnimationFrame(refreshFrame);
          refreshFrame = window.requestAnimationFrame(() => {
            refreshFrame = null;
            if (view.isDestroyed) return;
            view.dispatch(
              view.state.tr.setMeta("addToHistory", false).setMeta("preventUpdate", true),
            );
          });
        };
        view.dom.addEventListener("compositionend", refreshSuggestionAfterComposition);
        return {
          destroy() {
            view.dom.removeEventListener("compositionend", refreshSuggestionAfterComposition);
            if (refreshFrame !== null) window.cancelAnimationFrame(refreshFrame);
          },
        };
      },
    });

    return [
      imeEscapeGuard,
      Suggestion<WikiLinkSuggestionItem>({
        editor: this.editor,
        char: "[[",
        allowSpaces: true,
        allowedPrefixes: null,
        findSuggestionMatch: findWikiLinkSuggestionMatch,
        command: ({ editor, range, props: item }) => {
          const insertLink = (note: { id: string; title: string }) => {
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                { type: "wikiLink", attrs: { target: note.id, label: note.title } },
                { type: "text", text: " " },
              ])
              .run();
          };

          if (item.id) {
            insertLink({ id: item.id, title: item.title });
          } else if (item.isCreate && onCreateNote) {
            const doc = editor.state.doc;
            if (pendingCreation === doc) return;
            pendingCreation = doc;
            void onCreateNote(item.title)
              .then((note) => {
                if (note && !editor.isDestroyed && editor.state.doc === doc) insertLink(note);
              })
              .finally(() => {
                if (pendingCreation === doc) pendingCreation = null;
              });
          }
        },
        items: ({ query, signal }: { query: string; signal: AbortSignal }) => {
          const allNotes = (getNotes?.() ?? []).filter((n) => !n.deletedAt);
          const cleanQuery = query.replace(/^(?:\[\[|【【)\s*|\s*(?:\]\]|】】)$/g, "").trim();
          if (!cleanQuery) {
            return allNotes.slice(0, 7).map((note) => ({
              id: note.id,
              title: note.title.trim() || "未命名笔记",
              notebookName: note.notebookName,
              isCreate: false,
            }));
          }

          return searchTitles(cleanQuery, signal).then(({ matches, exactMatch }) => {
            const result: WikiLinkSuggestionItem[] = matches.map((match) => ({
              id: match.id,
              title: match.title.trim() || "未命名笔记",
              notebookName: match.notebookName,
              isCreate: false,
            }));
            if (!exactMatch) result.push({ title: cleanQuery, isCreate: true });
            return result;
          });
        },
        minQueryLength: 0,
        debounce: 150,
        render: () => {
          let component: ReactRenderer<WikiLinkSuggestionListRef> | null = null;
          let popupEl: HTMLDivElement | null = null;
          let activeClientRect: (() => DOMRect | null) | undefined;

          const updatePositionOnViewportChange = () => updatePosition(activeClientRect);
          const removeViewportListeners = () => {
            window.removeEventListener("resize", updatePositionOnViewportChange);
            window.removeEventListener("scroll", updatePositionOnViewportChange, true);
            window.visualViewport?.removeEventListener("resize", updatePositionOnViewportChange);
            window.visualViewport?.removeEventListener("scroll", updatePositionOnViewportChange);
          };

          const updatePosition = (clientRect: (() => DOMRect | null) | undefined) => {
            if (!popupEl || !clientRect) return;
            const rect = clientRect();
            if (!rect) return;

            const viewport = suggestionViewport();
            const bounds = suggestionPopupBounds(rect, viewport, 300, 280);
            popupEl.style.width = `${bounds.width}px`;
            const dropdown = popupEl.querySelector<HTMLElement>(".wiki-link-suggestion-dropdown");
            const header = popupEl.querySelector<HTMLElement>(".wiki-link-suggestion-header");
            const list = popupEl.querySelector<HTMLElement>(".wiki-link-suggestion-list");
            if (dropdown) {
              dropdown.style.width = "100%";
              dropdown.style.maxHeight = `${bounds.maxHeight}px`;
            }
            if (list)
              list.style.maxHeight = `${Math.max(0, bounds.maxHeight - (header?.getBoundingClientRect().height ?? 0) - 2)}px`;
            const placement = suggestionPopupBounds(
              rect,
              viewport,
              300,
              280,
              popupEl.getBoundingClientRect().height || bounds.maxHeight,
            );
            popupEl.style.left = `${placement.left}px`;
            popupEl.style.top = `${placement.top}px`;
          };

          const destroy = () => {
            removeViewportListeners();
            activeClientRect = undefined;
            if (popupEl) {
              popupEl.remove();
              popupEl = null;
            }
            component?.destroy();
            component = null;
          };

          return {
            onStart: (props) => {
              destroy();

              popupEl = document.createElement("div");
              popupEl.className = "wiki-link-suggestion-container";
              document.body.appendChild(popupEl);

              component = new ReactRenderer(WikiLinkSuggestionList, {
                props,
                editor: props.editor,
              });

              popupEl.appendChild(component.element);
              activeClientRect = props.clientRect ?? undefined;
              window.addEventListener("resize", updatePositionOnViewportChange);
              window.addEventListener("scroll", updatePositionOnViewportChange, true);
              window.visualViewport?.addEventListener("resize", updatePositionOnViewportChange);
              window.visualViewport?.addEventListener("scroll", updatePositionOnViewportChange);
              updatePosition(activeClientRect);
            },
            onUpdate: (props) => {
              component?.updateProps(props);
              activeClientRect = props.clientRect ?? undefined;
              updatePosition(activeClientRect);
            },
            onKeyDown: (props) => {
              if (props.event.isComposing || (props.event as KeyboardEvent).keyCode === 229)
                return false;
              if (props.event.key === "Escape") {
                props.event.stopPropagation();
                destroy();
                return true;
              }
              return component?.ref?.onKeyDown(props) ?? false;
            },
            onExit: destroy,
          };
        },
      }),
    ];
  },
});
