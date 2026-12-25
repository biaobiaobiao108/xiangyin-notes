import {
  forceSimulation,
  forceLink,
  forceRadial,
  forceManyBody,
  forceCollide,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { LayoutInput, LayoutFrame } from "./graph-model";

type Particle = SimulationNodeDatum & { id: string; x: number; y: number };
let particles: Particle[] = [];
const simulation = forceSimulation<Particle>().stop().velocityDecay(0.48);
let reduced = false;

function publish(done: boolean) {
  const positions = new Float32Array(particles.length * 2);
  particles.forEach(({ x, y }, i) => {
    positions[i * 2] = x;
    positions[i * 2 + 1] = y;
  });
  self.postMessage({ positions, done } satisfies LayoutFrame, { transfer: [positions.buffer] });
}

let hidden = false;
let phase: "idle" | "warmup" | "animate" = "idle";
let timer: ReturnType<typeof setTimeout> | undefined;

function cancelTick() {
  clearTimeout(timer);
  timer = undefined;
}

function schedule(delay = 0) {
  if (!hidden && phase !== "idle" && timer === undefined) timer = setTimeout(advance, delay);
}

function advance() {
  timer = undefined;
  const start = performance.now();
  // Yield during reduced-motion layout so visibility changes and newer graphs can interrupt it.
  do {
    simulation.tick();
    const alpha = simulation.alpha();
    const done =
      alpha <= simulation.alphaMin() ||
      (alpha < 0.02 && particles.every((p) => Math.abs(p.vx ?? 0) + Math.abs(p.vy ?? 0) < 0.05));
    if (done || phase !== "warmup" || (!reduced && alpha < 0.25)) {
      if (phase === "warmup") {
        for (let i = 1; i < particles.length; i++) {
          particles[i].fx = null;
          particles[i].fy = null;
        }
      }
      phase = done ? "idle" : "animate";
      publish(done);
      schedule(Math.max(0, 16 - (performance.now() - start)));
      return;
    }
  } while (performance.now() - start < 16);
  schedule();
}

self.onmessage = ({ data }: MessageEvent<LayoutInput>) => {
  if (data.type === "visibility") {
    hidden = data.hidden;
    if (hidden) cancelTick();
    else schedule();
    return;
  }
  if (data.type === "drag") {
    const node = particles[data.index];
    if (!node) return;
    node.fx = data.point?.x ?? (data.index === 0 ? node.x : null);
    node.fy = data.point?.y ?? (data.index === 0 ? node.y : null);
    if (data.point) Object.assign(node, data.point);
    if (reduced || particles.length === 1) {
      if (data.point && phase === "idle" && !hidden) publish(true);
      return;
    }
    simulation.alpha(Math.max(simulation.alpha(), 0.12));
    if (phase === "idle") phase = "animate";
    schedule();
    return;
  }
  cancelTick();
  simulation.force("links", null);
  const old = new Map<string, Particle>();
  for (const particle of particles) old.set(particle.id, particle);
  const anchor = old.get(data.ids[data.anchor]) ?? { x: 0, y: 0 };
  reduced = data.reduced;
  const direct = new Set<number>();
  for (const [a, b] of data.edges) if (!a || !b) direct.add(a || b);
  const parents = new Map<number, number>();
  for (const [a, b] of data.edges) {
    if (direct.has(a) && b && !direct.has(b)) parents.set(b, a);
    if (direct.has(b) && a && !direct.has(a)) parents.set(a, b);
  }
  let added = 0;
  particles = data.ids.map((id, i) => {
    const existing = old.get(id);
    if (existing) return { ...existing, fx: existing.x, fy: existing.y };
    if (!i) return { id, x: 0, y: 0, fx: 0, fy: 0 };
    const angle = i * 2.39996323;
    const radius = 54 * Math.sqrt(++added + 1);
    return { id, x: anchor.x + radius * Math.cos(angle), y: anchor.y + radius * Math.sin(angle) };
  });
  for (const [index, parent] of parents) {
    const node = particles[index];
    if (old.has(node.id)) continue;
    const origin = particles[parent];
    const angle = index * 2.39996323;
    node.x = origin.x * 1.6 + 64 * Math.cos(angle);
    node.y = origin.y * 1.6 + 64 * Math.sin(angle);
  }
  // Warmup consumes about 20% of the steps. Leave ~62 visible frames at 60 Hz.
  const steps = reduced ? (particles.length <= 100 ? 48 : particles.length <= 500 ? 54 : 72) : 78;
  simulation.alphaDecay(1 - Math.pow(simulation.alphaMin(), 1 / steps));
  const pairs = new Map<number, { source: number; target: number }>();
  for (const [a, b] of data.edges)
    pairs.set(Math.min(a, b) * particles.length + Math.max(a, b), { source: a, target: b });
  const firstRadius = Math.max(158, Math.sqrt(particles.length) * 15);
  simulation
    .nodes(particles)
    .force(
      "links",
      forceLink<Particle, SimulationLinkDatum<Particle>>([...pairs.values()])
        .distance((l) =>
          l.source === particles[0] || l.target === particles[0] ? firstRadius : 94,
        )
        .strength((l) => (l.source === particles[0] || l.target === particles[0] ? 0.24 : 0.12)),
    )
    .force(
      "layers",
      forceRadial<Particle>((_, i) => (direct.has(i) ? firstRadius : firstRadius * 2)).strength(
        (_, i) => (direct.has(i) ? 0.6 : 0.012),
      ),
    )
    .force("charge", forceManyBody().strength(-720).distanceMax(540))
    .force(
      "collision",
      forceCollide<Particle>((n) => (n === particles[0] ? 64 : 32)),
    )
    .force("x", forceX(0).strength(0.024))
    .force("y", forceY(0).strength(0.024))
    .alpha(1);
  phase = "warmup";
  if (particles.length <= 1) simulation.alpha(0);
  schedule();
};
