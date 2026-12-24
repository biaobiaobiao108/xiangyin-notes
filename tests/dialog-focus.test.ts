import { describe, expect, test } from "bun:test";
import { trapDialogTab, type DialogTabEvent } from "../app/ui/dialog-focus";

function fakeElement() {
  return {
    focused: false,
    getClientRects: () => [{}],
    closest: () => null,
    focus() {
      this.focused = true;
    },
  };
}

function setup(count = 3) {
  const elements = Array.from({ length: count }, () => fakeElement());
  const doc = { activeElement: null as unknown };
  const container = {
    ownerDocument: doc,
    querySelectorAll: () => elements,
  };
  const event = (shiftKey = false): DialogTabEvent & { defaultPrevented: boolean } => ({
    key: "Tab",
    shiftKey,
    currentTarget: container as unknown as ParentNode,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  return { elements, doc, container, event };
}

describe("dialog tab trap", () => {
  test("wraps from last to first and from first to last without a body stop", () => {
    const { elements, doc, event } = setup();
    doc.activeElement = elements[2];
    const forward = event();
    expect(trapDialogTab(forward)).toBe(true);
    expect(forward.defaultPrevented).toBe(true);
    expect(elements[0]!.focused).toBe(true);

    doc.activeElement = elements[0];
    const backward = event(true);
    expect(trapDialogTab(backward)).toBe(true);
    expect(elements[2]!.focused).toBe(true);
  });

  test("leaves middle elements to native tab order", () => {
    const { elements, doc, event } = setup();
    doc.activeElement = elements[1];
    const forward = event();
    expect(trapDialogTab(forward)).toBe(false);
    expect(forward.defaultPrevented).toBe(false);
    expect(elements.every((element) => !element.focused)).toBe(true);
  });

  test("recovers when focus is outside the dialog", () => {
    const { elements, doc, event } = setup();
    doc.activeElement = {};
    expect(trapDialogTab(event())).toBe(true);
    expect(elements[0]!.focused).toBe(true);
    doc.activeElement = null;
    expect(trapDialogTab(event(true))).toBe(true);
    expect(elements[2]!.focused).toBe(true);
  });

  test("ignores non-tab keys", () => {
    const { event } = setup();
    const keyEvent = { ...event(), key: "Enter" };
    expect(trapDialogTab(keyEvent)).toBe(false);
    expect(keyEvent.defaultPrevented).toBe(false);
  });

  test("skips tabindex=-1 radio options when wrapping", () => {
    const { elements, doc, event } = setup(2);
    const radio = { ...fakeElement(), tabIndex: -1 };
    elements.push(radio as never);
    doc.activeElement = elements[1];
    expect(trapDialogTab(event())).toBe(true);
    expect(elements[0]!.focused).toBe(true);
    expect(radio.focused).toBe(false);
  });
});
