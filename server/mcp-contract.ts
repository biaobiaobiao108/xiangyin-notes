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
  operations: string[];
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
    operations: ["upsert", "更新已有", "覆盖已有", "目标笔记已存在", "已存在"],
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
    operations: ["覆盖完整正文", "全文覆盖", "contentmarkdown", "只改标题"],
    source: "server/mcp-note-tools.ts",
    test: "tests/mcp.test.ts",
  },
  {
    tool: "manage_notes",
    title: "manage_notes 的版本字段",
    text: "manage_notes 批量整理笔记时 expectedVersion 可选；省略时服务端读取当前版本，仍使用乐观锁。",
    fields: [
      {
        name: "expectedVersion",
        type: "正整数",
        requiredWhen: "可选",
        description: "批量项可携带读取时的 version；省略时由服务端读取当前版本。",
      },
    ],
    operations: ["批量", "逐条", "1~50"],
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
    operations: ["替换片段", "oldtext", "newtext", "applytolatest"],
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
    operations: ["替换章节", "替换整节"],
    source: "server/mcp-content-tools.ts",
    test: "tests/mcp.test.ts",
  },
];

function matchesFieldTopic(contract: McpContract, query: string, topic: string | undefined) {
  if (!topic)
    return contract.fields.some(({ name }) =>
      new RegExp(`(?<![a-z0-9_])${name.toLowerCase()}(?![a-z0-9_])`, "u").test(query),
    );
  const text = [contract.title, contract.text, ...contract.fields.map((field) => field.name)]
    .join(" ")
    .toLowerCase();
  return text.includes(topic);
}

function matchesOperation(contract: McpContract, query: string) {
  return contract.operations.some((operation) => query.includes(operation));
}

export function findMcpContracts(query: string, topic?: string) {
  const normalized = query.normalize("NFKC").toLowerCase();
  const toolMatches = MCP_CONTRACTS.filter(({ tool }) =>
    new RegExp(`(?<![a-z0-9_])${tool.toLowerCase()}(?![a-z0-9_])`, "u").test(normalized),
  );
  if (toolMatches.length)
    return toolMatches.filter((contract) => matchesFieldTopic(contract, normalized, topic));
  const matched = MCP_CONTRACTS.filter(
    (contract) =>
      matchesFieldTopic(contract, normalized, topic) && matchesOperation(contract, normalized),
  );
  // Without an explicit tool name, competing contracts are ambiguous; keep searching note evidence.
  return matched.length === 1 ? matched : [];
}
