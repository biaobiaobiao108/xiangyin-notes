import { useEffectEvent, useLayoutEffect, type RefObject } from "react";

export function useGraphExit(
  ref: RefObject<HTMLElement | null>,
  closing: boolean,
  onExit: () => void,
) {
  const finish = useEffectEvent(onExit);
  useLayoutEffect(() => {
    if (!closing) return;
    const fade = ref.current
      ?.getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition && animation.transitionProperty === "opacity",
      );
    if (!fade) {
      finish();
      return;
    }
    // 快速重新选中会反转过渡，只有仍在退场的面板可以卸载。
    let active = true;
    const complete = () => {
      if (active) finish();
    };
    void fade.finished.then(complete, complete);
    return () => {
      active = false;
    };
  }, [closing, ref]);
}
