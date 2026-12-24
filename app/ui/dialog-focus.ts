const DIALOG_FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export type DialogTabEvent = {
  key: string;
  shiftKey: boolean;
  currentTarget: unknown;
  preventDefault: () => void;
};

export function dialogFocusableElements(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex !== -1 &&
      element.getClientRects().length > 0 &&
      !(typeof element.closest === "function" && element.closest("[inert]")),
  );
}

// 原生 <dialog> 的顺序焦点导航在绕回首元素前会把焦点放回 body，
// 焦点指示消失一拍。只拦截边界和焦点已在弹窗外的情形，中间顺序仍用浏览器原生行为。
export function trapDialogTab(event: DialogTabEvent): boolean {
  if (event.key !== "Tab" || !event.currentTarget) return false;
  const container = event.currentTarget as ParentNode & { ownerDocument?: Document | null };
  if (typeof container.querySelectorAll !== "function") return false;
  const elements = dialogFocusableElements(container);
  if (!elements.length) {
    event.preventDefault();
    return true;
  }
  const active = container.ownerDocument?.activeElement;
  const index = active ? elements.indexOf(active as HTMLElement) : -1;
  const first = elements[0]!;
  const last = elements[elements.length - 1]!;
  let target: HTMLElement | null = null;
  if (index < 0) target = event.shiftKey ? last : first;
  else if (!event.shiftKey && index === elements.length - 1) target = first;
  else if (event.shiftKey && index === 0) target = last;
  if (!target) return false;
  event.preventDefault();
  target.focus();
  return true;
}
