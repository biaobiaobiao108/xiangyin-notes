type BoundaryKey = Pick<
  KeyboardEvent,
  | "key"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
  | "isComposing"
  | "keyCode"
  | "defaultPrevented"
  | "preventDefault"
>;

type DocumentScrollTarget = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">;

export type NoteNavigationCommand =
  | { bottom: true }
  | {
      bottom: false;
      top: number;
    };

export function computeElementScrollTop(container: HTMLElement, element: HTMLElement) {
  const containerRect = container.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  const targetTop =
    container.scrollTop +
    elementRect.top -
    containerRect.top -
    container.clientTop -
    (container.clientHeight - elementRect.height) / 2;
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  return Math.min(Math.max(0, targetTop), maxScrollTop);
}

export function bottomScrollTop(target: DocumentScrollTarget) {
  return Math.max(0, target.scrollHeight - target.clientHeight);
}

// 这些按键浏览整篇笔记；带修饰键的光标移动与选择交给输入控件。
export function resolveNoteNavigation(
  event: BoundaryKey,
  target: DocumentScrollTarget,
): NoteNavigationCommand | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  )
    return null;
  const isDocumentNavigation =
    event.key === "Home" ||
    event.key === "End" ||
    event.key === "PageUp" ||
    event.key === "PageDown";
  if (!isDocumentNavigation) return null;

  if (event.key === "End") return { bottom: true };
  if (event.key === "Home") return { bottom: false, top: 0 };

  const maxScroll = bottomScrollTop(target);
  const top = target.scrollTop + (event.key === "PageUp" ? -1 : 1) * target.clientHeight * 0.85;
  if (event.key === "PageDown" && top >= maxScroll - 0.5) return { bottom: true };
  return { bottom: false, top: Math.min(maxScroll, Math.max(0, top)) };
}
