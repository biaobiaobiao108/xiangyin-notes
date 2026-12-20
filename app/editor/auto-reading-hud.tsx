import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Focus, Pause, Play, RotateCcw, X } from "lucide-react";
import { cancelScrollIntent } from "../ui/scroll-intent";
import {
  advanceAutoReadingFrame,
  DIAL_TICK_WIDTH,
  handleReadingKeyDown,
  loadInitialFocusReading,
  loadInitialPresetIndex,
  persistReadingPreference,
  presetIndexForDrag,
  presetIndexForTap,
  READING_SPEED_PRESETS,
  STORAGE_FOCUS_KEY,
  STORAGE_SPEED_KEY,
  stepPresetIndex,
  updateFocalElement,
  type AutoReadingBottomState,
  type AutoReadingHUDProps,
} from "./auto-reading";

export function AutoReadingHUD({ scrollTargetRef, onExit }: AutoReadingHUDProps) {
  const [presetIndex, setPresetIndex] = useState<number>(loadInitialPresetIndex);
  const [focusReading, setFocusReading] = useState<boolean>(loadInitialFocusReading);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragOffsetPx, setDragOffsetPx] = useState<number>(0);
  const dragStartRef = useRef<{ x: number; index: number; moved: boolean } | null>(null);

  const currentPreset = READING_SPEED_PRESETS[presetIndex];
  const speedRef = useRef(currentPreset.rate);
  speedRef.current = currentPreset.rate;

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const focusReadingRef = useRef(focusReading);
  focusReadingRef.current = focusReading;

  const subpixelRef = useRef(0);
  const lastTimeRef = useRef<number | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const bottomStableRef = useRef<AutoReadingBottomState>(null);

  const handleSpeedDown = useCallback(() => {
    setPresetIndex((prev) => {
      const next = stepPresetIndex(prev, -1);
      persistReadingPreference(STORAGE_SPEED_KEY, String(next));
      return next;
    });
  }, []);

  const handleSpeedUp = useCallback(() => {
    setPresetIndex((prev) => {
      const next = stepPresetIndex(prev, 1);
      persistReadingPreference(STORAGE_SPEED_KEY, String(next));
      return next;
    });
  }, []);

  const toggleFocusReading = useCallback(() => {
    setFocusReading((prev) => {
      const next = !prev;
      persistReadingPreference(STORAGE_FOCUS_KEY, String(next));
      updateFocalElement(scrollTargetRef.current, next);
      return next;
    });
  }, [scrollTargetRef]);

  const handleRewind = useCallback(() => {
    const container = scrollTargetRef.current;
    if (!container) return;
    subpixelRef.current = 0;
    lastTimeRef.current = null;
    bottomStableRef.current = null;
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({
      top: 0,
      behavior: reduceMotion || isPlayingRef.current ? "auto" : "smooth",
    });
    updateFocalElement(container, focusReadingRef.current);
  }, [scrollTargetRef]);

  const togglePlay = useCallback(() => {
    setIsPlaying((current) => !current);
  }, []);

  const handleDialPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStartRef.current = {
        x: e.clientX,
        index: presetIndex,
        moved: false,
      };
      setIsDragging(true);
      setDragOffsetPx(0);
    },
    [presetIndex],
  );

  const handleDialPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const deltaX = e.clientX - dragStartRef.current.x;
    if (Math.abs(deltaX) > 3) {
      dragStartRef.current.moved = true;
    }
    setDragOffsetPx(deltaX);

    // 向左拉升高档位、向右拉降低档位；刻度带跟手，指针保持居中。
    setPresetIndex(presetIndexForDrag(dragStartRef.current.index, deltaX));
  }, []);

  const handleDialPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const { x, index, moved } = dragStartRef.current;
    dragStartRef.current = null;
    setIsDragging(false);
    setDragOffsetPx(0);

    if (!moved) {
      const rect = e.currentTarget.getBoundingClientRect();
      const centerX = rect.width / 2;
      const offsetFromCenter = e.clientX - rect.left - centerX;
      const target = presetIndexForTap(index, offsetFromCenter);
      if (target !== index) {
        setPresetIndex(target);
        persistReadingPreference(STORAGE_SPEED_KEY, String(target));
      }
    } else {
      const deltaX = e.clientX - x;
      const finalIndex = presetIndexForDrag(index, deltaX);
      setPresetIndex(finalIndex);
      persistReadingPreference(STORAGE_SPEED_KEY, String(finalIndex));
    }
  }, []);

  const handleDialPointerCancel = useCallback(() => {
    dragStartRef.current = null;
    setIsDragging(false);
    setDragOffsetPx(0);
  }, []);

  useEffect(() => {
    if (!isPlaying) {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      lastTimeRef.current = null;
      return;
    }

    const container = scrollTargetRef.current;
    if (container) {
      cancelScrollIntent(container);
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      if (container.scrollTop >= maxScroll - 2) {
        container.scrollTop = 0;
      }
    }
    bottomStableRef.current = null;
    lastTimeRef.current = null;

    const loop = (timestamp: number) => {
      if (!isPlayingRef.current) {
        lastTimeRef.current = null;
        return;
      }

      const container = scrollTargetRef.current;
      if (!container) {
        animFrameRef.current = requestAnimationFrame(loop);
        return;
      }

      if (lastTimeRef.current === null) {
        lastTimeRef.current = timestamp;
        animFrameRef.current = requestAnimationFrame(loop);
        return;
      }

      const elapsed = Math.min(100, timestamp - lastTimeRef.current);
      lastTimeRef.current = timestamp;

      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const atBottom = container.scrollTop >= maxScroll - 1;
      const frame = advanceAutoReadingFrame({
        scrollTop: container.scrollTop,
        subpixel: subpixelRef.current,
        bottom: bottomStableRef.current,
        maxScroll,
        pxToMove: (speedRef.current * elapsed) / 1000,
        timestamp,
        pendingLayout: atBottom && Boolean(container.querySelector('[data-layout-pending="true"]')),
      });
      container.scrollTop = frame.scrollTop;
      subpixelRef.current = frame.subpixel;
      bottomStableRef.current = frame.bottom;

      if (frame.stop) {
        setIsPlaying(false);
        isPlayingRef.current = false;
        lastTimeRef.current = null;
        bottomStableRef.current = null;
        updateFocalElement(container, focusReadingRef.current);
        return;
      }

      animFrameRef.current = requestAnimationFrame(loop);
    };

    animFrameRef.current = requestAnimationFrame(loop);

    return () => {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      lastTimeRef.current = null;
    };
  }, [isPlaying, scrollTargetRef]);

  // 手动滚动只重置累加器；scroll 事件统一更新焦点段落。
  useEffect(() => {
    const container = scrollTargetRef.current;
    if (!container) return;

    const onManualInput = () => {
      subpixelRef.current = 0;
      lastTimeRef.current = null;
      bottomStableRef.current = null;
    };
    const onScroll = () => {
      updateFocalElement(container, focusReadingRef.current);
    };

    container.addEventListener("wheel", onManualInput, { passive: true });
    container.addEventListener("touchmove", onManualInput, { passive: true });
    container.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    return () => {
      container.removeEventListener("wheel", onManualInput);
      container.removeEventListener("touchmove", onManualInput);
      container.removeEventListener("scroll", onScroll);
      updateFocalElement(container, false);
    };
  }, [scrollTargetRef]);

  // 自动阅读时保持屏幕常亮。
  useEffect(() => {
    let sentinel: { release: () => Promise<void> } | null = null;
    let active = true;

    const requestLock = async () => {
      if (
        typeof navigator !== "undefined" &&
        "wakeLock" in navigator &&
        document.visibilityState === "visible" &&
        active
      ) {
        try {
          const requestedSentinel = await (
            navigator as unknown as {
              wakeLock: { request: (type: string) => Promise<{ release: () => Promise<void> }> };
            }
          ).wakeLock.request("screen");
          if (!active || document.visibilityState !== "visible") {
            await requestedSentinel.release().catch(() => undefined);
            return;
          }
          sentinel = requestedSentinel;
        } catch {
          // Non-fatal if permission not granted
        }
      }
    };

    const releaseLock = async () => {
      if (sentinel) {
        try {
          await sentinel.release();
        } catch {
          // Best-effort release.
        }
        sentinel = null;
      }
    };

    void requestLock();

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void requestLock();
      } else {
        void releaseLock();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      void releaseLock();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      handleReadingKeyDown(event, {
        togglePlay,
        handleSpeedUp,
        handleSpeedDown,
        toggleFocusReading,
        handleRewind,
      });
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, handleSpeedUp, handleSpeedDown, handleRewind, toggleFocusReading]);

  const baseIndex = isDragging && dragStartRef.current ? dragStartRef.current.index : presetIndex;
  const trackOffset = -(baseIndex * DIAL_TICK_WIDTH) + (isDragging ? dragOffsetPx : 0);

  return (
    <div className="auto-reading-hud" role="region" aria-label="自动阅读控制">
      <button
        type="button"
        className="auto-reading-btn auto-reading-btn--icon"
        aria-label="回正到顶部 (Home / R)"
        onClick={handleRewind}
      >
        <RotateCcw size={15} strokeWidth={2} />
      </button>

      <button
        type="button"
        className={`auto-reading-btn auto-reading-btn--icon auto-reading-btn--play ${isPlaying ? "is-playing" : ""}`}
        aria-label={isPlaying ? "暂停滚动 (空格键)" : "继续滚动 (空格键)"}
        aria-pressed={isPlaying}
        onClick={togglePlay}
      >
        {isPlaying ? <Pause size={15} strokeWidth={2.2} /> : <Play size={15} strokeWidth={2.2} />}
      </button>

      <button
        type="button"
        className={`auto-reading-btn auto-reading-btn--icon auto-reading-btn--focus ${focusReading ? "is-active" : ""}`}
        aria-label={focusReading ? "关闭段落聚焦 (F)" : "开启段落聚焦 (F)"}
        aria-pressed={focusReading}
        onClick={toggleFocusReading}
      >
        <Focus size={15} strokeWidth={2} />
      </button>

      <span className="auto-reading-divider" aria-hidden="true" />

      <div className="auto-reading-dial-group" role="group" aria-label="速度调节">
        <button
          type="button"
          className="auto-reading-btn auto-reading-btn--dial-arrow"
          aria-label="减速 (← 或 -)"
          disabled={presetIndex <= 0}
          onClick={handleSpeedDown}
        >
          <ChevronLeft size={14} strokeWidth={2.4} />
        </button>

        <div
          className={`auto-reading-dial ${isDragging ? "is-dragging" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label="阅读速度"
          aria-valuemin={0}
          aria-valuemax={READING_SPEED_PRESETS.length - 1}
          aria-valuenow={presetIndex}
          aria-valuetext={currentPreset.multiplier}
          aria-orientation="horizontal"
          aria-description="拖拽刻度带对准中心指针调节速度"
          onPointerDown={handleDialPointerDown}
          onPointerMove={handleDialPointerMove}
          onPointerUp={handleDialPointerUp}
          onPointerCancel={handleDialPointerCancel}
          onKeyDown={(event) => {
            if (event.key === "Home") {
              event.preventDefault();
              event.stopPropagation();
              setPresetIndex(0);
              persistReadingPreference(STORAGE_SPEED_KEY, "0");
            } else if (event.key === "End") {
              event.preventDefault();
              event.stopPropagation();
              const maxIndex = READING_SPEED_PRESETS.length - 1;
              setPresetIndex(maxIndex);
              persistReadingPreference(STORAGE_SPEED_KEY, String(maxIndex));
            }
          }}
        >
          <div className="auto-reading-dial-needle" aria-hidden="true">
            <span className="auto-reading-dial-needle-pip" />
            <span className="auto-reading-dial-needle-bar" />
          </div>

          <div
            className="auto-reading-dial-track"
            style={{
              transform: `translateX(${trackOffset}px)`,
              transition: isDragging
                ? "none"
                : "transform var(--motion-panel) var(--motion-ease-out)",
            }}
            aria-hidden="true"
          >
            {READING_SPEED_PRESETS.map((preset, i) => (
              <div
                key={preset.multiplier}
                className={`auto-reading-dial-tick ${i === presetIndex ? "is-active" : ""}`}
                style={{ left: `${i * DIAL_TICK_WIDTH}px` }}
              >
                <span className="auto-reading-dial-tick-line" />
              </div>
            ))}
          </div>
          <div className="auto-reading-dial-readout">
            <span className="auto-reading-dial-mult">{currentPreset.multiplier}</span>
          </div>
        </div>

        <button
          type="button"
          className="auto-reading-btn auto-reading-btn--dial-arrow"
          aria-label="加速 (→ 或 +)"
          disabled={presetIndex >= READING_SPEED_PRESETS.length - 1}
          onClick={handleSpeedUp}
        >
          <ChevronRight size={14} strokeWidth={2.4} />
        </button>
      </div>

      <span className="auto-reading-divider" aria-hidden="true" />

      <button
        type="button"
        className="auto-reading-btn auto-reading-btn--exit"
        aria-label="退出自动阅读 (Esc)"
        onClick={onExit}
      >
        <X className="auto-reading-exit-icon" size={16} strokeWidth={2} aria-hidden="true" />
        <span className="auto-reading-exit-label">退出</span>
        <kbd className="auto-reading-kbd">Esc</kbd>
      </button>
    </div>
  );
}
