import type { Editor } from "@tiptap/core";
import type { OutlineItem } from "../editor-metrics";

export const OUTLINE_HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";
export function getOutlineHeadingElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(OUTLINE_HEADING_SELECTOR)).filter(
    (element) => Boolean(element.textContent?.trim()),
  );
}

/** Last heading at or above the activation line, or -1 above the first heading. */
export function activeHeadingIndex(
  count: number,
  topAt: (index: number) => number | undefined,
  line: number,
  ordered: boolean,
) {
  if (ordered) {
    let low = 0,
      high = count;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const top = topAt(mid);
      if (top === undefined) break;
      if (top <= line) low = mid + 1;
      else high = mid;
    }
    if (low === high) return low - 1;
  }
  // Nested headings (for example in adjacent table cells) can be out of vertical order.
  let active = -1;
  for (let index = 0; index < count; index++) {
    const top = topAt(index);
    if (top !== undefined && top <= line) active = index;
    else if (active >= 0) break;
  }
  return active;
}

export type OutlineScrollAnchor = {
  heading: HTMLElement;
  targetTop: number;
  scrollTop: number;
};

export function getOutlineHeadingScrollTop(root: HTMLElement, heading: HTMLElement): number {
  const headingTop = root.scrollTop + heading.getBoundingClientRect().top;
  const maxScrollTop = Math.max(0, root.scrollHeight - root.clientHeight);
  return Math.min(maxScrollTop, Math.max(0, headingTop - root.getBoundingClientRect().top - 24));
}

// 布局推移标题时重新定位。目标位置稳定时，外部滚动接管大纲高亮。
export function reconcileOutlineScrollAnchor(
  root: HTMLElement,
  anchor: OutlineScrollAnchor,
): boolean {
  if (!root.contains(anchor.heading)) return false;
  const targetTop = getOutlineHeadingScrollTop(root, anchor.heading);
  if (Math.abs(targetTop - anchor.targetTop) >= 1) {
    root.scrollTop = targetTop;
    anchor.targetTop = targetTop;
    anchor.scrollTop = root.scrollTop;
    return true;
  }
  return Math.abs(root.scrollTop - anchor.scrollTop) < 1;
}

/** Resolves the active outline heading from the current editor selection when mapped in DOM. */
export function syncEditorActiveOutline(
  instance: Editor,
  root: HTMLElement | null,
  items: OutlineItem[],
  headingElements: Map<string, HTMLElement>,
  onOutlineActiveChange: (id: string | null) => void,
): boolean {
  if (!root || items.length === 0) return false;

  const { $from } = instance.state.selection;
  let previousHeadingElement: HTMLElement | null = null;
  let previousHeadingIndex = -1;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name !== "heading") continue;
    const headingDom = instance.view.nodeDOM($from.before(depth));
    const headingElement =
      headingDom instanceof HTMLElement
        ? headingDom.closest<HTMLElement>(OUTLINE_HEADING_SELECTOR)
        : null;
    if (headingElement?.textContent?.trim()) previousHeadingElement = headingElement;
    break;
  }
  if (!previousHeadingElement) {
    let low = 0;
    let high = items.length - 1;
    try {
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        const element = headingElements.get(items[middle].id);
        if (!element || !root.contains(element)) return false;
        if (instance.view.posAtDOM(element, 0) <= $from.pos) {
          previousHeadingElement = element;
          previousHeadingIndex = middle;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
    } catch {
      return false;
    }
  }
  if (!previousHeadingElement || !root.contains(previousHeadingElement)) return false;
  const item =
    previousHeadingIndex >= 0
      ? items[previousHeadingIndex]
      : (items.find((candidate) => headingElements.get(candidate.id) === previousHeadingElement) ??
        items[getOutlineHeadingElements(root).indexOf(previousHeadingElement)]);
  if (!item) return false;
  onOutlineActiveChange(item.id);
  return true;
}
