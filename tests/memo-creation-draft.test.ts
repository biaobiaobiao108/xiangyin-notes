import { expect, test } from "bun:test";
import { beginMemoCreationDraft } from "../app/memos/memo-creation-draft";

function draftStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
}

test("recovers independent creation drafts from two tabs and clears only the submitted draft", () => {
  const localStorage = draftStorage();
  const tabA = { localStorage, sessionStorage: draftStorage() };
  const tabB = { localStorage, sessionStorage: draftStorage() };
  const draftA = beginMemoCreationDraft("owner", tabA);
  const draftB = beginMemoCreationDraft("owner", tabB);
  draftA.write("甲");
  draftB.write("乙");
  const reloadedA = beginMemoCreationDraft("owner", tabA);
  expect(reloadedA.initial.markdown).toBe("甲");
  expect(beginMemoCreationDraft("owner", tabB).initial.markdown).toBe("乙");

  const submission = { id: "pending", markdown: "甲" };
  reloadedA.write(submission.markdown, submission);
  expect(beginMemoCreationDraft("owner", tabA).initial.submission).toMatchObject(submission);
  reloadedA.complete(submission);
  expect(beginMemoCreationDraft("owner", tabA).initial.markdown).toBe("");
  expect(beginMemoCreationDraft("owner", tabB).initial.markdown).toBe("乙");
  expect(
    beginMemoCreationDraft("owner", { localStorage, sessionStorage: draftStorage() }).initial
      .markdown,
  ).toBe("乙");
});

test("preserves a legacy creation submission id when restoring it", () => {
  const localStorage = draftStorage();
  const tab = { localStorage, sessionStorage: draftStorage() };
  const submission = { id: "legacy", markdown: "旧草稿", createdAt: 123 };
  localStorage.setItem(
    "xiangying:memo-draft:owner",
    JSON.stringify({ format: "xiangying.memo-submission.v1", ...submission }),
  );
  const recovered = beginMemoCreationDraft("owner", tab);
  expect(recovered.initial.submission).toMatchObject(submission);
  recovered.complete(submission);
  expect(localStorage.getItem("xiangying:memo-draft:owner")).toBeNull();
});

test("a duplicate tab cannot discard an open draft when it submits different text", () => {
  const localStorage = draftStorage();
  const original = { localStorage, sessionStorage: draftStorage() };
  const draft = beginMemoCreationDraft("owner", original);
  draft.write("原标签页");

  const duplicate = { localStorage, sessionStorage: draftStorage() };
  const pointer = "xiangying:memo-draft:owner";
  duplicate.sessionStorage.setItem(pointer, original.sessionStorage.getItem(pointer)!);
  const fork = beginMemoCreationDraft("owner", duplicate);
  expect(fork.initial.markdown).toBe("原标签页");
  const submission = { id: "duplicate", markdown: "复制标签页的新内容" };
  fork.write(submission.markdown, submission);
  fork.complete(submission);
  expect(beginMemoCreationDraft("owner", original).initial.markdown).toBe("原标签页");

  draft.setClosed(true);
  const reloaded = beginMemoCreationDraft("owner", original);
  reloaded.write("重新加载后的内容");
  expect(localStorage.length).toBe(1);
  reloaded.complete({ id: "reloaded", markdown: "重新加载后的内容" });
  expect(localStorage.length).toBe(0);
});

test("falls back to a closed draft after this tab's submitted draft is cleared", () => {
  const localStorage = draftStorage();
  const tabA = { localStorage, sessionStorage: draftStorage() };
  const tabB = { localStorage, sessionStorage: draftStorage() };
  const draftA = beginMemoCreationDraft("owner", tabA);
  const draftB = beginMemoCreationDraft("owner", tabB);
  draftB.write("乙");
  draftB.setClosed(true);
  draftA.write("甲");
  draftA.complete({ id: "甲", markdown: "甲" });

  expect(beginMemoCreationDraft("owner", tabA).initial.markdown).toBe("乙");
});

test("does not take over another tab's open draft when this tab's pointer is stale", () => {
  const localStorage = draftStorage();
  const tabA = { localStorage, sessionStorage: draftStorage() };
  const tabB = { localStorage, sessionStorage: draftStorage() };
  const draftA = beginMemoCreationDraft("owner", tabA);
  const draftB = beginMemoCreationDraft("owner", tabB);
  draftB.write("乙");
  draftA.write("甲");
  draftA.complete({ id: "甲", markdown: "甲" });

  expect(beginMemoCreationDraft("owner", tabA).initial.markdown).toBe("");
  expect(
    beginMemoCreationDraft("owner", { localStorage, sessionStorage: draftStorage() }).initial
      .markdown,
  ).toBe("乙");
});

test("an open draft recovered by a fresh tab does not resurface after editing and submitting", () => {
  const localStorage = draftStorage();
  const original = { localStorage, sessionStorage: draftStorage() };
  beginMemoCreationDraft("owner", original).write("退出前的草稿");

  const recoveryTab = { localStorage, sessionStorage: draftStorage() };
  const recovered = beginMemoCreationDraft("owner", recoveryTab);
  expect(recovered.initial.markdown).toBe("退出前的草稿");
  recovered.write("恢复后编辑");
  recovered.setClosed(true);

  const afterReload = beginMemoCreationDraft("owner", recoveryTab);
  expect(afterReload.initial.markdown).toBe("恢复后编辑");
  const submission = { id: "recovered", markdown: "恢复后编辑" };
  afterReload.write(submission.markdown, submission);
  afterReload.complete(submission);

  expect(
    beginMemoCreationDraft("owner", { localStorage, sessionStorage: draftStorage() }).initial
      .markdown,
  ).toBe("");
  expect(beginMemoCreationDraft("owner", original).initial.markdown).toBe("退出前的草稿");
});

test("fallback recovery leaves a more recent edit by the original tab available", () => {
  const localStorage = draftStorage();
  const original = { localStorage, sessionStorage: draftStorage() };
  const originalDraft = beginMemoCreationDraft("owner", original);
  originalDraft.write("最初的草稿");
  const recovered = beginMemoCreationDraft("owner", {
    localStorage,
    sessionStorage: draftStorage(),
  });
  originalDraft.write("原标签页有了新的修改");

  const submission = { id: "recovered", markdown: "恢复后编辑" };
  recovered.write(submission.markdown, submission);
  recovered.complete(submission);
  expect(
    beginMemoCreationDraft("owner", { localStorage, sessionStorage: draftStorage() }).initial
      .markdown,
  ).toBe("原标签页有了新的修改");
});
