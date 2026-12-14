import { expect, test } from "bun:test";
import { recordVisit } from "../app/workspace/reading-history";
test("recently opened keeps 30 distinct notes in most recent order", () => {
  const visits = Array.from({ length: 31 }, (_, i) => String(i)).reduce<
    ReturnType<typeof recordVisit>
  >((list, id) => recordVisit(list, id, Number(id)), []);
  expect(visits).toHaveLength(30);
  expect(visits.at(-1)?.id).toBe("1");
  const updated = recordVisit(visits, "4", 42);
  expect(updated[0]).toEqual({ id: "4", at: 42 });
  expect(updated.filter((v) => v.id === "4")).toHaveLength(1);
});
