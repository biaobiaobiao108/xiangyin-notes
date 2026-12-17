import type { Point } from "./graph-model";

type LabelLayout = {
  width: number;
  height: number;
  scale: number;
  screen: readonly Point[];
  order: readonly number[];
  radius: (i: number) => number;
  halfWidth: (i: number) => number;
  previous: ReadonlySet<number>;
  // Mention points are labeled only through the focus path, never by default placement.
  unlabeled?: readonly boolean[];
};

export function labelX(x: number, halfWidth: number, width: number) {
  return Math.max(halfWidth, Math.min(width - halfWidth, x));
}

// Signed one-based indices keep the chosen side of each node through pan and zoom.
export function placeGraphLabels({
  width,
  height,
  scale,
  screen,
  order,
  radius,
  halfWidth,
  previous,
  unlabeled,
}: LabelLayout) {
  const placed = new Set<number>();
  const occupied = [{ x: width / 2, y: height - 38, w: 96, h: 26 }];
  for (const i of order) {
    const { x, y } = screen[i];
    if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;
    const size = radius(i) + 2;
    occupied.push({ x, y, w: size, h: size });
  }
  const nodeEnd = occupied.length;
  const limit = Math.max(5, Math.ceil(((width * height) / 13000) * Math.min(2, scale)));
  function place(i: number, side: number) {
    if (unlabeled?.[i]) return;
    const p = screen[i];
    if (!p || p.x < 0 || p.x > width || p.y < 0 || p.y > height) return;
    const w = halfWidth(i);
    const x = labelX(p.x, w, width);
    const y = p.y + side * (radius(i) + 15);
    if (
      y < 12 ||
      y > height - 12 ||
      occupied.some(
        (box, k) =>
          (i !== 0 || k === 0 || k >= nodeEnd) &&
          Math.abs(x - box.x) < w + box.w &&
          Math.abs(y - box.y) < 9 + box.h,
      )
    )
      return;
    occupied.push({ x, y, w, h: 10 });
    placed.add(side * (i + 1));
  }

  const has = (i: number) => placed.has(i + 1) || placed.has(-i - 1);
  const rootSide = previous.has(-1) ? -1 : 1;
  place(0, rootSide);
  if (!has(0)) place(0, -rootSide);
  for (const key of previous) {
    if (placed.size >= limit) break;
    const i = Math.abs(key) - 1;
    if (i > 0 && i < order.length) place(i, Math.sign(key));
  }
  for (const i of order) {
    if (placed.size >= limit) break;
    if (has(i) || i === 0) continue;
    place(i, 1);
    if (!has(i)) place(i, -1);
  }
  return placed;
}

export function focusGraphLabel(
  index: number,
  {
    width,
    height,
    screen,
    radius,
    halfWidth,
  }: Pick<LabelLayout, "width" | "height" | "screen" | "radius" | "halfWidth">,
  visible: Iterable<number>,
) {
  const point = screen[index];
  if (point.x < 0 || point.x > width || point.y < 0 || point.y > height) return null;
  const w = halfWidth(index);
  const x = labelX(point.x, w, width);
  const offset = radius(index) + 15;
  const candidates = [1, -1]
    .map((side) => ({ side, y: point.y + side * offset, conflicts: new Set<number>() }))
    .filter(
      ({ y }) =>
        y >= 12 &&
        y <= height - 12 &&
        (Math.abs(x - width / 2) >= w + 96 || Math.abs(y - height + 38) >= 35),
    );
  if (!candidates.length) return null;
  for (const key of visible) {
    const i = Math.abs(key) - 1;
    if (!screen[i]) continue;
    const otherWidth = halfWidth(i);
    if (Math.abs(x - labelX(screen[i].x, otherWidth, width)) >= w + otherWidth) continue;
    const otherY = screen[i].y + Math.sign(key) * (radius(i) + 15);
    for (const candidate of candidates)
      if (Math.abs(candidate.y - otherY) < 20) candidate.conflicts.add(key);
  }
  return candidates.reduce((best, candidate) =>
    candidate.conflicts.size < best.conflicts.size ? candidate : best,
  );
}
