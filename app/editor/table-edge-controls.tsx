import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import {
  adjustActiveTableSize,
  getActiveTableContext,
  getActiveTableSnapshot,
  hasTableEdgeDragMoved,
  previewActiveTableSize,
  restoreActiveTableSnapshot,
  snapTableEdgeDrag,
  type TableEdgeAxis,
  type TableEdgeSnapshot,
} from "./table-edge-commands";
import {
  clamp,
  getTableEdgeCoordinate,
  getTableEdgeDragMetrics,
  getTablePositionForShell,
  getTableShellAtPosition,
  getTableShellNearPointer,
  positionPreview,
} from "./table-edge-geometry";

type TableControlsPosition = {
  columns: { top: number; left: number; height: number };
  rows: { top: number; left: number; width: number };
  rowCount: number;
  columnCount: number;
  tablePosition: number;
  offset: { top: number; left: number };
  portalTarget: HTMLElement | null;
};

type DragSession = {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  delta: number;
  moved: boolean;
  snappedDistance: number;
  initialSize: number;
  step: number;
  existingItemSizes: number[];
  startTableEdge: number;
  pointerX: number;
  pointerY: number;
  snapshot: TableEdgeSnapshot;
  startPosition: { top: number; left: number; width?: number; height?: number };
};

function TableEdgeRail({
  editor,
  axis,
  size,
  tablePosition,
  shell,
  position,
  offset,
  disabled,
  visible,
  onAdjust,
  onDragPositionChange,
}: {
  editor: Editor;
  axis: TableEdgeAxis;
  size: number;
  tablePosition: number;
  shell: HTMLElement | null;
  position: { top: number; left: number; width?: number; height?: number };
  offset: { top: number; left: number };
  disabled: boolean;
  visible: boolean;
  onAdjust: (delta: number, position?: number) => boolean;
  onDragPositionChange: (position: number | null) => void;
}) {
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickRef = useRef(false);
  const previewRef = useRef<HTMLOutputElement | null>(null);
  const removeWindowListenersRef = useRef<(() => void) | null>(null);
  const onAdjustRef = useRef(onAdjust);
  onAdjustRef.current = onAdjust;
  const [previewDelta, setPreviewDelta] = useState(0);
  const isColumnRail = axis === "columns";
  const noun = isColumnRail ? "列" : "行";

  const clearDrag = (pointerId?: number) => {
    const drag = dragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return null;
    dragRef.current = null;
    onDragPositionChange(null);
    removeWindowListenersRef.current?.();
    removeWindowListenersRef.current = null;
    return drag;
  };

  const cancelDrag = (pointerId?: number) => {
    const drag = clearDrag(pointerId);
    if (!drag) return;
    restoreActiveTableSnapshot(editor, drag.snapshot, {
      addToHistory: false,
      emitUpdate: false,
      closeHistory: true,
      preserveSelection: true,
    });
    suppressClickRef.current = true;
    setPreviewDelta(0);
  };

  const finishDrag = (event: {
    pointerId: number;
    clientX: number;
    clientY: number;
    preventDefault: () => void;
  }) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.moved = hasTableEdgeDragMoved(
      { x: drag.startX, y: drag.startY },
      { x: event.clientX, y: event.clientY },
      drag.moved,
    );
    const delta = drag.delta;
    clearDrag(event.pointerId);

    if (drag.moved) {
      event.preventDefault();
      suppressClickRef.current = true;
      restoreActiveTableSnapshot(editor, drag.snapshot, {
        addToHistory: false,
        emitUpdate: false,
        closeHistory: true,
        preserveSelection: delta === 0,
      });
      if (delta) onAdjustRef.current(delta, drag.snapshot.position);
    } else {
      // WebKit 在 preventDefault + 指针捕获后可能不再为触屏轻点派发 click。
      // 触屏/笔直接在抬手提交，鼠标仍由 click 执行，避免改变桌面交互。
      suppressClickRef.current = drag.pointerType !== "mouse";
      if (drag.pointerType !== "mouse") onAdjustRef.current(1, drag.snapshot.position);
    }
    setPreviewDelta(0);
  };

  const moveDrag = (event: { pointerId: number; clientX: number; clientY: number }) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const distance = isColumnRail ? event.clientX - drag.startX : event.clientY - drag.startY;
    drag.moved = hasTableEdgeDragMoved(
      { x: drag.startX, y: drag.startY },
      { x: event.clientX, y: event.clientY },
      drag.moved,
    );
    drag.pointerX = event.clientX;
    drag.pointerY = event.clientY;
    const preview = previewRef.current;
    if (preview) positionPreview(preview, { x: event.clientX, y: event.clientY });
    const { delta } = snapTableEdgeDrag(
      distance,
      drag.initialSize,
      drag.step,
      drag.existingItemSizes,
    );
    if (drag.delta !== delta) {
      previewActiveTableSize(editor, drag.snapshot, axis, delta);
      drag.delta = delta;
      setPreviewDelta(delta);
      const currentEdge = getTableEdgeCoordinate(
        getTableShellAtPosition(editor, drag.snapshot.position),
        axis,
      );
      if (currentEdge !== null) drag.snappedDistance = currentEdge - drag.startTableEdge;
    }
  };

  useEffect(
    () => () => {
      removeWindowListenersRef.current?.();
      removeWindowListenersRef.current = null;
      onDragPositionChange(null);
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag && !editor.isDestroyed) {
        restoreActiveTableSnapshot(editor, drag.snapshot, {
          addToHistory: false,
          emitUpdate: false,
          closeHistory: true,
          preserveSelection: true,
        });
      }
    },
    [editor, onDragPositionChange],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || !event.isPrimary || event.button !== 0) return;
    suppressClickRef.current = false;
    const snapshot = getActiveTableSnapshot(editor, tablePosition);
    if (!snapshot) return;
    const metrics = getTableEdgeDragMetrics(shell, axis, size);
    const startTableEdge = getTableEdgeCoordinate(shell, axis);
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    onDragPositionChange(tablePosition);
    dragRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      delta: 0,
      moved: false,
      snappedDistance: 0,
      initialSize: size,
      step: metrics.step,
      existingItemSizes: metrics.existingItemSizes,
      startTableEdge: startTableEdge ?? (isColumnRail ? position.left + 7 : position.top + 7),
      pointerX: event.clientX,
      pointerY: event.clientY,
      snapshot,
      startPosition: { ...position },
    };
    const handleWindowPointerMove = (pointerEvent: PointerEvent) => moveDrag(pointerEvent);
    const handleWindowPointerUp = (pointerEvent: PointerEvent) => finishDrag(pointerEvent);
    const handleWindowPointerCancel = (pointerEvent: PointerEvent) =>
      cancelDrag(pointerEvent.pointerId);
    const handleWindowBlur = () => cancelDrag();
    window.addEventListener("pointermove", handleWindowPointerMove, true);
    window.addEventListener("pointerup", handleWindowPointerUp, true);
    window.addEventListener("pointercancel", handleWindowPointerCancel, true);
    window.addEventListener("blur", handleWindowBlur);
    removeWindowListenersRef.current = () => {
      window.removeEventListener("pointermove", handleWindowPointerMove, true);
      window.removeEventListener("pointerup", handleWindowPointerUp, true);
      window.removeEventListener("pointercancel", handleWindowPointerCancel, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  };

  const handleDragHandleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current && event.detail > 0) {
      suppressClickRef.current = false;
      event.preventDefault();
      return;
    }
    onAdjustRef.current(1, tablePosition);
  };

  const activeDrag = dragRef.current;
  const railPosition = activeDrag
    ? {
        top: isColumnRail
          ? position.top
          : activeDrag.startPosition.top + activeDrag.snappedDistance,
        left: isColumnRail
          ? activeDrag.startPosition.left + activeDrag.snappedDistance
          : position.left,
        width: position.width ?? activeDrag.startPosition.width,
        height: position.height ?? activeDrag.startPosition.height,
      }
    : position;

  return (
    <div
      className={`table-edge-rail table-edge-rail--${axis}${visible || activeDrag ? " is-visible" : ""}`}
      style={{
        top: railPosition.top - offset.top,
        left: railPosition.left - offset.left,
        width: railPosition.width,
        height: railPosition.height,
      }}
      role="group"
      aria-label={`调整表格${noun}数`}
    >
      <button
        className="table-edge-drag-handle"
        type="button"
        aria-label={`增加一${noun}`}
        disabled={disabled}
        onPointerDown={handlePointerDown}
        onPointerUp={finishDrag}
        onPointerCancel={(event) => cancelDrag(event.pointerId)}
        onLostPointerCapture={(event) => cancelDrag(event.pointerId)}
        onClick={handleDragHandleClick}
      >
        <span className="table-edge-direction table-edge-direction--decrease" aria-hidden="true" />
        <span className="table-edge-grip" aria-hidden="true">
          <span className="table-edge-grip-track" />
          <span className="table-edge-grip-dots">
            <span />
            <span />
            <span />
          </span>
        </span>
        <span className="table-edge-direction table-edge-direction--increase" aria-hidden="true" />
      </button>
      {previewDelta !== 0 && (
        <output
          ref={(element) => {
            previewRef.current = element;
            if (element && activeDrag)
              positionPreview(element, { x: activeDrag.pointerX, y: activeDrag.pointerY });
          }}
          className="table-edge-preview"
          aria-live="polite"
        >
          {previewDelta > 0 ? `+${previewDelta}` : previewDelta} {noun}
        </output>
      )}
    </div>
  );
}

export function TableEdgeControls({
  editor,
  deferredLoading,
}: {
  editor: Editor;
  deferredLoading: boolean;
}) {
  const [position, setPosition] = useState<TableControlsPosition | null>(null);
  const [visibleRails, setVisibleRails] = useState({ columns: false, rows: false });
  const pointerPositionRef = useRef<{ x: number; y: number } | null>(null);
  const dragTablePositionRef = useRef<number | null>(null);
  const onDragPositionChange = useCallback((tablePosition: number | null) => {
    dragTablePositionRef.current = tablePosition;
  }, []);

  useEffect(() => {
    let frame: number | null = null;
    let observedShell: HTMLElement | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const updatePosition = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        if (editor.isDestroyed || !editor.isEditable) {
          setPosition(null);
          setVisibleRails((current) =>
            current.columns || current.rows ? { columns: false, rows: false } : current,
          );
          return;
        }

        const pointer = pointerPositionRef.current;
        const hoveredShell = pointer ? getTableShellNearPointer(editor, pointer) : null;
        const hoveredPosition = hoveredShell
          ? getTablePositionForShell(editor, hoveredShell)
          : null;
        const activeContext = getActiveTableContext(editor);
        const tablePosition =
          dragTablePositionRef.current ?? hoveredPosition ?? activeContext?.position;
        const context =
          tablePosition === undefined ? null : getActiveTableContext(editor, tablePosition);
        const shell =
          tablePosition === undefined ? null : getTableShellAtPosition(editor, tablePosition);
        if (shell !== observedShell) {
          resizeObserver?.disconnect();
          observedShell = shell;
          if (shell) resizeObserver?.observe(shell);
        }
        if (!shell || !context || tablePosition === undefined) {
          setPosition(null);
          setVisibleRails((current) =>
            current.columns || current.rows ? { columns: false, rows: false } : current,
          );
          return;
        }

        const shellRect = shell.getBoundingClientRect();
        const tableRect = shell.querySelector("table")?.getBoundingClientRect() ?? shellRect;
        if (
          shellRect.bottom < 0 ||
          shellRect.top > window.innerHeight ||
          shellRect.right < 0 ||
          shellRect.left > window.innerWidth
        ) {
          setPosition(null);
          setVisibleRails((current) =>
            current.columns || current.rows ? { columns: false, rows: false } : current,
          );
          return;
        }

        const padding = 10;
        const scrollElement = editor.view.dom.closest<HTMLElement>(".editor-scroll");
        const portalTarget = scrollElement?.querySelector<HTMLElement>(
          ".table-edge-controls-anchor",
        );
        const scrollRect = scrollElement?.getBoundingClientRect();
        const columnRailHeight = clamp(tableRect.height, 72, 280);
        const columnTop = clamp(
          tableRect.top + (tableRect.height - columnRailHeight) / 2,
          padding,
          window.innerHeight - columnRailHeight - padding,
        );
        const visibleTableLeft = Math.max(shellRect.left, tableRect.left);
        const visibleTableRight = Math.min(shellRect.right, tableRect.right);
        const visibleTableWidth = Math.max(96, visibleTableRight - visibleTableLeft);
        const columnLeft = clamp(visibleTableRight + 5, padding, window.innerWidth - 14 - padding);
        const rowRailWidth = clamp(
          Math.min(visibleTableWidth - 12, window.innerWidth - padding * 2),
          96,
          window.innerWidth - padding * 2,
        );
        const rowLeft = clamp(
          visibleTableLeft + (visibleTableWidth - rowRailWidth) / 2,
          padding,
          window.innerWidth - rowRailWidth - padding,
        );
        const rowTop = clamp(tableRect.bottom + 5, padding, window.innerHeight - 14 - padding);
        const next: TableControlsPosition = {
          columns: { top: columnTop, left: columnLeft, height: columnRailHeight },
          rows: { top: rowTop, left: rowLeft, width: rowRailWidth },
          rowCount: context.rows,
          columnCount: context.columns,
          tablePosition,
          // 操作层固定在滚动区左上角，用视口坐标减去它的位置即可定位。
          offset: { top: scrollRect?.top ?? 0, left: scrollRect?.left ?? 0 },
          portalTarget: portalTarget ?? null,
        };
        if (!pointer) {
          const hasHover = window.matchMedia?.("(hover: hover)").matches ?? true;
          setVisibleRails((current) => {
            const nextVisibility = hasHover
              ? { columns: false, rows: false }
              : { columns: true, rows: true };
            return current.columns === nextVisibility.columns &&
              current.rows === nextVisibility.rows
              ? current
              : nextVisibility;
          });
        } else {
          const inBand = (left: number, top: number, width: number, height: number, padding = 8) =>
            pointer.x >= left - padding &&
            pointer.x <= left + width + padding &&
            pointer.y >= top - padding &&
            pointer.y <= top + height + padding;
          const visibleTableTop = Math.max(shellRect.top, tableRect.top);
          const visibleTableBottom = Math.min(shellRect.bottom, tableRect.bottom);
          const inColumnEdgeBand =
            pointer.x >= visibleTableRight - 10 &&
            pointer.x <= next.columns.left + 22 &&
            pointer.y >= visibleTableTop - 8 &&
            pointer.y <= visibleTableBottom + 8;
          const inRowEdgeBand =
            pointer.x >= visibleTableLeft - 8 &&
            pointer.x <= visibleTableRight + 8 &&
            pointer.y >= tableRect.bottom - 10 &&
            pointer.y <= next.rows.top + 22;
          const inColumnRail = inBand(next.columns.left, next.columns.top, 14, next.columns.height);
          const inRowRail = inBand(next.rows.left, next.rows.top, next.rows.width, 14);
          setVisibleRails((current) => {
            const columns = inColumnEdgeBand || inColumnRail;
            const rows = inRowEdgeBand || inRowRail;
            return current.columns === columns && current.rows === rows
              ? current
              : { columns, rows };
          });
        }
        setPosition((current) =>
          current &&
          Math.abs(current.columns.top - next.columns.top) < 1 &&
          Math.abs(current.columns.left - next.columns.left) < 1 &&
          Math.abs(current.columns.height - next.columns.height) < 1 &&
          Math.abs(current.rows.top - next.rows.top) < 1 &&
          Math.abs(current.rows.left - next.rows.left) < 1 &&
          Math.abs(current.rows.width - next.rows.width) < 1 &&
          Math.abs(current.offset.top - next.offset.top) < 1 &&
          Math.abs(current.offset.left - next.offset.left) < 1 &&
          current.portalTarget === next.portalTarget &&
          current.rowCount === next.rowCount &&
          current.columnCount === next.columnCount &&
          current.tablePosition === next.tablePosition
            ? current
            : next,
        );
      });
    };

    resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePosition);

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
      pointerPositionRef.current = { x: event.clientX, y: event.clientY };
      updatePosition();
    };
    const handlePointerOut = (event: PointerEvent) => {
      if (event.relatedTarget !== null) return;
      pointerPositionRef.current = null;
      updatePosition();
    };

    editor.on("selectionUpdate", updatePosition);
    editor.on("transaction", updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerout", handlePointerOut);
    updatePosition();
    return () => {
      editor.off("selectionUpdate", updatePosition);
      editor.off("transaction", updatePosition);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerout", handlePointerOut);
      resizeObserver?.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [editor]);

  const portalTarget = position?.portalTarget;
  if (typeof document === "undefined" || !portalTarget) return null;
  return createPortal(
    <div className="table-edge-controls-overlay" aria-label="表格边缘操作">
      <TableEdgeRail
        editor={editor}
        axis="columns"
        size={position.columnCount}
        tablePosition={position.tablePosition}
        shell={getTableShellAtPosition(editor, position.tablePosition)}
        position={position.columns}
        offset={position.offset}
        disabled={deferredLoading}
        visible={visibleRails.columns}
        onAdjust={(delta, tablePosition) =>
          adjustActiveTableSize(
            editor,
            "columns",
            delta,
            {},
            tablePosition ?? position.tablePosition,
          )
        }
        onDragPositionChange={onDragPositionChange}
      />
      <TableEdgeRail
        editor={editor}
        axis="rows"
        size={position.rowCount}
        tablePosition={position.tablePosition}
        shell={getTableShellAtPosition(editor, position.tablePosition)}
        position={position.rows}
        offset={position.offset}
        disabled={deferredLoading}
        visible={visibleRails.rows}
        onAdjust={(delta, tablePosition) =>
          adjustActiveTableSize(editor, "rows", delta, {}, tablePosition ?? position.tablePosition)
        }
        onDragPositionChange={onDragPositionChange}
      />
    </div>,
    portalTarget,
  );
}
