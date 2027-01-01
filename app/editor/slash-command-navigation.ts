import type { SlashCommandItem } from "./slash-command-items";

export function getNextGroupedSlashCommandIndex(
  current: number,
  key: string,
  groups: SlashCommandItem[][],
  columns = 3,
): number {
  const safeGroups = groups.filter((group) => group.length > 0);
  const flatItems = safeGroups.flat();
  if (!flatItems.length) return 0;
  const currentIndex = Math.max(0, Math.min(current, flatItems.length - 1));
  let offset = 0;
  const groupIndex = safeGroups.findIndex((group) => {
    const includesCurrent = currentIndex >= offset && currentIndex < offset + group.length;
    offset += group.length;
    return includesCurrent;
  });
  const currentOffset = safeGroups
    .slice(0, groupIndex)
    .reduce((sum, group) => sum + group.length, 0);
  const group = safeGroups[groupIndex];
  const localIndex = currentIndex - currentOffset;
  const rowCount = Math.ceil(safeGroups.length / Math.max(1, columns));
  if (key === "ArrowUp" && localIndex > 0) return currentOffset + localIndex - 1;
  if (key === "ArrowDown" && localIndex < group.length - 1) return currentOffset + localIndex + 1;
  if ((key === "ArrowUp" || key === "ArrowDown") && rowCount > 1) {
    const targetRow =
      (Math.floor(groupIndex / columns) + (key === "ArrowUp" ? -1 : 1) + rowCount) % rowCount;
    const targetGroupIndex = Math.min(
      targetRow * columns + (groupIndex % columns),
      safeGroups.length - 1,
    );
    if (safeGroups[targetGroupIndex]) {
      const targetOffset = safeGroups
        .slice(0, targetGroupIndex)
        .reduce((sum, target) => sum + target.length, 0);
      const targetItems = safeGroups[targetGroupIndex];
      const targetLocalIndex = key === "ArrowUp" ? targetItems.length - 1 : 0;
      return targetOffset + targetLocalIndex;
    }
  }
  if (key === "ArrowUp") return currentOffset + group.length - 1;
  if (key === "ArrowDown") return currentOffset;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return currentIndex;

  const groupRow = Math.floor(groupIndex / columns);
  const groupColumn = groupIndex % columns;
  let targetGroupIndex = groupIndex;
  if (key === "ArrowLeft") {
    const rowStart = groupRow * columns;
    const rowSize = Math.min(columns, safeGroups.length - rowStart);
    targetGroupIndex = rowStart + ((groupColumn - 1 + rowSize) % rowSize);
  } else {
    const rowStart = groupRow * columns;
    const rowSize = Math.min(columns, safeGroups.length - rowStart);
    targetGroupIndex = rowStart + ((groupColumn + 1) % rowSize);
  }
  const targetOffset = safeGroups
    .slice(0, targetGroupIndex)
    .reduce((sum, target) => sum + target.length, 0);
  return targetOffset + Math.min(localIndex, safeGroups[targetGroupIndex].length - 1);
}

export function getNextSlashCommandIndex(
  current: number,
  key: string,
  itemCount: number,
  columns = 4,
): number {
  if (itemCount < 1 || columns < 1) return 0;
  const index = Math.max(0, Math.min(current, itemCount - 1));
  const row = Math.floor(index / columns);
  const column = index % columns;
  const rowStart = row * columns;
  const rowEnd = Math.min(rowStart + columns, itemCount) - 1;
  const rowCount = Math.ceil(itemCount / columns);

  if (key === "ArrowLeft") return column > 0 ? index - 1 : rowEnd;
  if (key === "ArrowRight") return index < rowEnd ? index + 1 : rowStart;
  if (key === "ArrowUp") {
    const targetRow = (row - 1 + rowCount) % rowCount;
    return Math.min(
      targetRow * columns + column,
      Math.min((targetRow + 1) * columns, itemCount) - 1,
    );
  }
  if (key === "ArrowDown") {
    const targetRow = (row + 1) % rowCount;
    return Math.min(
      targetRow * columns + column,
      Math.min((targetRow + 1) * columns, itemCount) - 1,
    );
  }
  return index;
}
