import { describe, expect, test } from "bun:test";
import { computeElementScrollTop, resolveNoteNavigation } from "../app/editor/document-navigation";

function keyEvent(key: string, overrides: Partial<KeyboardEvent> = {}) {
  let prevented = false;
  return {
    event: {
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 0,
      defaultPrevented: false,
      preventDefault() {
        prevented = true;
      },
      ...overrides,
    },
    wasPrevented: () => prevented,
  };
}

describe("note document navigation", () => {
  test("centers targets in the editor scroller and clamps to its bounds", () => {
    const target = {
      getBoundingClientRect: () => ({ top: 600, height: 40 }),
    } as HTMLElement;
    const container = {
      contains: (element: HTMLElement) => element === target,
      getBoundingClientRect: () => ({ top: 100 }),
      clientTop: 2,
      clientHeight: 500,
      scrollHeight: 2000,
      scrollTop: 1000,
    } as unknown as HTMLElement;

    expect(computeElementScrollTop(container, target)).toBe(1268);
    expect(computeElementScrollTop({ ...container, scrollTop: 1900 }, target)).toBe(1500);
  });

  test("Home and End scroll the full note rather than the window or current line", () => {
    const target = {
      scrollHeight: 2400,
      clientHeight: 800,
      scrollTop: 0,
    };
    const home = keyEvent("Home");
    expect(resolveNoteNavigation(home.event, target)).toEqual({ bottom: false, top: 0 });
    const end = keyEvent("End");
    expect(resolveNoteNavigation(end.event, target)).toEqual({ bottom: true });
  });

  test.each([
    { isComposing: true },
    { keyCode: 229 },
    { defaultPrevented: true },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { shiftKey: true },
  ])("preserves IME and modified navigation: %j", (overrides) => {
    for (const key of ["Home", "End", "PageUp", "PageDown"]) {
      const target = { scrollHeight: 2400, clientHeight: 800, scrollTop: 400 };
      const input = keyEvent(key, overrides);
      expect(resolveNoteNavigation(input.event, target)).toBeNull();
      expect(input.wasPrevented()).toBe(false);
    }
  });

  test("PageUp and PageDown move by 85% of the editor viewport", () => {
    const target = {
      scrollHeight: 2400,
      clientHeight: 800,
      scrollTop: 800,
    };
    expect(resolveNoteNavigation(keyEvent("PageUp").event, target)).toEqual({
      bottom: false,
      top: 120,
    });
    expect(resolveNoteNavigation(keyEvent("PageDown").event, target)).toEqual({
      bottom: false,
      top: 1480,
    });
  });

  test("PageDown becomes a bottom intent when it reaches the end", () => {
    const target = { scrollHeight: 2400, clientHeight: 800, scrollTop: 1500 };
    expect(resolveNoteNavigation(keyEvent("PageDown").event, target)).toEqual({ bottom: true });
  });

  test("short notes and other navigation keys", () => {
    const target = { scrollHeight: 200, clientHeight: 800, scrollTop: 0 };
    expect(resolveNoteNavigation(keyEvent("End").event, target)).toEqual({ bottom: true });
    const down = keyEvent("ArrowDown");
    expect(resolveNoteNavigation(down.event, target)).toBeNull();
    expect(down.wasPrevented()).toBe(false);
  });
});
