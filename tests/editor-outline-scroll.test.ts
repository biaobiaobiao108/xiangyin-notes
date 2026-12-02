import { describe, expect, test } from "bun:test";
import {
  getOutlineHeadingScrollTop,
  reconcileOutlineScrollAnchor,
} from "../app/editor/outline-headings";

function documentWithHeading() {
  let headingTop = 900;
  const scrollBox = {
    scrollTop: 0,
    scrollHeight: 1350,
    clientHeight: 600,
    getBoundingClientRect: () => ({ top: 40 }),
    contains: () => true,
  };
  const root = scrollBox as unknown as HTMLElement;
  const heading = {
    getBoundingClientRect: () => ({ top: 40 + headingTop - scrollBox.scrollTop }),
  } as HTMLElement;
  const targetTop = getOutlineHeadingScrollTop(root, heading);
  root.scrollTop = targetTop;
  return {
    root,
    anchor: { heading, targetTop, scrollTop: root.scrollTop },
    growContentAboveHeading(height: number) {
      headingTop += height;
      scrollBox.scrollHeight += height;
    },
  };
}

describe("outline navigation after landing", () => {
  test("tracks the selected heading when lazy content expands above it at the end of the note", () => {
    const { root, anchor, growContentAboveHeading } = documentWithHeading();
    expect(root.scrollTop).toBe(750);
    expect(reconcileOutlineScrollAnchor(root, anchor)).toBe(true);

    growContentAboveHeading(620);
    expect(reconcileOutlineScrollAnchor(root, anchor)).toBe(true);
    expect(root.scrollTop).toBe(1370);
    expect(reconcileOutlineScrollAnchor(root, anchor)).toBe(true);
  });

  test("hands off to manual scrolling when the heading's document position is unchanged", () => {
    const { root, anchor } = documentWithHeading();
    root.scrollTop -= 300;
    expect(reconcileOutlineScrollAnchor(root, anchor)).toBe(false);
    expect(root.scrollTop).toBe(450);
  });
});
