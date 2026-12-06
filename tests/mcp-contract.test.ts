import { expect, test } from "bun:test";
import { findMcpContract, MCP_CONTRACTS } from "../server/mcp-contract";

test("MCP contract lookups only match registered tool names", () => {
  expect(findMcpContract("save_note upsert 需要什么 expectedVersion 字段")?.tool).toBe("save_note");
  expect(findMcpContract("update_note 覆盖正文要带什么版本字段")?.tool).toBe("update_note");
  expect(findMcpContract("batch_update_notes 的 expectedVersion 是必填吗")?.tool).toBe(
    "batch_update_notes",
  );
  expect(findMcpContract("覆盖已有笔记需要什么版本字段")).toBeUndefined();
  expect(findMcpContract("Rex 怎么关闭窗格")).toBeUndefined();
});

test("save_note contract separates create and upsert requirements", () => {
  const contract = MCP_CONTRACTS.find(({ tool }) => tool === "save_note");
  expect(contract?.fields.find(({ name }) => name === "expectedVersion")?.requiredWhen).toBe(
    "mode=upsert 且目标笔记已存在",
  );
  expect(contract?.text).toContain("新建笔记不需要");
});

test("batch and local edit contracts keep expectedVersion optional", () => {
  for (const tool of ["batch_update_notes", "replace_in_note", "replace_note_section"]) {
    const contract = MCP_CONTRACTS.find((entry) => entry.tool === tool);
    expect(contract?.fields.find(({ name }) => name === "expectedVersion")?.requiredWhen).toBe(
      "可选",
    );
  }
});
