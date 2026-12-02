import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cancelScrollIntent, hasScrollIntent, startScrollIntent } from "../app/ui/scroll-intent";

type FrameRequest = { id: number; callback: FrameRequestCallback };
type ScrollProbe = {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
};

const originalFrame = globalThis.requestAnimationFrame;
const originalCancelFrame = globalThis.cancelAnimationFrame;
const originalResizeObserver = globalThis.ResizeObserver;
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

let frames: FrameRequest[] = [];
let frameId = 0;

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  private readonly callback: ResizeObserverCallback;
  private disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe() {}

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    if (!this.disconnected) this.callback([], this as unknown as ResizeObserver);
  }
}

class FakeDocument {
  private listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    const set = this.listeners.get(type) ?? new Set<EventListener>();
    if (typeof listener === "function") set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    if (typeof listener === "function") this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener({} as Event);
  }
}

let fakeDocument: FakeDocument;

function flushFrames(timestamp = 1000) {
  const pending = frames;
  frames = [];
  for (const frame of pending) frame.callback(timestamp);
}

function triggerResize() {
  for (const observer of FakeResizeObserver.instances) observer.trigger();
}

function makeScroller(scrollHeight = 200, clientHeight = 100) {
  return {
    scrollHeight,
    clientHeight,
    scrollTop: 0,
    scrollLeft: 0,
    scrollWidth: 0,
    clientWidth: 0,
  };
}

function asElement(value: ScrollProbe) {
  return value as unknown as HTMLElement;
}

beforeEach(() => {
  frames = [];
  frameId = 0;
  FakeResizeObserver.instances = [];
  fakeDocument = new FakeDocument();
  globalThis.requestAnimationFrame = (callback) => {
    frameId += 1;
    frames.push({ id: frameId, callback });
    return frameId;
  };
  globalThis.cancelAnimationFrame = (id) => {
    frames = frames.filter((frame) => frame.id !== id);
  };
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: fakeDocument,
  });
});

afterEach(() => {
  globalThis.requestAnimationFrame = originalFrame;
  globalThis.cancelAnimationFrame = originalCancelFrame;
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else delete (globalThis as { document?: Document }).document;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
});

describe("scroll intent", () => {
  test("keeps a bottom intent attached when lazy content grows", () => {
    const container = makeScroller();
    startScrollIntent({
      container: asElement(container),
      content: asElement(container),
      behavior: "auto",
      resolveTop: () => container.scrollHeight - container.clientHeight,
    });
    expect(container.scrollTop).toBe(100);

    container.scrollHeight = 600;
    triggerResize();
    flushFrames();

    expect(container.scrollTop).toBe(500);
    expect(hasScrollIntent(asElement(container))).toBe(true);
  });

  test("re-resolves an element intent after content above it changes", () => {
    const container = makeScroller();
    let targetTop = 80;
    startScrollIntent({
      container: asElement(container),
      content: asElement(container),
      behavior: "auto",
      resolveTop: () => targetTop,
    });
    expect(container.scrollTop).toBe(80);

    targetTop = 160;
    triggerResize();
    flushFrames();
    expect(container.scrollTop).toBe(100);

    container.scrollHeight = 400;
    triggerResize();
    flushFrames();
    expect(container.scrollTop).toBe(160);
  });

  test("stops following after user input", async () => {
    const container = makeScroller();
    startScrollIntent({
      container: asElement(container),
      content: asElement(container),
      behavior: "auto",
      resolveTop: () => container.scrollHeight - container.clientHeight,
    });
    expect(hasScrollIntent(asElement(container))).toBe(true);

    await Promise.resolve();
    fakeDocument.dispatch("wheel");
    expect(hasScrollIntent(asElement(container))).toBe(false);

    container.scrollHeight = 600;
    triggerResize();
    flushFrames();
    expect(container.scrollTop).toBe(100);
  });

  test("a newer intent replaces the previous one", () => {
    const first = makeScroller();
    startScrollIntent({
      container: asElement(first),
      content: asElement(first),
      behavior: "auto",
      resolveTop: () => 40,
    });
    startScrollIntent({
      container: asElement(first),
      content: asElement(first),
      behavior: "auto",
      resolveTop: () => 60,
    });
    expect(first.scrollTop).toBe(60);
    expect(hasScrollIntent(asElement(first))).toBe(true);

    cancelScrollIntent(asElement(first));
    expect(hasScrollIntent(asElement(first))).toBe(false);
  });

  test("the initiating key event cannot cancel its own intent", async () => {
    const container = makeScroller();
    startScrollIntent({
      container: asElement(container),
      content: asElement(container),
      behavior: "auto",
      resolveTop: () => 40,
    });

    fakeDocument.dispatch("keydown");
    expect(hasScrollIntent(asElement(container))).toBe(true);

    await Promise.resolve();
    fakeDocument.dispatch("keydown");
    expect(hasScrollIntent(asElement(container))).toBe(false);
  });
});
