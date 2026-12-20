export type SpeedPreset = {
  rate: number; // 滚动速度 (px/s)
  multiplier: string;
};

// 覆盖 16~80 px/s 自然朗读节奏的十档纯数字倍率梯度
export const READING_SPEED_PRESETS: SpeedPreset[] = [
  { rate: 16, multiplier: "0.5x" },
  { rate: 22, multiplier: "0.7x" },
  { rate: 26, multiplier: "0.8x" },
  { rate: 32, multiplier: "1.0x" },
  { rate: 38, multiplier: "1.2x" },
  { rate: 45, multiplier: "1.4x" },
  { rate: 52, multiplier: "1.6x" },
  { rate: 58, multiplier: "1.8x" },
  { rate: 65, multiplier: "2.0x" },
  { rate: 80, multiplier: "2.5x" },
];

export const STORAGE_SPEED_KEY = "xiangying_auto_reading_preset_index";
export const STORAGE_FOCUS_KEY = "xiangying_auto_reading_focus";
export const DIAL_TICK_WIDTH = 28;

export function clampPresetIndex(index: number) {
  return Math.max(0, Math.min(READING_SPEED_PRESETS.length - 1, index));
}

export function stepPresetIndex(currentIndex: number, delta: number) {
  return clampPresetIndex(currentIndex + delta);
}

export function presetIndexForDrag(
  startIndex: number,
  deltaX: number,
  tickWidth = DIAL_TICK_WIDTH,
) {
  return clampPresetIndex(startIndex - Math.round(deltaX / tickWidth));
}

export function presetIndexForTap(
  currentIndex: number,
  offsetFromCenter: number,
  tickWidth = DIAL_TICK_WIDTH,
) {
  return clampPresetIndex(currentIndex + Math.round(offsetFromCenter / tickWidth));
}

// 存储不可用（隐私模式/配额满）时只影响偏好持久化，当前会话状态仍生效。
export function persistReadingPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 见 persistReadingPreference 定义处的说明。
  }
}

export function loadInitialPresetIndex(): number {
  try {
    const saved = localStorage.getItem(STORAGE_SPEED_KEY);
    if (saved !== null) {
      const parsed = parseInt(saved, 10);
      if (!Number.isNaN(parsed) && parsed >= 0 && parsed < READING_SPEED_PRESETS.length) {
        return parsed;
      }
    }
  } catch {
    // Storage access may be restricted
  }
  return 3; // 默认 1.0x
}

export function loadInitialFocusReading(): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_FOCUS_KEY);
    if (saved !== null) {
      return saved === "true";
    }
  } catch {
    // Storage unavailable; use the default.
  }
  return true; // 默认开启段落聚焦
}

/** 聚焦视口上部 40%（朗读录音时的自然视线）处的正文段落或标题。 */
export function updateFocalElement(container: HTMLElement | null, enabled: boolean) {
  if (!container) return;
  if (!enabled) {
    container.classList.remove("is-focus-reading");
    const current = container.querySelector(".is-reading-focus");
    if (current) current.classList.remove("is-reading-focus");
    return;
  }

  container.classList.add("is-focus-reading");
  const containerRect = container.getBoundingClientRect();
  const focalY = containerRect.top + containerRect.height * 0.4;

  const candidates = container.querySelectorAll<HTMLElement>(".note-title-input, .note-prose > *");
  if (!candidates.length) return;

  // 正文块按文档顺序垂直排列；二分查找避免长文末尾逐块读取布局。
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (candidates[middle].getBoundingClientRect().bottom < focalY) low = middle + 1;
    else high = middle;
  }
  const next = candidates[low] ?? null;
  const before = candidates[low - 1] ?? null;
  const nextRect = next?.getBoundingClientRect();
  let bestElement = next;
  if (!nextRect || nextRect.top > focalY) {
    const beforeRect = before?.getBoundingClientRect();
    const beforeDistance = beforeRect
      ? Math.abs((beforeRect.top + beforeRect.bottom) / 2 - focalY)
      : Infinity;
    const nextDistance = nextRect
      ? Math.abs((nextRect.top + nextRect.bottom) / 2 - focalY)
      : Infinity;
    if (beforeDistance <= nextDistance) bestElement = before;
  }

  const previous = container.querySelector(".is-reading-focus");
  if (previous !== bestElement) {
    if (previous) previous.classList.remove("is-reading-focus");
    if (bestElement) bestElement.classList.add("is-reading-focus");
  }
}

export type AutoReadingBottomState = { maxScroll: number; since: number } | null;

export function advanceAutoReadingFrame({
  scrollTop,
  subpixel,
  bottom,
  maxScroll,
  pxToMove,
  timestamp,
  pendingLayout,
}: {
  scrollTop: number;
  subpixel: number;
  bottom: AutoReadingBottomState;
  maxScroll: number;
  pxToMove: number;
  timestamp: number;
  pendingLayout: boolean;
}) {
  if (scrollTop >= maxScroll - 1) {
    if (pendingLayout) return { scrollTop: maxScroll, subpixel, bottom: null, stop: false };
    if (!bottom || bottom.maxScroll !== maxScroll) {
      return {
        scrollTop: maxScroll,
        subpixel,
        bottom: { maxScroll, since: timestamp },
        stop: false,
      };
    }
    return {
      scrollTop: maxScroll,
      subpixel,
      bottom,
      stop: timestamp - bottom.since >= 320,
    };
  }

  const nextSubpixel = subpixel + pxToMove;
  if (nextSubpixel < 1) return { scrollTop, subpixel: nextSubpixel, bottom: null, stop: false };
  const step = Math.floor(nextSubpixel);
  return {
    scrollTop: Math.min(maxScroll, scrollTop + step),
    subpixel: nextSubpixel - step,
    bottom: null,
    stop: false,
  };
}

export type AutoReadingHUDProps = {
  scrollTargetRef: React.RefObject<HTMLElement | null>;
  onExit?: () => void;
};

type ReadingKeyActions = {
  togglePlay: () => void;
  handleSpeedUp: () => void;
  handleSpeedDown: () => void;
  toggleFocusReading: () => void;
  handleRewind: () => void;
};

type ReadingKeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "isComposing" | "keyCode" | "defaultPrevented" | "repeat" | "preventDefault"
> & { target: EventTarget | null };

function closestTarget(target: EventTarget | null, selector: string) {
  if (
    target &&
    typeof target === "object" &&
    "closest" in target &&
    typeof target.closest === "function"
  ) {
    return target.closest(selector);
  }
  return null;
}

export function handleReadingKeyDown(event: ReadingKeyEvent, actions: ReadingKeyActions) {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return false;

  if (closestTarget(event.target, "dialog[open], [role='dialog'], [role='menu']")) return false;
  if (
    closestTarget(
      event.target,
      "input:not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled]), [contenteditable='true']",
    )
  )
    return false;

  const isSpace = event.code === "Space" || event.key === " ";
  if (
    isSpace &&
    closestTarget(
      event.target,
      "button, a[href], select, [role='button'], [role='menuitem'], [role='option'], [role='switch'], [role='checkbox'], [role='radio']",
    )
  )
    return false;

  if (isSpace) {
    if (event.repeat) return false;
    event.preventDefault();
    actions.togglePlay();
    return true;
  }

  if (event.key === "ArrowUp" || event.key === "ArrowRight" || event.key === "+") {
    event.preventDefault();
    actions.handleSpeedUp();
    return true;
  }

  if (event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "-") {
    event.preventDefault();
    actions.handleSpeedDown();
    return true;
  }

  if (event.key === "f" || event.key === "F") {
    if (event.repeat) return false;
    event.preventDefault();
    actions.toggleFocusReading();
    return true;
  }

  if (event.key === "Home" || event.key === "r" || event.key === "R") {
    if (event.key !== "Home" && event.repeat) return false;
    event.preventDefault();
    actions.handleRewind();
    return true;
  }

  return false;
}
