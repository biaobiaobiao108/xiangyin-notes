import {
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

export function attachGraph(canvas: HTMLCanvasElement, actions: Actions) {
  const ctx = canvas.getContext("2d")!;
  const worker = new Worker(
    typeof GRAPH_WORKER_URL === "string" ? GRAPH_WORKER_URL : "/graph-worker.js",
    { type: "module" },
  );
  const send = (message: LayoutInput) => worker.postMessage(message);
  const controller = new AbortController();
  const { signal } = controller;
  let width = 0,
    height = 0,
    scale = 1,
    fitScale = 1,
    pan = { x: 0, y: 0 },
    autoFit = true;
  let selected = -1,
    hover = -1,
    frame = 0,
    busy = false,
    timer = 0;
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
      muted: style.borderTopColor,
      accent: style.borderBottomColor,
      paper: style.backgroundColor,
      font: style.fontFamily,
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
    geometryDirty = true;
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
    const duration = Number.parseFloat(getComputedStyle(canvas).getPropertyValue("--motion-fast"));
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
    moving();
  }
  function moving() {
    busy = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      busy = false;
      repaint();
    }, 130);
    repaint();
  }
  const radius = (i: number) =>
    i === 0 ? 12 : Math.max(3, Math.min(9, (4 + Math.sqrt(neighbors[i].size)) * Math.sqrt(scale)));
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
    const related = (i: number) =>
      focus < 0 || i === focus || neighbors[focus].has(i) || noteIds[focus] === noteIds[i];
    for (const active of [false, true]) {
      if (active && focus < 0) continue;
      ctx.strokeStyle = active ? colors.accent : colors.muted;
      const density = edges.length + dashed.length > 300 ? 0.6 : 1;
      const arrows = new Path2D();
      for (const group of [edges, dashed]) {
        if (!group.length) continue;
        const mention = group === dashed;
        ctx.globalAlpha = active ? 0.92 : focus >= 0 ? 0.11 : density * (mention ? 0.72 : 0.42);
        // 大量加粗的虚线曲线会拖慢画布缩放，提及用颜色和箭头突出方向。
        ctx.lineWidth = active && !mention ? 1.6 : 1;
        ctx.setLineDash(mention ? [5, 4] : []);
        ctx.beginPath();
        for (const [a, b] of group) {
          if ((a === focus || b === focus) !== active) continue;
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
          if (active) {
            if (distance(p, q) < radius(a) + radius(b) + 10) continue;
            const length = distance(from, q);
            const dx = (q.x - from.x) / length,
              dy = (q.y - from.y) / length;
            const x = q.x - (radius(b) + 3) * dx,
              y = q.y - (radius(b) + 3) * dy;
            arrows.moveTo(x - dx * 6 - dy * 3, y - dy * 6 + dx * 3);
            arrows.lineTo(x, y);
            arrows.lineTo(x - dx * 6 + dy * 3, y - dy * 6 - dx * 3);
          }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (active) ctx.stroke(arrows);
    }
    const occupied: { x: number; y: number; w: number; h: number }[] = [
      { x: width / 2, y: height - 38, w: 96, h: 26 },
    ];
    for (const list of grid.values())
      for (const i of list) {
        const { x, y } = screen[i],
          r = radius(i);
        ctx.globalAlpha = related(i) ? 1 : 0.25;
        ctx.fillStyle = !i || focus === i || selected === i ? colors.accent : colors.ink;
        ctx.strokeStyle = colors.paper;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        if (mentions[i]) {
          ctx.strokeStyle = ctx.fillStyle;
          ctx.fillStyle = colors.paper;
          ctx.lineWidth = 1.5;
        }
        ctx.fill();
        ctx.stroke();
        if (i === selected || i === hover || !i) {
          ctx.beginPath();
          ctx.arc(x, y, r + 4, 0, Math.PI * 2);
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = i === selected ? 2 : 1;
          ctx.stroke();
        }
        occupied.push({ x, y, w: r + 2, h: r + 2 });
      }
    ctx.globalAlpha = 1;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const priority = new Set([focus, 0, selected]);
    const labelStart = occupied.length;
    let remaining = Math.max(
      5,
      Math.ceil(((width * height) / 13000) * Math.min(2, scale) * (busy ? 0.4 : 1)),
    );
    for (const i of priority) {
      if (i >= 0) drawLabel(i, true);
    }
    for (const i of order) {
      if (remaining <= 0) break;
      if (!priority.has(i) && related(i)) drawLabel(i, false);
    }
    function drawLabel(i: number, important: boolean) {
      const p = screen[i];
      if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) return;
      const text = labels[i];
      ctx.font = (important ? "600 14px " : "500 12px ") + colors.font;
      const key = String(important) + text;
      let w = measured.get(key);
      if (w === undefined) {
        w = ctx.measureText(text).width / 2 + 4;
        measured.set(key, w);
      }
      const x = Math.max(w, Math.min(width - w, p.x));
      const offset = radius(i) + 15;
      const y = [p.y + offset, p.y - offset].find(
        (candidate) =>
          candidate >= 12 &&
          candidate <= height - 12 &&
          !occupied.some(
            (b, k) =>
              (!important || k === 0 || k >= labelStart) &&
              Math.abs(x - b.x) < w + b.w &&
              Math.abs(candidate - b.y) < 9 + b.h,
          ),
      );
      if (y === undefined) return;
      occupied.push({ x, y, w, h: 10 });
      ctx.strokeStyle = colors.paper;
      ctx.lineWidth = 5;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = important ? colors.accent : colors.ink;
      ctx.fillText(text, x, y);
      remaining--;
    }
  }
  worker.onmessage = ({ data }: MessageEvent<LayoutFrame>) => {
    if (data.positions.length !== ids.length * 2) return;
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
    const indices = new Map(ids.map((id, i) => [id, i]));
    neighbors = ids.map(() => new Set<number>());
    edges = [];
    dashed = [];
    for (const e of graph.edges) {
      const a = indices.get(e.source)!,
        b = indices.get(e.target)!;
      neighbors[a].add(b);
      neighbors[b].add(a);
      (mentions[a] ? dashed : edges).push([a, b]);
    }
    order = ids.map((_, i) => i).sort((a, b) => neighbors[b].size - neighbors[a].size);
    send({
      type: "layout",
      ids,
      edges: edges.concat(dashed),
      anchor: indices.get(anchorId) ?? 0,
      reduced: reduced.matches,
    });
  }
  function hit(point: Point, touch = false) {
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
    return best;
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
    if (drag >= 0 && moved) send({ type: "drag", index: drag, point: null });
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
      drag = hit(origin, e.pointerType === "touch");
    },
    { signal },
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      const p = local(e),
        prev = pointers.get(e.pointerId);
      if (!prev) {
        const next = hit(p);
        if (next !== hover) {
          hover = next;
          canvas.style.cursor = hover < 0 ? "grab" : "pointer";
          repaint();
        }
        return;
      }
      if (!moved && distance(p, origin) < 4) return;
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
      moving();
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerleave",
    () => {
      if (hover < 0) return;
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
      clearTimeout(timer);
      canvas.width = canvas.height = 0;
    },
  };
}
