import { describe, expect, test } from "bun:test";
import {
  getCommandMenuShortcutLabel,
  isApplePlatform,
  matchesCommandMenuShortcut,
} from "../app/platform";
import { handleWorkspaceKeyDown } from "../app/workspace/actions/use-workspace-shortcuts";

describe("workspace shortcuts Escape handling", () => {
  test("exits auto-reading mode before focus mode, outline, and card editing on Escape", () => {
    const actions: string[] = [];
    const fakeEvent = {
      key: "Escape",
      defaultPrevented: true,
      preventDefault() {
        actions.push("prevent");
      },
      target: {
        closest: () => null,
      },
    } as any;

    handleWorkspaceKeyDown(fakeEvent, {
      focusMode: true,
      autoReadingMode: true,
      hasModalOpen: false,
      outlineOpen: true,
      isCardEditing: true,
      hasSelection: true,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        exitFocusMode() {
          actions.push("focus");
        },
        closeOutline() {
          actions.push("outline");
        },
        onExitCardEditing() {
          actions.push("card-edit");
        },
        clearSelection() {
          actions.push("selection");
        },
        openCommandMenu() {},
        exitAutoReadingMode() {
          actions.push("auto-reading");
        },
      },
    });

    expect(actions).toEqual(["prevent", "auto-reading"]);
  });

  test("an open outline respects IME, modal and focus-mode precedence", () => {
    const actions: string[] = [];
    const context = {
      focusMode: false,
      hasModalOpen: false,
      outlineOpen: true,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        openCommandMenu() {},
        exitFocusMode() {
          actions.push("focus");
        },
        closeOutline() {
          actions.push("outline");
        },
      },
    };
    const event = {
      key: "Escape",
      defaultPrevented: true,
      isComposing: false,
      keyCode: 27,
      preventDefault() {
        actions.push("prevent");
      },
    } as KeyboardEvent;

    handleWorkspaceKeyDown({ ...event, isComposing: true } as KeyboardEvent, context);
    handleWorkspaceKeyDown({ ...event, keyCode: 229 } as KeyboardEvent, context);
    handleWorkspaceKeyDown(event, { ...context, hasModalOpen: true });
    expect(actions).toEqual([]);

    handleWorkspaceKeyDown(event, { ...context, focusMode: true });
    expect(actions).toEqual(["prevent", "focus"]);
    actions.length = 0;
    handleWorkspaceKeyDown(event, context);
    expect(actions).toEqual(["prevent", "outline"]);
  });

  test("exits focus mode even when defaultPrevented is true (e.g. from ProseMirror in note body)", () => {
    let focusExited = false;
    let defaultPreventedCalled = false;

    const fakeEvent = {
      key: "Escape",
      defaultPrevented: true, // ProseMirror called preventDefault in captureKeyDown
      preventDefault() {
        defaultPreventedCalled = true;
      },
      target: {
        closest: () => null,
      },
    } as any;

    handleWorkspaceKeyDown(fakeEvent, {
      focusMode: true,
      hasModalOpen: false,
      outlineOpen: false,
      isCardEditing: false,
      hasSelection: false,
      handlers: {
        toggleSidebar: () => {},
        toggleFocusMode: () => {},
        toggleTypewriterMode: () => {},
        exitFocusMode: () => {
          focusExited = true;
        },
        openCommandMenu: () => {},
      },
    });

    expect(focusExited).toBe(true);
    expect(defaultPreventedCalled).toBe(true);
  });

  test("exits card editing when in card edit mode", () => {
    let cardEditingExited = false;

    const fakeEvent = {
      key: "Escape",
      defaultPrevented: true,
      preventDefault() {},
      target: {
        closest: () => null,
      },
    } as any;

    handleWorkspaceKeyDown(fakeEvent, {
      focusMode: false,
      hasModalOpen: false,
      outlineOpen: false,
      isCardEditing: true,
      hasSelection: false,
      handlers: {
        toggleSidebar: () => {},
        toggleFocusMode: () => {},
        toggleTypewriterMode: () => {},
        exitFocusMode: () => {},
        openCommandMenu: () => {},
        onExitCardEditing: () => {
          cardEditingExited = true;
        },
      },
    });

    expect(cardEditingExited).toBe(true);
  });

  test("closes outline first before exiting card editing", () => {
    let outlineClosed = false;
    let cardEditingExited = false;

    const fakeEvent = {
      key: "Escape",
      defaultPrevented: true,
      preventDefault() {},
      target: {
        closest: () => null,
      },
    } as any;

    handleWorkspaceKeyDown(fakeEvent, {
      focusMode: false,
      hasModalOpen: false,
      outlineOpen: true,
      isCardEditing: true,
      hasSelection: false,
      handlers: {
        toggleSidebar: () => {},
        toggleFocusMode: () => {},
        toggleTypewriterMode: () => {},
        exitFocusMode: () => {},
        openCommandMenu: () => {},
        closeOutline: () => {
          outlineClosed = true;
        },
        onExitCardEditing: () => {
          cardEditingExited = true;
        },
      },
    });

    expect(outlineClosed).toBe(true);
    expect(cardEditingExited).toBe(false);
  });

  test("returns focus to list when Escape is pressed inside editor and no overlay is open", () => {
    let listFocusReturned = false;
    const fakeEvent = {
      key: "Escape",
      defaultPrevented: false,
      preventDefault() {},
      target: {
        closest: () => null,
      },
    } as any;

    const originalDocument = (globalThis as unknown as { document?: unknown }).document;
    try {
      (globalThis as unknown as { document: unknown }).document = {
        activeElement: {
          closest: (sel: string) => (sel === ".editor-panel" ? true : null),
        },
      };

      handleWorkspaceKeyDown(fakeEvent, {
        focusMode: false,
        hasModalOpen: false,
        outlineOpen: false,
        isCardEditing: false,
        hasSelection: false,
        handlers: {
          toggleSidebar: () => {},
          toggleFocusMode: () => {},
          toggleTypewriterMode: () => {},
          exitFocusMode: () => {},
          openCommandMenu: () => {},
          returnFocusToList: () => {
            listFocusReturned = true;
          },
        },
      });

      expect(listFocusReturned).toBe(true);
    } finally {
      (globalThis as unknown as { document?: unknown }).document = originalDocument;
    }
  });

  test("ignores Escape when user is composing in IME", () => {
    let focusExited = false;

    const fakeEvent = {
      key: "Escape",
      isComposing: true,
      keyCode: 229,
      defaultPrevented: true,
      preventDefault() {},
      target: {
        closest: () => null,
      },
    } as any;

    handleWorkspaceKeyDown(fakeEvent, {
      focusMode: true,
      hasModalOpen: false,
      handlers: {
        toggleSidebar: () => {},
        toggleFocusMode: () => {},
        toggleTypewriterMode: () => {},
        exitFocusMode: () => {
          focusExited = true;
        },
        openCommandMenu: () => {},
      },
    });

    expect(focusExited).toBe(false);
  });

  test("does not intercept Escape when a modal dialog is open", () => {
    let focusExited = false;

    const fakeEvent = {
      key: "Escape",
      defaultPrevented: false,
      preventDefault() {},
      target: {
        closest: () => null,
      },
    } as any;

    handleWorkspaceKeyDown(fakeEvent, {
      focusMode: true,
      hasModalOpen: true,
      handlers: {
        toggleSidebar: () => {},
        toggleFocusMode: () => {},
        toggleTypewriterMode: () => {},
        exitFocusMode: () => {
          focusExited = true;
        },
        openCommandMenu: () => {},
      },
    });

    expect(focusExited).toBe(false);
  });
});

describe("workspace shortcuts on macOS keyboard layouts", () => {
  test("recognizes Option+Shift+R by physical key to toggle auto-reading", () => {
    let autoReadingToggled = false;
    let defaultPrevented = false;
    const event = {
      key: "‰",
      code: "KeyR",
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {
        defaultPrevented = true;
      },
    } as any;

    handleWorkspaceKeyDown(event, {
      focusMode: false,
      hasModalOpen: false,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        toggleAutoReadingMode() {
          autoReadingToggled = true;
        },
        exitFocusMode() {},
        openCommandMenu() {},
      },
    });

    expect(autoReadingToggled).toBe(true);
    expect(defaultPrevented).toBe(true);
  });

  test("does not toggle auto-reading when the current layout does not support it", () => {
    let autoReadingToggled = false;
    let defaultPrevented = false;
    const event = {
      key: "R",
      code: "KeyR",
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {
        defaultPrevented = true;
      },
    } as any;

    handleWorkspaceKeyDown(event, {
      focusMode: false,
      hasModalOpen: false,
      autoReadingAvailable: false,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        toggleAutoReadingMode() {
          autoReadingToggled = true;
        },
        exitFocusMode() {},
        openCommandMenu() {},
      },
    });

    expect(autoReadingToggled).toBe(false);
    expect(defaultPrevented).toBe(false);
  });

  test("recognizes Option+V by physical key when Safari reports an alternate character", () => {
    let layoutToggled = false;
    let defaultPrevented = false;
    const event = {
      key: "√",
      code: "KeyV",
      altKey: true,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {
        defaultPrevented = true;
      },
    } as any;

    handleWorkspaceKeyDown(event, {
      focusMode: false,
      hasModalOpen: false,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        exitFocusMode() {},
        openCommandMenu() {},
        toggleViewLayout() {
          layoutToggled = true;
        },
      },
    });

    expect(layoutToggled).toBe(true);
    expect(defaultPrevented).toBe(true);
  });

  test("recognizes Option+Shift+T by physical key when Safari reports an alternate character", () => {
    let typewriterToggled = false;
    let defaultPrevented = false;
    const event = {
      key: "™",
      code: "KeyT",
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {
        defaultPrevented = true;
      },
    } as any;

    handleWorkspaceKeyDown(event, {
      focusMode: false,
      hasModalOpen: false,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {
          typewriterToggled = true;
        },
        exitFocusMode() {},
        openCommandMenu() {},
      },
    });

    expect(typewriterToggled).toBe(true);
    expect(defaultPrevented).toBe(true);
  });
});

describe("command menu shortcut", () => {
  test("shows Command+K on Apple platforms and Alt+K elsewhere", () => {
    expect(getCommandMenuShortcutLabel(true)).toBe("⌘K");
    expect(getCommandMenuShortcutLabel(false)).toBe("Alt+K");
  });

  test("uses the platform-specific modifier for the K shortcut", () => {
    const base = {
      key: "k",
      code: "KeyK",
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    };

    expect(matchesCommandMenuShortcut({ ...base, metaKey: true }, true)).toBe(true);
    expect(matchesCommandMenuShortcut({ ...base, ctrlKey: true }, true)).toBe(false);
    expect(matchesCommandMenuShortcut({ ...base, altKey: true }, true)).toBe(false);
    expect(matchesCommandMenuShortcut({ ...base, altKey: true }, false)).toBe(true);
    expect(matchesCommandMenuShortcut({ ...base, ctrlKey: true }, false)).toBe(false);
    expect(matchesCommandMenuShortcut({ ...base, metaKey: true }, false)).toBe(false);
    expect(matchesCommandMenuShortcut({ ...base, shiftKey: true, metaKey: true }, true)).toBe(
      false,
    );
    expect(matchesCommandMenuShortcut({ ...base, shiftKey: true, altKey: true }, false)).toBe(
      false,
    );
  });

  test("recognizes the physical K key when the layout reports an alternate symbol", () => {
    const event = {
      key: "˚",
      code: "KeyK",
      shiftKey: false,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
    };
    expect(matchesCommandMenuShortcut(event, false)).toBe(true);
  });

  test("opens the menu from the current platform's primary chord", () => {
    let opened = false;
    let prevented = false;
    const event = {
      key: "k",
      code: "KeyK",
      shiftKey: false,
      altKey: !isApplePlatform,
      ctrlKey: false,
      metaKey: isApplePlatform,
      defaultPrevented: false,
      preventDefault() {
        prevented = true;
      },
    } as KeyboardEvent;

    handleWorkspaceKeyDown(event, {
      focusMode: false,
      hasModalOpen: false,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        exitFocusMode() {},
        openCommandMenu() {
          opened = true;
        },
      },
    });

    expect(opened).toBe(true);
    expect(prevented).toBe(true);
  });

  test("does not open the menu with Ctrl+K or Alt+/", () => {
    let opened = 0;
    let prevented = 0;
    const context = {
      focusMode: false,
      hasModalOpen: false,
      handlers: {
        toggleSidebar() {},
        toggleFocusMode() {},
        toggleTypewriterMode() {},
        exitFocusMode() {},
        openCommandMenu() {
          opened++;
        },
      },
    };
    const base = {
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {
        prevented++;
      },
    };

    handleWorkspaceKeyDown(
      { ...base, key: "k", code: "KeyK", ctrlKey: true } as KeyboardEvent,
      context,
    );
    handleWorkspaceKeyDown(
      { ...base, key: "/", code: "Slash", altKey: true } as KeyboardEvent,
      context,
    );

    expect(opened).toBe(0);
    expect(prevented).toBe(0);
  });
});

test("Ctrl/Cmd+F opens replace and respects modal and composition state", () => {
  let opened = 0;
  let prevented = 0;
  const context = {
    focusMode: false,
    hasModalOpen: false,
    handlers: {
      toggleSidebar() {},
      toggleFocusMode() {},
      toggleTypewriterMode() {},
      exitFocusMode() {},
      openCommandMenu() {},
      openReplace() {
        opened++;
      },
    },
  };
  const event = {
    key: "f",
    code: "KeyF",
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    preventDefault() {
      prevented++;
    },
  } as KeyboardEvent;
  handleWorkspaceKeyDown(event, context);
  handleWorkspaceKeyDown({ ...event, ctrlKey: false, metaKey: true } as KeyboardEvent, context);
  handleWorkspaceKeyDown({ ...event, isComposing: true } as KeyboardEvent, context);
  handleWorkspaceKeyDown({ ...event, keyCode: 229 } as KeyboardEvent, context);
  handleWorkspaceKeyDown(event, { ...context, hasModalOpen: true });
  expect(opened).toBe(2);
  expect(prevented).toBe(2);
});
