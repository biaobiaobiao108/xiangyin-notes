export type McpContractField = {
  name: string;
  type: string;
  requiredWhen?: string;
  description?: string;
};

export type McpContract = {
  tool: string;
  title: string;
  text: string;
  fields: McpContractField[];
  source: string;
  test: string;
};

export const MCP_CONTRACTS: McpContract[] = [
  {
    tool: "save_note",
    title: "save_note 的版本字段",
    text: "save_note 在 mode=upsert 更新已有笔记时必须提供 expectedVersion；新建笔记不需要。",
    fields: [
      {
        name: "expectedVersion",
        type: "正整数",
        requiredWhen: "mode=upsert 且目标笔记已存在",
        description: "读取目标笔记时的 version，用于乐观锁校验。",
      },
    ],
    source: "server/mcp-content-tools.ts",
    test: "tests/mcp.test.ts",
  },
  {
    tool: "update_note",
    title: "update_note 的版本字段",
    text: "update_note 覆盖完整正文时必须提供 expectedVersion；只改标题时不需要。",
    fields: [
      {
        name: "expectedVersion",
        type: "正整数",
        requiredWhen: "写入 contentMarkdown",
        description: "读取目标笔记时的 version，用于乐观锁校验。",
      },
    ],
    source: "server/mcp-note-tools.ts",
    test: "tests/mcp.test.ts",
  },
  {
    tool: "batch_update_notes",
    title: "batch_update_notes 的版本字段",
    text: "batch_update_notes 的 expectedVersion 可选；省略时服务端读取当前版本，仍使用乐观锁。",
    fields: [
      {
        name: "expectedVersion",
        type: "正整数",
        requiredWhen: "可选",
        description: "批量项可携带读取时的 version；省略时由服务端读取当前版本。",
      },
    ],
    source: "server/mcp-note-batch-tools.ts",
    test: "tests/mcp.test.ts",
  },
  {
    tool: "replace_in_note",
    title: "replace_in_note 的版本字段",
    text: "replace_in_note 的 expectedVersion 可选；applyToLatest=true 时会基于服务端最新正文重新查找并替换。",
    fields: [
      {
        name: "expectedVersion",
        type: "正整数",
        requiredWhen: "可选",
        description: "读取目标笔记时的 version；applyToLatest 时忽略调用方的旧版本。",
      },
    ],
    source: "server/mcp-note-edit-tools.ts",
    test: "tests/mcp.test.ts",
  },
  {
    tool: "replace_note_section",
    title: "replace_note_section 的版本字段",
    text: "replace_note_section 的 expectedVersion 可选；建议传入读取时的 version。",
    fields: [
      {
        name: "expectedVersion",
        type: "正整数",
        requiredWhen: "可选",
        description: "读取目标笔记时的 version，用于冲突检测。",
      },
    ],
    source: "server/mcp-content-tools.ts",
    test: "tests/mcp.test.ts",
  },
];

export function findMcpContract(query: string) {
  const normalized = query.normalize("NFKC").toLowerCase();
  return MCP_CONTRACTS.filter(({ tool }) =>
    new RegExp(`(?<![a-z0-9_])${tool.toLowerCase()}(?![a-z0-9_])`, "u").test(normalized),
  ).sort((left, right) => right.tool.length - left.tool.length)[0];
}
