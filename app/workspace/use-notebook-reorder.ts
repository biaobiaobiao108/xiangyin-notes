import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { animateNotebookRowPositions, startNotebookPointerDrag } from "./notebook-reorder-gesture";

export { calculateNotebookTargetIndex } from "./notebook-reorder-gesture";

// Keep layout slots fixed; only transforms preview the proposed order.
export function useNotebookReorder(
  listRef: RefObject<HTMLElement | null>,
  ids: string[],
  onReorder: (ids: string[], expectedIds: string[]) => Promise<void>,
  disabled: boolean,
) {
  const cancelRef = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const positions = useRef(new Map<string, number>());
  const signature = ids.join("\0");

  useLayoutEffect(() => {
    const activeCancelRef = cancelRef;
    activeCancelRef.current?.();
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-sort-id]");
    animateNotebookRowPositions(rows, positions.current);
    positions.current.clear();
    return () => activeCancelRef.current?.();
  }, [signature, listRef]);

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (disabled || ids.length < 2 || event.button !== 0 || !event.isPrimary) return;
    if (event.pointerType !== "touch") event.preventDefault();
    event.stopPropagation();
    const list = listRef.current;
    const source = event.currentTarget.closest<HTMLElement>("[data-sort-id]");
    if (!list || !source) return;
    startNotebookPointerDrag({
      event,
      id,
      ids,
      list,
      source,
      cancelRef,
      suppressClick,
      positions,
      onReorder,
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (disabled || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const index = ids.indexOf(id);
    const nextIndex = index + (event.key === "ArrowUp" ? -1 : 1);
    if (index < 0 || nextIndex < 0 || nextIndex >= ids.length) return;
    const next = [...ids];
    next.splice(index, 1);
    next.splice(nextIndex, 0, id);
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-sort-id]");
    rows?.forEach((row) =>
      positions.current.set(row.dataset.sortId!, row.getBoundingClientRect().top),
    );
    void onReorder(next, ids);
  }

  return (id: string) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => handlePointerDown(event, id),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => handleKeyDown(event, id),
    onClickCapture: (event: MouseEvent<HTMLButtonElement>) => {
      if (suppressClick.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  });
}
