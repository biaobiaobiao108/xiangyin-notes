import { expect, test } from "bun:test";
import { findMcpContracts, MCP_CONTRACTS } from "../server/mcp-contract";

const toolNames = (query: string, topic?: string) =>
  findMcpContracts(query, topic).map(({ tool }) => tool);

test("MCP contract lookups require the asked field and operation", () => {
  expect(toolNames("save_note upsert 需要什么 expectedVersion 字段", "expectedversion")).toEqual([
    "save_note",
  ]);
  expect(toolNames("update_note 覆盖正文要带什么版本字段", "版本")).toEqual(["update_note"]);
  expect(toolNames("save_note 和 manage_notes 的版本字段分别是否必填", "版本").sort()).toEqual([
    "manage_notes",
    "save_note",
  ]);
  expect(toolNames("manage_notes 的 expectedVersion 是必填吗")).toEqual(["manage_notes"]);
  expect(toolNames("save_note 的 allowDuplicateTitle 是干什么的")).toEqual([]);
  expect(toolNames("save_note 要提供什么密码字段", "密码")).toEqual([]);
  expect(toolNames("batch_update_notes 的 expectedVersion 是必填吗")).toEqual([]);
  expect(toolNames("不是 manage_notes，是 save_note 的版本字段", "版本")).toEqual(["save_note"]);
  expect(toolNames("Rex 怎么关闭窗格")).toEqual([]);
});

test("MCP contracts without a tool name require one unambiguous operation", () => {
  expect(toolNames("象映 MCP 更新已存在的笔记需要提供什么版本字段", "版本")).toEqual(["save_note"]);
  expect(toolNames("批量更新笔记需要什么版本字段", "版本")).toEqual(["manage_notes"]);
  expect(toolNames("替换片段需要什么版本字段", "版本")).toEqual(["replace_in_note"]);
  expect(toolNames("更新笔记需要什么版本字段", "版本")).toEqual([]);
  expect(toolNames("覆盖已有笔记需要什么版本字段", "版本")).toEqual(["save_note"]);
  expect(toolNames("象映 MCP 批量加标签需要什么版本字段", "版本")).toEqual(["manage_notes"]);
  expect(toolNames("象映 MCP 如何批量更新笔记正文，需要什么版本字段", "版本")).toEqual([]);
  expect(toolNames("已有笔记做 upsert，除了正文还要填什么字段")).toEqual(["save_note"]);
});

test("MCP contracts do not route another product's question", () => {
  expect(toolNames("只用 Obsidian，批量加标签需要什么版本字段", "版本")).toEqual([]);
  expect(toolNames("只用飞书，批量加标签需要什么版本字段", "版本")).toEqual([]);
  expect(toolNames("不是象映，批量加标签需要什么版本字段", "版本")).toEqual([]);
  expect(toolNames("save_note 如何批量更新正文需要什么版本字段", "版本")).toEqual([]);
});

test("save_note contract separates create and upsert requirements", () => {
  const contract = MCP_CONTRACTS.find(({ tool }) => tool === "save_note");
  expect(contract?.fields.find(({ name }) => name === "expectedVersion")?.requiredWhen).toBe(
    "mode=upsert 且目标笔记已存在",
  );
  expect(contract?.text).toContain("新建笔记不需要");
});

test("batch and local edit contracts keep expectedVersion optional", () => {
  for (const tool of ["manage_notes", "replace_in_note", "replace_note_section"]) {
    const contract = MCP_CONTRACTS.find((entry) => entry.tool === tool);
    expect(contract?.fields.find(({ name }) => name === "expectedVersion")?.requiredWhen).toBe(
      "可选",
    );
  }
});
