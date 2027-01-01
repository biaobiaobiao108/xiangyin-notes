import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { TableEdgeAxis } from "./table-edge-commands";

export function getTableShellAtPosition(editor: Editor, position: number): HTMLElement | null {
  const nodeDom = editor.view.nodeDOM(position);
  if (!(nodeDom instanceof HTMLElement)) return null;
  return (
    nodeDom.closest<HTMLElement>(".table-scroll-shell, .tableWrapper") ??
    nodeDom.querySelector<HTMLElement>(".table-scroll-shell, .tableWrapper") ??
    (nodeDom.matches("table") ? nodeDom : null)
  );
}

export const tablePositionsByDocument = new WeakMap<ProseMirrorNode, Map<HTMLElement, number>>();

export function getTablePositionForShell(editor: Editor, shell: HTMLElement) {
  let positions = tablePositionsByDocument.get(editor.state.doc);
  if (!positions) {
    positions = new Map();
    editor.state.doc.descendants((node, position) => {
      if (node.type.name !== "table") return;
      const nodeDom = editor.view.nodeDOM(position);
      if (!(nodeDom instanceof HTMLElement)) return;
      const tableShell =
        nodeDom.closest<HTMLElement>(".table-scroll-shell, .tableWrapper") ??
        nodeDom.querySelector<HTMLElement>(".table-scroll-shell, .tableWrapper");
      if (tableShell) positions?.set(tableShell, position);
    });
    tablePositionsByDocument.set(editor.state.doc, positions);
  }
  return positions.get(shell) ?? null;
}

export function getTableShellNearPointer(editor: Editor, pointer: { x: number; y: number }) {
  const hit = document.elementFromPoint(pointer.x, pointer.y);
  const directShell =
    hit instanceof HTMLElement
      ? hit.closest<HTMLElement>(".table-scroll-shell, .tableWrapper")
      : null;
  if (directShell && editor.view.dom.contains(directShell)) return directShell;

  let nearest: HTMLElement | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  const shells = editor.view.dom.querySelectorAll<HTMLElement>(
    ".table-scroll-shell, .tableWrapper",
  );
  shells.forEach((shell) => {
    const tableRect =
      shell.querySelector("table")?.getBoundingClientRect() ?? shell.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    const visibleRight = Math.min(tableRect.right, shellRect.right);
    const rightDistance = Math.abs(pointer.x - visibleRight);
    const bottomDistance = Math.abs(pointer.y - tableRect.bottom);
    const besideRight =
      rightDistance <= 34 && pointer.y >= tableRect.top - 14 && pointer.y <= tableRect.bottom + 14;
    const belowBottom =
      bottomDistance <= 34 && pointer.x >= tableRect.left - 14 && pointer.x <= visibleRight + 14;
    if (!besideRight && !belowBottom) return;
    const distance = Math.min(
      besideRight ? rightDistance : Number.POSITIVE_INFINITY,
      belowBottom ? bottomDistance : Number.POSITIVE_INFINITY,
    );
    if (distance < nearestDistance) {
      nearest = shell;
      nearestDistance = distance;
    }
  });
  return nearest;
}

export function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(value, maximum));
}

export function getTableForShell(shell: HTMLElement | null) {
  return shell instanceof HTMLTableElement ? shell : shell?.querySelector("table");
}

export function getTableEdgeDragMetrics(
  shell: HTMLElement | null,
  axis: TableEdgeAxis,
  fallbackSize: number,
) {
  const table = getTableForShell(shell);
  if (!table) return { step: 28, existingItemSizes: [] };

  if (axis === "columns") {
    const cells = Array.from(table.querySelector("tr")?.children ?? []);
    const edgeCell = cells.at(-1);
    const minimumWidth = edgeCell
      ? Number.parseFloat(window.getComputedStyle(edgeCell).minWidth)
      : Number.NaN;
    const measuredWidth =
      edgeCell?.getBoundingClientRect().width ||
      table.getBoundingClientRect().width / Math.max(1, fallbackSize);
    return {
      step: Math.max(20, Number.isFinite(minimumWidth) ? minimumWidth : measuredWidth),
      existingItemSizes: cells.map((cell) => cell.getBoundingClientRect().width),
    };
  }

  const rows = Array.from(table.querySelectorAll("tr"));
  const lastCell = rows.at(-1)?.firstElementChild;
  const paragraph = lastCell?.querySelector("p");
  if (lastCell instanceof HTMLElement && paragraph instanceof HTMLElement) {
    const cellStyle = window.getComputedStyle(lastCell);
    const paragraphStyle = window.getComputedStyle(paragraph);
    const fontSize = Number.parseFloat(paragraphStyle.fontSize);
    const measuredLineHeight = Number.parseFloat(paragraphStyle.lineHeight);
    const lineHeight = Number.isFinite(measuredLineHeight)
      ? measuredLineHeight
      : (Number.isFinite(fontSize) ? fontSize : 16) * 1.2;
    const emptyRowHeight =
      lineHeight +
      Number.parseFloat(cellStyle.paddingTop) +
      Number.parseFloat(cellStyle.paddingBottom) +
      Number.parseFloat(cellStyle.borderBottomWidth);
    if (Number.isFinite(emptyRowHeight))
      return {
        step: Math.max(20, emptyRowHeight),
        existingItemSizes: rows.map((row) => row.getBoundingClientRect().height),
      };
  }

  const existingItemSizes = rows.map((row) => row.getBoundingClientRect().height);
  const step =
    existingItemSizes.filter((height) => height > 0).sort((a, b) => a - b)[0] ||
    table.getBoundingClientRect().height / Math.max(1, fallbackSize);
  return { step: Math.max(20, step), existingItemSizes };
}

export function getTableEdgeCoordinate(shell: HTMLElement | null, axis: TableEdgeAxis) {
  const table = getTableForShell(shell);
  if (!table) return null;
  const tableRect = table.getBoundingClientRect();
  if (axis === "rows") return tableRect.bottom;
  const shellRect = shell?.getBoundingClientRect();
  return Math.min(tableRect.right, shellRect?.right ?? tableRect.right);
}

export function positionPreview(output: HTMLOutputElement, pointer: { x: number; y: number }) {
  const margin = 8;
  const left = Math.min(pointer.x + 12, window.innerWidth - output.offsetWidth - margin);
  const top = Math.min(pointer.y + 12, window.innerHeight - output.offsetHeight - margin);
  output.style.left = `${Math.max(margin, left)}px`;
  output.style.top = `${Math.max(margin, top)}px`;
}
