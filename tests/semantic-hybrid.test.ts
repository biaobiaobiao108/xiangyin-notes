import { expect, test } from "bun:test";
import { fusePassages } from "../server/semantic-hybrid";

test("fusion keeps enough candidates for the rerank budget", () => {
  const dense = Array.from({ length: 60 }, (_, index) => ({
    id: `note-${Math.floor(index / 6)}`,
    ordinal: index % 6,
  }));
  const fused = fusePassages(dense, []);
  expect(fused).toHaveLength(20);
  expect(new Set(fused.slice(0, 10).map(({ id }) => id)).size).toBe(10);
  const perNote = new Map<string, number>();
  for (const { id } of fused) perNote.set(id, (perNote.get(id) ?? 0) + 1);
  expect([...perNote.values()].every((count) => count === 2)).toBe(true);
});
