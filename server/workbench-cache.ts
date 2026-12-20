import type { Database } from "bun:sqlite";

export function reviewEligible(prefix: "" | "old." | "new." = "") {
  return `${prefix}deleted_at IS NULL AND
  (trim(${prefix}title) NOT IN ('','未命名笔记') OR length(trim(${prefix}content_markdown, char(9,10,13,32)))>0)`;
}

export function workbenchRevision(db: Database, key: "review" | "memo-days") {
  return db
    .query<{ value: string }, [string]>("SELECT value FROM app_metadata WHERE key=?")
    .get(key)!.value;
}
