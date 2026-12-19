import assert from "node:assert/strict";
import { offsetsForRows, type VirtualNoteListRow } from "../app/workspace/virtual-note-list-layout";

for (const count of [10000, 50000]) {
  const rows = Array.from({ length: count }, (_, index): VirtualNoteListRow => {
    const id = String(index);
    return {
      kind: "note",
      id,
      note: {
        id,
        title: id,
        preview: "",
        tags: [],
        thumbnail: null,
        notebookId: "1",
        notebookName: "",
        isFavorite: false,
        deletedAt: null,
        version: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    };
  });
  const heights = new Map<string, number>();
  for (let i = 0; i < count; i += 2) heights.set(rows[i]!.id, 100);
  const samples: number[] = [];
  for (let i = -20; i < 100; i++) {
    const delta = i % 2;
    heights.set("0", 100 + delta);
    const start = performance.now();
    const offsets = offsetsForRows(rows, heights);
    const elapsed = performance.now() - start;
    assert.equal(offsets[count], 110 * count + delta);
    if (i >= 0) samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  console.log(count, "rows, 50% measured, full rebuild (ms)", {
    p50: samples[49],
    p95: samples[94],
  });
}
