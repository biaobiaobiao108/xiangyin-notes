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
