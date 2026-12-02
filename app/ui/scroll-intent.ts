type ScrollAxis = "x" | "y";

type StartScrollIntentOptions = {
  container: HTMLElement;
  content?: HTMLElement | null;
  resolveTop: () => number | null;
  axis?: ScrollAxis;
  behavior?: ScrollBehavior;
};

type ActiveScrollIntent = {
  cancel: () => void;
};

const activeIntents = new WeakMap<HTMLElement, ActiveScrollIntent>();
const MIN_DURATION = 160;
const MAX_DURATION = 240;
const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "CapsLock",
  "Fn",
  "FnLock",
  "Hyper",
  "Super",
  "Symbol",
  "SymbolLock",
  "OS",
  "AltGraph",
]);

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function easeOutQuart(progress: number) {
  return 1 - Math.pow(1 - progress, 4);
}

export function hasScrollIntent(container: HTMLElement | null | undefined) {
  return Boolean(container && activeIntents.has(container));
}

export function cancelScrollIntent(container: HTMLElement | null | undefined) {
  if (!container) return;
  activeIntents.get(container)?.cancel();
}

/**
 * 让程序化滚动持续跟随一个逻辑目标，直到用户接管或目标消失。
 * 懒加载内容改变布局时重新解析目标，避免停在旧的滚动上限。
 */
export function startScrollIntent({
  container,
  content,
  resolveTop,
  axis = "y",
  behavior = prefersReducedMotion() ? "auto" : "smooth",
}: StartScrollIntentOptions) {
  cancelScrollIntent(container);

  let disposed = false;
  let animating = false;
  let animationFrame: number | null = null;
  let applyFrame: number | null = null;
  let observer: ResizeObserver | null = null;
  const inputListeners: Array<[string, EventListener]> = [];
  const horizontal = axis === "x";

  const readOffset = () => (horizontal ? container.scrollLeft : container.scrollTop);
  const writeOffset = (value: number) => {
    if (horizontal) container.scrollLeft = value;
    else container.scrollTop = value;
  };
  const maxOffset = () =>
    horizontal
      ? Math.max(0, container.scrollWidth - container.clientWidth)
      : Math.max(0, container.scrollHeight - container.clientHeight);
  const resolve = () => {
    const value = resolveTop();
    if (value === null || !Number.isFinite(value)) return null;
    return Math.min(maxOffset(), Math.max(0, value));
  };

  const cancel = () => {
    if (disposed) return;
    disposed = true;
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    if (applyFrame !== null) cancelAnimationFrame(applyFrame);
    animationFrame = null;
    applyFrame = null;
    observer?.disconnect();
    for (const [type, listener] of inputListeners)
      container.removeEventListener(type, listener, true);
    if (activeIntents.get(container)?.cancel === cancel) activeIntents.delete(container);
  };

  const scheduleApply = () => {
    if (disposed || animating || applyFrame !== null) return;
    applyFrame = requestAnimationFrame(() => {
      applyFrame = null;
      if (disposed) return;
      const target = resolve();
      if (target === null) {
        cancel();
        return;
      }
      if (Math.abs(readOffset() - target) >= 1) writeOffset(target);
    });
  };

  const animate = () => {
    const initialTarget = resolve();
    if (initialTarget === null) {
      cancel();
      return;
    }

    const startTop = readOffset();
    if (behavior === "auto" || Math.abs(initialTarget - startTop) < 1) {
      writeOffset(initialTarget);
      return;
    }

    const distance = Math.abs(initialTarget - startTop);
    const duration = Math.min(
      MAX_DURATION,
      Math.max(MIN_DURATION, Math.round(distance * 0.08 + 140)),
    );
    const startTime = performance.now();
    animating = true;

    const step = (now: number) => {
      if (disposed) return;
      const target = resolve();
      if (target === null) {
        cancel();
        return;
      }
      const progress = Math.min(1, (now - startTime) / duration);
      writeOffset(Math.round(startTop + (target - startTop) * easeOutQuart(progress)));
      if (progress < 1) {
        animationFrame = requestAnimationFrame(step);
      } else {
        writeOffset(target);
        animationFrame = null;
        animating = false;
      }
    };

    animationFrame = requestAnimationFrame(step);
  };

  observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => scheduleApply());
  observer?.observe(container);
  if (content && content !== container) observer?.observe(content);

  const onUserInput = () => cancel();
  const onKeyDown = (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (key && MODIFIER_KEYS.has(key)) return;
    cancel();
  };
  const attachInputListeners = () => {
    if (disposed) return;
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      const listener = (type === "keydown" ? onKeyDown : onUserInput) as EventListener;
      container.addEventListener(type, listener, { capture: true, passive: true });
      inputListeners.push([type, listener]);
    }
  };
  // 等当前事件派发结束再注册，避免触发滚动的按键立刻取消新意图。
  if (typeof queueMicrotask === "function") queueMicrotask(attachInputListeners);
  else attachInputListeners();

  activeIntents.set(container, { cancel });
  animate();
  return cancel;
}
