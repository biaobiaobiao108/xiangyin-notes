import {
  forceSimulation,
  forceLink,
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
const simulation = forceSimulation<Particle>().stop().velocityDecay(0.48).alphaDecay(0.065);
let reduced = false;

function publish(done: boolean) {
  const positions = new Float32Array(particles.length * 2);
  particles.forEach(({ x, y }, i) => {
    positions[i * 2] = x;
    positions[i * 2 + 1] = y;
  });
  self.postMessage({ positions, done } satisfies LayoutFrame, { transfer: [positions.buffer] });
}
simulation.on("tick", () => publish(false)).on("end", () => publish(true));

self.onmessage = ({ data }: MessageEvent<LayoutInput>) => {
  if (data.type === "drag") {
    const node = particles[data.index];
    if (!node) return;
    node.fx = data.point?.x ?? (data.index === 0 ? node.x : null);
    node.fy = data.point?.y ?? (data.index === 0 ? node.y : null);
    if (data.point) Object.assign(node, data.point);
    if (reduced) {
      publish(true);
      return;
    }
    simulation.alpha(Math.max(simulation.alpha(), 0.12)).restart();
    return;
  }
  simulation.stop().force("links", null);
  const old = new Map(particles.map((n) => [n.id, n]));
  const anchor = old.get(data.ids[data.anchor]) ?? { x: 0, y: 0 };
  reduced = data.reduced;
  let added = 0;
  particles = data.ids.map((id, i) => {
    const existing = old.get(id);
    if (existing) return { ...existing, fx: existing.x, fy: existing.y };
    if (!i) return { id, x: 0, y: 0, fx: 0, fy: 0 };
    const angle = i * 2.39996323;
    const radius = 54 * Math.sqrt(++added + 1);
    return { id, x: anchor.x + radius * Math.cos(angle), y: anchor.y + radius * Math.sin(angle) };
  });
  const pairs = new Map<string, { source: number; target: number }>();
  for (const [a, b] of data.edges)
    pairs.set(Math.min(a, b) + ":" + Math.max(a, b), { source: a, target: b });
  simulation
    .nodes(particles)
    .force(
      "links",
      forceLink<Particle, SimulationLinkDatum<Particle>>([...pairs.values()])
        .distance((l) => (l.source === particles[0] || l.target === particles[0] ? 158 : 94))
        .strength(0.12),
    )
    .force("charge", forceManyBody().strength(-720).distanceMax(540))
    .force(
      "collision",
      forceCollide<Particle>((n) => (n === particles[0] ? 64 : 32)),
    )
    .force("x", forceX(0).strength(0.024))
    .force("y", forceY(0).strength(0.024))
    .alpha(1);
  simulation.tick(reduced ? 105 : 18);
  for (const p of particles.slice(1)) {
    p.fx = null;
    p.fy = null;
  }
  publish(reduced);
  if (!reduced) simulation.alpha(0.16).restart();
};
