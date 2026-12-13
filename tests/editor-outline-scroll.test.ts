import { describe, expect, test } from "bun:test";
import {
  activeHeadingIndex,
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

test("viewport navigation reads logarithmically many top-level heading positions", () => {
  let reads = 0;
  const top = (i: number) => {
    reads++;
    return i * 20;
  };
  expect(activeHeadingIndex(10000, top, 175000, true)).toBe(8750);
  expect(reads).toBeLessThanOrEqual(14);
  expect(activeHeadingIndex(3, top, -1, true)).toBe(-1);
  expect(activeHeadingIndex(3, top, 90, true)).toBe(2);
  expect(activeHeadingIndex(0, top, 90, true)).toBe(-1);
});
test("nested or detached headings preserve document-order selection", () => {
  expect(activeHeadingIndex(4, (i) => [10, 50, 20, 60][i], 30, false)).toBe(0);
  expect(activeHeadingIndex(3, (i) => [10, undefined, 70][i], 30, true)).toBe(0);
  expect(activeHeadingIndex(3, (i) => [10, 10, 30][i], 10, true)).toBe(1);
});
