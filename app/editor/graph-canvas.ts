import { parseCssTime } from "../animation";
import { GraphFade } from "./graph-fade";
import { focusGraphLabel, labelX, placeGraphLabels } from "./graph-labels";
import {
  graphEdgeKind,
  sourceId,
  type GraphData,
  type LayoutInput,
  type LayoutFrame,
  type Point,
} from "./graph-model";

declare const GRAPH_WORKER_URL: string;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const cell = (x: number, y: number) => Math.floor(x / 48) + 65536 * Math.floor(y / 48);
type Actions = {
  select: (id: string | null) => void;
  open: (id: string) => void;
  error: () => void;
  scale: (value: number) => void;
};

export function hitGraphNode(
  point: Point,
  screen: readonly Point[],
  grid: ReadonlyMap<number, readonly number[]>,
  hover: number,
  touch = false,
) {
  let best = -1,
    min = touch ? 22 : 14;
  for (const dx of [-48, 0, 48])
    for (const dy of [-48, 0, 48]) {
      for (const i of grid.get(cell(point.x + dx, point.y + dy)) ?? []) {
        const d = distance(point, screen[i]);
        if (d < min) {
          best = i;
          min = d;
        }
      }
    }
  // Allow a small exit margin only when no node is under the pointer.
  if (best < 0 && !touch && hover >= 0 && screen[hover] && distance(point, screen[hover]) < 17)
    return hover;
  return best;
}

export function attachGraph(canvas: HTMLCanvasElement, actions: Actions) {
  const ctx = canvas.getContext("2d")!;
  const worker = new Worker(
    typeof GRAPH_WORKER_URL === "string" ? GRAPH_WORKER_URL : "/graph-worker.js",
    { type: "module" },
  );
  const send = (message: LayoutInput) => worker.postMessage(message);
  const controller = new AbortController();
  const { signal } = controller;
  const inputRoot = canvas.closest<HTMLElement>("dialog") ?? canvas;
  // Pointer focus keeps graph shortcuts working without painting the canvas-wide ring.
  inputRoot.addEventListener(
    "pointerdown",
    () => canvas.toggleAttribute("data-pointer-input", true),
    {
      capture: true,
      signal,
    },
  );
  inputRoot.addEventListener("keydown", () => canvas.removeAttribute("data-pointer-input"), {
    capture: true,
    signal,
  });
  let width = 0,
    height = 0,
    scale = 1,
    fitScale = 1,
    pan = { x: 0, y: 0 },
    autoFit = true;
  let selected = -1,
    hover = -1,
    frame = 0;
  const emphasis = new GraphFade();
  const titles = new GraphFade();
  let placement = new Set<number>();
  let labelsDirty = true;
  let lastFocus = -1;
  let lastGraph: GraphData | null = null;
  let geometryDirty = true;
  let coords: Float32Array = new Float32Array(0);
  let noteIds: string[] = [],
    mentions: boolean[] = [];
  let ids: string[] = [],
    labels: string[] = [],
    order: number[] = [],
    neighbors: Set<number>[] = [];
  let edges: [number, number][] = [];
  let dotted: [number, number][] = [];
  let dashed: [number, number][] = [];
  const screen: Point[] = [];
  const grid = new Map<number, number[]>();
  const measured = new Map<string, number>();
  let pendingDrag: Point | null = null;
  let drag = -1,
    moved = false,
    origin: Point = { x: 0, y: 0 };
  let lastTap: { id: string; time: number; point: Point } | null = null;
  const pointers = new Map<number, Point>();
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let colors = palette();
  function palette() {
    const style = getComputedStyle(canvas);
    return {
      ink: style.color,
      accent: style.borderBottomColor,
      mention: style.borderLeftColor,
      paper: style.backgroundColor,
      font: style.fontFamily,
      duration: parseCssTime(style.getPropertyValue("--motion-fast"), 160),
    };
  }
  function repaint() {
    if (!document.hidden && !frame) frame = requestAnimationFrame(draw);
  }
  function visibilityChanged() {
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame = 0;
      flushDrag();
    } else repaint();
    send({ type: "visibility", hidden: document.hidden });
  }
  document.addEventListener("visibilitychange", visibilityChanged, { signal });
  if (document.hidden) visibilityChanged();
  function theme() {
    colors = palette();
    measured.clear();
    labelsDirty = true;
    repaint();
  }
  scheme.addEventListener("change", theme, { signal });
  const observer = new MutationObserver(theme);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  // 详情开合只改变可见范围，复用整张画布的像素缓冲区。
  const viewport = canvas.parentElement!;
  function resize() {
    width = viewport.clientWidth;
    height = viewport.clientHeight;
    const ratio = Math.min(devicePixelRatio, 2);
    const pixelsX = Math.round(canvas.clientWidth * ratio);
    const pixelsY = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== pixelsX) canvas.width = pixelsX;
    if (canvas.height !== pixelsY) canvas.height = pixelsY;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    geometryDirty = labelsDirty = true;
    if (frame) cancelAnimationFrame(frame);
    draw();
  }
  const sizeObserver = new ResizeObserver(resize);
  sizeObserver.observe(viewport);
  sizeObserver.observe(canvas);
  let transition: {
    start: number;
    duration: number;
    fromScale: number;
    fromPan: Point;
    toScale: number;
    toPan: Point;
  } | null = null;
  resize();
  function moveView(toScale: number, toPan: Point) {
    const { duration } = colors;
    labelsDirty = true;
    if (reduced.matches || !(duration > 0)) {
      transition = null;
      scale = toScale;
      pan = toPan;
    } else {
      transition = {
        start: performance.now(),
        duration,
        fromScale: scale,
        fromPan: pan,
        toScale,
        toPan,
      };
    }
    repaint();
  }
  function fit() {
    if (!coords.length) return;
    autoFit = true;
    moveView(fitScale, { x: -coords[0] * fitScale, y: -coords[1] * fitScale });
  }
  function limitScale(value: number) {
    return Math.max(fitScale * 0.25, Math.min(Math.max(4, fitScale * 8), value));
  }
  function zoom(multiplier: number) {
    autoFit = false;
    const next = limitScale((transition?.toScale ?? scale) * multiplier);
    moveView(next, { x: (pan.x * next) / scale, y: (pan.y * next) / scale });
  }
  function zoomAt(multiplier: number, from: Point, to = from) {
    transition = null;
    autoFit = false;
    const next = limitScale(scale * multiplier);
    pan = {
      x: to.x - width / 2 - ((from.x - width / 2 - pan.x) * next) / scale,
      y: to.y - height / 2 - ((from.y - height / 2 - pan.y) * next) / scale,
    };
    scale = next;
    labelsDirty = true;
    repaint();
  }
  const radius = (i: number) =>
    i === 0
      ? 10
      : !neighbors[0]?.has(i) && scale < 0.4 && ids.length > 100
        ? Math.max(1, scale * 10)
        : mentions[i]
          ? 3
          : Math.max(4, Math.min(6, 3.5 + Math.sqrt(neighbors[i]?.size ?? 0) * 0.9));
  function flushDrag() {
    if (!pendingDrag) return;
    send({ type: "drag", index: drag, point: pendingDrag });
    pendingDrag = null;
  }
  function draw() {
    flushDrag();
    frame = 0;
    if (document.hidden || !width || !height || !ids.length || coords.length !== ids.length * 2)
      return;
    ctx.clearRect(0, 0, width + 1, height + 1);
    if (geometryDirty) {
      let boundX = 1,
        boundY = 1;
      for (let i = 0; i < coords.length; i += 2) {
        boundX = Math.max(boundX, Math.abs(coords[i] - coords[0]));
        boundY = Math.max(boundY, Math.abs(coords[i + 1] - coords[1]));
      }
      fitScale = Math.max(
        0.02,
        Math.min(1.25, (width - 112) / (2 * boundX), (height - 144) / (2 * boundY)),
      );
      geometryDirty = false;
    }
    if (transition) {
      labelsDirty = true;
      const { start, duration, fromScale, fromPan, toScale, toPan } = transition;
      const t = reduced.matches ? 1 : Math.min(1, (performance.now() - start) / duration);
      const remaining = (1 - t) ** 3;
      scale = toScale + (fromScale - toScale) * remaining;
      pan = {
        x: toPan.x + (fromPan.x - toPan.x) * remaining,
        y: toPan.y + (fromPan.y - toPan.y) * remaining,
      };
      if (t < 1) repaint();
      else transition = null;
    }
    if (autoFit && !transition) {
      scale = fitScale;
      pan = { x: -coords[0] * scale, y: -coords[1] * scale };
    }
    actions.scale(Math.round((scale / fitScale) * 100));
    grid.clear();
    for (let i = 0; i < ids.length; i++) {
      const x = width / 2 + pan.x + coords[2 * i] * scale,
        y = height / 2 + pan.y + coords[2 * i + 1] * scale;
      const point = (screen[i] ??= { x, y });
      point.x = x;
      point.y = y;
      if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;
      const key = cell(x, y);
      const bucket = grid.get(key);
      if (bucket) bucket.push(i);
      else grid.set(key, [i]);
    }
    const focus = hover >= 0 ? hover : selected;
    const now = performance.now();
    const duration = reduced.matches ? 0 : colors.duration;
    if (lastFocus !== focus) {
      lastFocus = focus;
      emphasis.set(new Set(focus < 0 ? [] : [focus]), now);
    }
    if (emphasis.advance(now, duration)) repaint();
    const weights = emphasis.weights;
    let strength = 0;
    for (const weight of weights.values()) strength += weight;
    const dim = (i: number) => {
      let amount = 0;
      for (const [index, weight] of weights) {
        if (index !== i && !neighbors[index]?.has(i) && noteIds[index] !== noteIds[i])
          amount += weight;
      }
      return amount;
    };
    // Draw the muted network once, then blend only the incident links over it.
    drawLinks(-1, 1);
    for (const [index, weight] of weights) drawLinks(index, weight);
    function drawLinks(index: number, weight: number) {
      const active = index >= 0;
      const density = edges.length + dashed.length + dotted.length > 300 ? 0.6 : 1;
      const mentionArrows = new Path2D();
      const linkArrows = new Path2D();
      const groups = [
        { list: edges, mention: false, tag: false, color: colors.ink, dash: [] as number[] },
        { list: dashed, mention: true, tag: false, color: colors.mention, dash: [5, 4] },
        { list: dotted, mention: false, tag: true, color: colors.accent, dash: [1.5, 4] },
      ];
      for (const group of groups) {
        if (!group.list.length) continue;
        const mention = group.mention;
        ctx.strokeStyle = group.color;
        const normal = density * (mention ? 0.72 : 0.42);
        ctx.globalAlpha = active ? 0.92 * weight : normal + (0.14 - normal) * strength;
        ctx.lineWidth = group.tag && density < 1 ? 0.5 : active ? 1.6 : 1;
        ctx.setLineDash(group.dash);
        ctx.beginPath();
        for (const [a, b] of group.list) {
          if (active && a !== index && b !== index) continue;
          const p = screen[a],
            q = screen[b];
          if (
            Math.max(p.x, q.x) < 0 ||
            Math.min(p.x, q.x) > width ||
            Math.max(p.y, q.y) < 0 ||
            Math.min(p.y, q.y) > height
          )
            continue;
          ctx.moveTo(p.x, p.y);
          let from = p;
          if (mention) {
            const bend = Math.min(0.18, 36 / Math.max(1, distance(p, q)));
            from = {
              x: (p.x + q.x) / 2 - (q.y - p.y) * bend,
              y: (p.y + q.y) / 2 + (q.x - p.x) * bend,
            };
            ctx.quadraticCurveTo(from.x, from.y, q.x, q.y);
          } else ctx.lineTo(q.x, q.y);
          if (!group.tag && (mention || active)) {
            if (distance(p, q) < radius(a) + radius(b) + 10) continue;
            const length = distance(from, q);
            const dx = (q.x - from.x) / length,
              dy = (q.y - from.y) / length;
            const x = q.x - (radius(b) + 3) * dx,
              y = q.y - (radius(b) + 3) * dy;
            const arrows = mention ? mentionArrows : linkArrows;
            arrows.moveTo(x - dx * 6 - dy * 3, y - dy * 6 + dx * 3);
            arrows.lineTo(x, y);
            arrows.lineTo(x - dx * 6 + dy * 3, y - dy * 6 - dx * 3);
          }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.strokeStyle = colors.mention;
      ctx.lineWidth = 1;
      const mentionAlpha = density * 0.72;
      ctx.globalAlpha = active ? 0.92 * weight : mentionAlpha + (0.14 - mentionAlpha) * strength;
      ctx.stroke(mentionArrows);
      if (active) {
        ctx.strokeStyle = colors.ink;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.92 * weight;
        ctx.stroke(linkArrows);
      }
    }
    for (const list of grid.values())
      for (const i of list) {
        const { x, y } = screen[i],
          r = radius(i);
        const highlight = weights.get(i) ?? 0;
        ctx.globalAlpha = (1 - 0.62 * dim(i)) * (r < 3 && !highlight ? 0.62 : 1);
        ctx.fillStyle = !i ? colors.accent : mentions[i] ? colors.mention : colors.ink;
        ctx.beginPath();
        if (ids[i].startsWith("tag:")) {
          ctx.fillStyle = colors.accent;
          ctx.moveTo(x, y - r - 1);
          ctx.lineTo(x + r + 1, y);
          ctx.lineTo(x, y + r + 1);
          ctx.lineTo(x - r - 1, y);
          ctx.closePath();
        } else ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        if (highlight && i) {
          ctx.globalAlpha = highlight;
          ctx.fillStyle = colors.accent;
          ctx.fill();
        }
        if (highlight > 0 && i !== 0) {
          ctx.globalAlpha = highlight;
          ctx.beginPath();
          ctx.arc(x, y, r + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    ctx.globalAlpha = 1;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    function font(i: number) {
      return (i === 0 ? "600 14px " : "500 12px ") + colors.font;
    }
    function halfWidth(i: number) {
      const key = (i === 0 ? "root:" : "node:") + labels[i];
      let w = measured.get(key);
      if (w === undefined) {
        ctx.font = font(i);
        w = ctx.measureText(labels[i]).width / 2 + 4;
        measured.set(key, w);
      }
      return w;
    }
    // Keep sides and membership fixed while the worker settles. Hover never runs label layout.
    if (labelsDirty) {
      placement = placeGraphLabels({
        width,
        height,
        scale,
        screen,
        order,
        radius,
        halfWidth,
        previous: placement,
      });
      titles.set(placement, now);
      labelsDirty = false;
    }
    if (titles.advance(now, duration)) repaint();
    // A hidden focus title takes over only the space it needs. Fade conflicting text
    // out in the first half of the transition before drawing its replacement.
    const blocked = new Map<number, number>();
    for (const [i, weight] of weights) {
      if (!screen[i] || titles.weights.has(i + 1) || titles.weights.has(-i - 1)) continue;
      const extra = focusGraphLabel(
        i,
        { width, height, screen, radius, halfWidth },
        titles.weights.keys(),
      );
      if (!extra) continue;
      for (const key of extra.conflicts) blocked.set(key, (blocked.get(key) ?? 0) + weight);
      const opacity = Math.max(0, weight * 2 - 1);
      if (opacity > 0) drawLabel(i, extra.side, opacity, 1);
    }
    for (const [key, opacity] of titles.weights) {
      const i = Math.abs(key) - 1;
      if (!screen[i]) continue;
      const visibility = 1 - 2 * (blocked.get(key) ?? 0);
      if (visibility <= 0) continue;
      const hoverWeight = weights.get(i) ?? 0;
      drawLabel(
        i,
        Math.sign(key),
        Math.max(opacity, hoverWeight) * (1 - 0.55 * dim(i)) * visibility,
        hoverWeight,
      );
    }
    ctx.globalAlpha = 1;
    function drawLabel(i: number, side: number, opacity: number, highlight: number) {
      const p = screen[i];
      const text = labels[i];
      const x = Math.round(labelX(p.x, halfWidth(i), width));
      const y = Math.round(p.y + side * (radius(i) + 15));
      ctx.font = font(i);
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = colors.paper;
      ctx.lineWidth = 5;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = i === 0 || highlight === 1 ? colors.accent : colors.ink;
      ctx.fillText(text, x, y);
      if (i && highlight > 0 && highlight < 1) {
        ctx.globalAlpha = opacity * highlight;
        ctx.fillStyle = colors.accent;
        ctx.fillText(text, x, y);
      }
    }
  }
  worker.onmessage = ({ data }: MessageEvent<LayoutFrame>) => {
    if (data.positions.length !== ids.length * 2) return;
    if (!coords.length || (data.done && !(drag >= 0 && moved))) labelsDirty = true;
    // A worker reply may still contain the previous pointer position.
    if (drag >= 0 && moved && coords.length === data.positions.length) {
      data.positions[drag * 2] = coords[drag * 2];
      data.positions[drag * 2 + 1] = coords[drag * 2 + 1];
    }
    coords = data.positions;
    geometryDirty = true;
    repaint();
  };
  worker.onerror = actions.error;
  function update(graph: GraphData, anchorId: string) {
    if (pointers.size) {
      release();
      pointers.clear();
    }
    lastTap = null;
    hover = -1;
    grid.clear();
    labelsDirty = true;
    const previous = lastGraph;
    lastGraph = graph;
    noteIds = graph.nodes.map(sourceId);
    mentions = graph.nodes.map((n) => !!n.mention);
    labels = graph.nodes.map((n) => {
      const chars = Array.from(n.title.trim() || "未命名笔记");
      const title = chars.length > 16 ? chars.slice(0, 15).join("") + "…" : chars.join("");
      return n.mention ? title + " · " + n.mention.ordinal : title;
    });
    // Pagination and title updates can leave the physical graph unchanged.
    if (
      previous &&
      graph.nodes.length === ids.length &&
      graph.nodes.every((node, i) => node.id === ids[i]) &&
      graph.edges.length === previous.edges.length &&
      graph.edges.every(
        (edge, i) =>
          edge.source === previous.edges[i].source && edge.target === previous.edges[i].target,
      )
    ) {
      repaint();
      return;
    }
    ids = graph.nodes.map((n) => n.id);
    screen.length = ids.length;
    const indices = new Map(ids.map((id, i) => [id, i]));
    neighbors = ids.map(() => new Set<number>());
    edges = [];
    dashed = [];
    dotted = [];
    for (const e of graph.edges) {
      const a = indices.get(e.source)!,
        b = indices.get(e.target)!;
      neighbors[a].add(b);
      neighbors[b].add(a);
      // 从笔记端起笔，避免同一标签的点线在缩小时形成同心圆。
      const kind = graphEdgeKind(graph.nodes[a], graph.nodes[b]);
      if (kind === "tag") dotted.push(graph.nodes[a].tagKey ? [b, a] : [a, b]);
      else if (kind === "mention") dashed.push([a, b]);
      else edges.push([a, b]);
    }
    const layer = (i: number) => (i === 0 ? 0 : neighbors[0].has(i) ? 1 : 2);
    order = ids
      .map((_, i) => i)
      .sort((a, b) => layer(a) - layer(b) || neighbors[b].size - neighbors[a].size);
    send({
      type: "layout",
      ids,
      edges: edges.concat(dashed, dotted),
      anchor: indices.get(anchorId) ?? 0,
      reduced: reduced.matches,
    });
  }
  function local(e: MouseEvent) {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoomAt(
        Math.exp(
          -Math.sign(e.deltaY) * Math.min(0.35, Math.abs(e.deltaY) * (e.ctrlKey ? 0.012 : 0.002)),
        ),
        local(e),
      );
    },
    { signal, passive: false },
  );
  function release() {
    flushDrag();
    if (drag >= 0 && moved) {
      send({ type: "drag", index: drag, point: null });
      if (reduced.matches) {
        labelsDirty = true;
        repaint();
      }
    }
    drag = -1;
  }
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0 || pointers.size >= 2) return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      origin = local(e);
      pointers.set(e.pointerId, origin);
      if (pointers.size === 2) {
        release();
        moved = true;
        return;
      }
      moved = false;
      drag = hitGraphNode(origin, screen, grid, hover, e.pointerType === "touch");
    },
    { signal },
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      const p = local(e),
        prev = pointers.get(e.pointerId);
      if (!prev) {
        if (pointers.size || e.pointerType === "touch") return;
        const next = hitGraphNode(p, screen, grid, hover);
        if (next !== hover) {
          hover = next;
          canvas.style.cursor = hover < 0 ? "grab" : "pointer";
          repaint();
        }
        return;
      }
      if (!moved && distance(p, origin) < 4) return;
      if (!moved) hover = drag;
      moved = true;
      transition = null;
      autoFit = false;
      pointers.set(e.pointerId, p);
      const other = [...pointers.values()].find((q) => q !== p);
      if (other) {
        zoomAt(
          distance(p, other) / Math.max(1, distance(prev, other)),
          midpoint(prev, other),
          midpoint(p, other),
        );
      } else if (drag < 0) {
        pan.x += p.x - prev.x;
        pan.y += p.y - prev.y;
      } else {
        const point = {
          x: (p.x - width / 2 - pan.x) / scale,
          y: (p.y - height / 2 - pan.y) / scale,
        };
        pendingDrag = point;
        geometryDirty = true;
        coords[drag * 2] = point.x;
        coords[drag * 2 + 1] = point.y;
      }
      if (drag < 0) labelsDirty = true;
      repaint();
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerleave",
    () => {
      if (hover < 0 || pointers.size) return;
      hover = -1;
      repaint();
    },
    { signal },
  );
  function end(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    if (!moved && e.type === "pointerup") {
      const id = ids[drag] ?? null;
      const time = performance.now();
      // 首次选择会为详情腾出空间，第二次点击时节点可能已经移位。
      if (lastTap && time - lastTap.time < 360 && distance(origin, lastTap.point) < 6) {
        actions.open(lastTap.id);
        lastTap = null;
      } else {
        actions.select(id);
        lastTap = id ? { id: noteIds[drag], time, point: origin } : null;
      }
    }
    if (
      moved &&
      drag >= 0 &&
      (e.pointerType === "touch" || e.type !== "pointerup" || !canvas.matches(":hover"))
    ) {
      hover = -1;
      repaint();
    }
    release();
  }
  canvas.addEventListener("pointerup", end, { signal });
  canvas.addEventListener("lostpointercapture", end, { signal });
  canvas.addEventListener("pointercancel", end, { signal });
  canvas.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey) return;
      if (e.key === "Enter") actions.open(noteIds[Math.max(0, selected)]);
      else if (e.key === " ") actions.select(ids[Math.max(0, selected)]);
      else if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) {
        const next =
          selected < 0
            ? 0
            : (selected + (/Right|Down/.test(e.key) ? 1 : -1) + ids.length) % ids.length;
        hover = -1;
        actions.select(ids[next]);
        const p = screen[next];
        if (p && (p.x < 24 || p.x > width - 24 || p.y < 24 || p.y > height - 48)) {
          transition = null;
          labelsDirty = true;
          pan.x += width / 2 - p.x;
          pan.y += height / 2 - p.y;
          autoFit = false;
        }
      } else if (e.key === "+" || e.key === "=") zoom(1.25);
      else if (e.key === "-") zoom(0.8);
      else if (e.key === "0") fit();
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    { signal },
  );
  return {
    update,
    fit,
    zoom,
    select(id: string | null) {
      selected = id ? ids.indexOf(id) : -1;
      hover = -1;
      if (!id) lastTap = null;
      repaint();
    },
    destroy() {
      controller.abort();
      worker.terminate();
      sizeObserver.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);

      canvas.width = canvas.height = 0;
    },
  };
}
