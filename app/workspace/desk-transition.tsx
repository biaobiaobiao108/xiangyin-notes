import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { parseCssTime } from "../animation";

// 仅保留上一轮已完成的内容，慢请求与连续切换都不重播占位动画。
export function DeskTransition({
  identity,
  pending,
  children,
}: {
  identity: string;
  pending: boolean;
  children: ReactNode;
}) {
  const [, finish] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<{ key: string; content: ReactNode; height: number } | null>(null);
  const previous = last.current;
  const hold = pending && previous;
  const changing = !pending && previous && previous.key !== identity;
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || pending) return;
    const current = node.lastElementChild as HTMLElement;
    const height = current.offsetHeight;
    const before = last.current;
    last.current = { key: identity, content: null, height };
    if (!before || before.key === identity) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !node.animate) {
      finish((v) => v + 1);
      return;
    }
    const styles = getComputedStyle(node);
    const duration = parseCssTime(styles.getPropertyValue("--motion-content"), 180);
    const easing = styles.getPropertyValue("--motion-ease-out").trim() || "ease-out";
    const animations = [
      current.animate(
        [
          {
            opacity: 0,
            transform: "translateY(6px)",
          },
          { opacity: 1, transform: "none" },
        ],
        { duration, easing },
      ),
    ];
    const old = node.firstElementChild;
    if (old && old !== current)
      animations.push(
        old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * 0.75, easing }),
      );
    if (before.height !== height)
      animations.push(
        node.animate(
          [
            { height: before.height + "px", overflow: "hidden" },
            { height: height + "px", overflow: "hidden" },
          ],
          { duration: parseCssTime(styles.getPropertyValue("--motion-layout"), 280), easing },
        ),
      );
    animations[0]!.onfinish = () => finish((v) => v + 1);
    return () => animations.forEach((animation) => animation.cancel());
  }, [identity, pending]);
  useLayoutEffect(() => {
    if (!pending && last.current && box.current) {
      last.current.content = children;
      last.current.height = (box.current.lastElementChild as HTMLElement).offsetHeight;
    }
  });
  return (
    <div className="desk-transition" ref={box} aria-busy={pending}>
      {changing && (
        <div className="desk-out" inert aria-hidden="true">
          {previous.content}
        </div>
      )}
      <div key="active" inert={!!hold} className={hold ? "desk-wait" : undefined}>
        {hold ? previous.content : children}
      </div>
    </div>
  );
}
