// Keep the current opacity when a hover or label change interrupts a transition.
export class GraphFade {
  readonly weights = new Map<number, number>();
  private readonly initial = new Map<number, number>();
  private targets = new Set<number>();
  private start = 0;

  set(targets: Set<number>, now: number) {
    if (targets.size === this.targets.size && [...targets].every((i) => this.targets.has(i)))
      return;
    this.initial.clear();
    for (const [i, weight] of this.weights) this.initial.set(i, weight);
    for (const i of targets) if (!this.initial.has(i)) this.initial.set(i, 0);
    this.targets = targets;
    this.start = now;
  }

  advance(now: number, duration: number) {
    if (!this.initial.size) return false;
    const t = duration > 0 ? Math.min(1, (now - this.start) / duration) : 1;
    const progress = t * t * (3 - 2 * t);
    for (const [i, from] of this.initial) {
      const to = this.targets.has(i) ? 1 : 0;
      const value = from + (to - from) * progress;
      if (value > 0) this.weights.set(i, value);
      else this.weights.delete(i);
    }
    if (t === 1) this.initial.clear();
    return t < 1;
  }
}
