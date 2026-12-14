import { expect, test } from "bun:test";
import type { LayoutFrame, LayoutInput } from "../app/editor/graph-model";

const layout = {
  type: "layout",
  ids: ["root", "a", "b"],
  edges: [
    [0, 1],
    [1, 2],
  ],
  anchor: 0,
  reduced: false,
} satisfies LayoutInput;

test("graph suspends hidden layouts, settles once and stays idle until dragged", async () => {
  const worker = new Worker(new URL("../app/editor/graph-worker.ts", import.meta.url));
  const send = (input: LayoutInput) => worker.postMessage(input);
  const frames: LayoutFrame[] = [];
  let settled = Promise.withResolvers<void>();
  worker.onmessage = ({ data }: MessageEvent<LayoutFrame>) => {
    frames.push(data);
    if (data.done) settled.resolve();
  };
  worker.onerror = (event) => settled.reject(new Error(event.message));
  try {
    send({ type: "visibility", hidden: true });
    send(layout);
    await Bun.sleep(100);
    expect(frames).toHaveLength(0);
    send({ type: "visibility", hidden: false });
    await settled.promise;
    const count = frames.length;
    expect(count).toBeGreaterThan(1);
    expect(frames.filter((frame) => frame.done)).toHaveLength(1);
    await Bun.sleep(80);
    expect(frames).toHaveLength(count);

    settled = Promise.withResolvers<void>();
    send({ type: "drag", index: 1, point: { x: 250, y: 50 } });
    await settled.promise;
    expect(Array.from(frames.at(-1)!.positions.slice(2, 4))).toEqual([250, 50]);
    send({ type: "drag", index: 1, point: null });

    frames.length = 0;
    settled = Promise.withResolvers<void>();
    send({ ...layout, ids: [...layout.ids, "c"], edges: [...layout.edges, [2, 3]], reduced: true });
    await settled.promise;
    expect(frames).toHaveLength(1);
    expect(frames[0].positions.length).toBe(8);
    expect(frames[0].positions.every(Number.isFinite)).toBe(true);
  } finally {
    worker.terminate();
  }
});
