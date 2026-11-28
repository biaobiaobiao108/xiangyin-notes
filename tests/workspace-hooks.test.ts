import { expect, test } from "bun:test";

test("keeps Workspace hooks above conditional returns", async () => {
  const source = await Bun.file("app/workspace.tsx").text();
  const componentStart = source.indexOf("export function Workspace() {");
  expect(componentStart).toBeGreaterThanOrEqual(0);

  const component = source.slice(componentStart);
  const firstEarlyReturn = component.indexOf("\n  if (connectionError)");
  expect(firstEarlyReturn).toBeGreaterThanOrEqual(0);

  const hookPattern =
    /^[ \t]+(?:const\s+[A-Za-z_$][\w$]*(?:\s*:\s*[^=\n]+)?\s*=\s*)?(?:React\.)?use[A-Z][\w$]*\b/gmu;
  const hooksAfterEarlyReturn = [...component.matchAll(hookPattern)]
    .filter((match) => (match.index ?? -1) > firstEarlyReturn)
    .map((match) => match[0].trim());

  expect(hooksAfterEarlyReturn).toEqual([]);
});
