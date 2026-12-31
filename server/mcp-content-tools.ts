import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { first, NOTE_CONTENT_MAX_LENGTH } from "./core";
import { KANBAN_STATUSES } from "./kanban";
import { VALID_NOTEBOOK_ICONS } from "./notebooks";
import { getMarkdownOutline, locateMarkdownSection } from "./mcp-sections";
import {
  noteTagsSchema,
  validMcpTags,
  invalidMcpTagsError,
  withSaveLock,
  appendMarkdownTags,
  conciseWriteNote,
  mcpOperationError,
  isDeletedNote,
  noteInTrashError,
  noteWriteError,
  readMcpNote,
  saveMcpNotebook,
  createMcpNote,
  updateMcpNote,
  noteByTitle,
  resolveNotebook,
  type McpToolContext,
} from "./mcp-helpers";

const MAX_OUTLINE_HEADINGS = 500;

export function registerMcpContentTools(
  server: McpServer,
  { options, user, responseValue }: McpToolContext,
) {
  server.registerTool(
    "ensure_notebook",
    {
      annotations: { openWorldHint: false },
      title: "确保笔记本存在",
      description: "按名称幂等获取或创建笔记本；已有笔记本不修改颜色和图标，返回 created 标记。",
      inputSchema: z
        .object({
          name: z.string().trim().min(1).max(40),
          color: z.string().optional(),
          icon: z.enum(VALID_NOTEBOOK_ICONS).optional(),
        })
        .strict(),
    },
    ({ name, color, icon }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      const existing = resolveNotebook(options, user, { notebookName: name });
      if (existing.notebook) return responseValue({ notebook: existing.notebook, created: false });
      const created = saveMcpNotebook(options, user, { name, color, icon });
      if (!("error" in created)) return responseValue({ ...created, created: true });
      if (created.error.code === "NOTEBOOK_EXISTS") {
        const existing = resolveNotebook(options, user, { notebookName: name });
        if (existing.notebook)
          return responseValue({ notebook: existing.notebook, created: false });
      }
      return mcpOperationError(created.error);
    },
  );

  server.registerTool(
    "save_note",
    {
      annotations: { destructiveHint: true, openWorldHint: false },
      title: "保存笔记",
      description:
        "一次定位或创建笔记本并保存。mode 默认 create，同笔记本已有同标题报 NOTE_EXISTS（除非 allowDuplicateTitle=true）；create 模式省略笔记本放入收件箱；upsert 必须指定笔记本，按标题匹配，更新需 expectedVersion，多篇拒绝。可传 kanbanStatus 在新建时直接加入看板。标题匹配忽略 ASCII 大小写，裁剪查询参数首尾空白。图片仅接受 HTTPS 地址或当前用户可用于该笔记的已上传附件，MCP 不上传图片。",
      inputSchema: z
        .object({
          title: z.string().trim().min(1).max(200),
          contentMarkdown: z
            .string()
            .max(NOTE_CONTENT_MAX_LENGTH)
            .optional()
            .describe("Markdown 正文，省略时为空正文；最多 1,000,000 个 UTF-16 code units"),
          notebook: z
            .object({
              notebookId: z.string().min(1).max(200).optional(),
              notebookName: z.string().trim().min(1).max(40).optional(),
              createIfMissing: z.boolean().optional(),
            })
            .strict()
            .optional(),
          tags: noteTagsSchema.optional(),
          kanbanStatus: z
            .enum(KANBAN_STATUSES)
            .optional()
            .describe("新建笔记时加入指定看板列，省略时不加入看板"),
          allowDuplicateTitle: z
            .boolean()
            .optional()
            .describe("仅 mode=create 时生效；设为 true 时允许在目标笔记本内创建同名笔记"),
          mode: z
            .enum(["create", "upsert"])
            .default("create")
            .describe(
              "默认 create，同笔记本同标题报 NOTE_EXISTS；upsert 更新已有笔记必须 expectedVersion",
            ),
          expectedVersion: z.number().int().positive().optional(),
          includeContent: z.boolean().optional(),
        })
        .strict(),
    },
    ({
      title,
      contentMarkdown = "",
      notebook,
      tags = [],
      kanbanStatus,
      allowDuplicateTitle = false,
      mode = "create",
      expectedVersion,
      includeContent = false,
    }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      if (mode === "upsert" && allowDuplicateTitle)
        return responseValue(
          {
            error: {
              code: "INVALID_ARGUMENT",
              message: "allowDuplicateTitle 仅适用于 mode=create",
            },
          },
          true,
        );
      if (!validMcpTags(tags)) return invalidMcpTagsError(tags);
      const markdown = appendMarkdownTags(contentMarkdown, tags);
      if (markdown.length > NOTE_CONTENT_MAX_LENGTH)
        return responseValue(
          { error: { code: "NOTE_TOO_LARGE", message: "包含标签的正文超出长度限制" } },
          true,
        );
      if (mode === "upsert" && !notebook?.notebookId && !notebook?.notebookName)
        return responseValue(
          { error: { code: "INVALID_NOTEBOOK_SELECTOR", message: "upsert 必须指定笔记本" } },
          true,
        );
      return withSaveLock(options.database, () => {
        const resolved = resolveNotebook(options, user, notebook ?? {});
        if (resolved.error) return responseValue({ error: resolved.error }, true);
        const notebookId =
          resolved.notebook?.id ??
          first<{ id: string }>(
            options.database,
            "SELECT id FROM notebooks WHERE user_id = ? AND is_system = 1 LIMIT 1",
            user.id,
          )?.id;
        if (!notebookId)
          return responseValue(
            { error: { code: "NO_NOTEBOOK", message: "没有可用的收件箱" } },
            true,
          );
        const match =
          mode === "create" && allowDuplicateTitle
            ? undefined
            : noteByTitle(options, user, title, false, notebookId);
        if (mode === "create" && match && ("noteId" in match || match.error.code !== "NOT_FOUND")) {
          const candidates = "noteId" in match ? match.matches : match.error.matches;
          return responseValue(
            {
              error: {
                code: "NOTE_EXISTS",
                target: "title",
                notebookId,
                message:
                  "目标笔记本内已有同标题笔记（忽略 ASCII 大小写）；请指定笔记本并使用 upsert 和候选 version 作为 expectedVersion，或换标题；多篇候选请按 noteId 操作",
                matchCount: "noteId" in match ? 1 : match.error.matchCount,
                matches: candidates,
                truncated: "noteId" in match ? false : match.error.truncated,
              },
            },
            true,
          );
        }
        if (mode === "upsert" && match) {
          if ("noteId" in match) {
            if (expectedVersion === undefined)
              return responseValue(
                {
                  error: {
                    code: "VERSION_REQUIRED",
                    message: "覆盖已有笔记必须提供读取时的 expectedVersion",
                  },
                },
                true,
              );
            const result = updateMcpNote(options, user, {
              noteId: match.noteId!,
              version: expectedVersion,
              title,
              contentMarkdown: markdown,
              includeContent,
            });
            return !("error" in result)
              ? responseValue({ ...result, created: false }, false, {
                  writeResult: true,
                  includeContent,
                })
              : noteWriteError(result.error);
          }
          if (match.error.code !== "NOT_FOUND")
            return responseValue({ error: { ...match.error, code: "AMBIGUOUS_NOTE" } }, true);
        }
        const result = createMcpNote(
          options,
          user,
          { title, contentMarkdown: markdown, notebookId, kanbanStatus },
          includeContent,
        );
        return !("error" in result)
          ? responseValue({ ...result, created: true }, false, {
              writeResult: true,
              includeContent,
            })
          : noteWriteError(result.error);
      });
    },
  );

  const sectionSelector = {
    noteId: z.string().min(1).max(200),
    sectionId: z.string().min(1).max(200).optional(),
    heading: z.string().min(1).max(2000).optional(),
    occurrence: z.number().int().positive().optional(),
  };
  const includeStatsOption = z
    .boolean()
    .optional()
    .describe(
      "返回全文字数统计（wordCount 为阅读词数、textCharacterCount 为正文非空白字素数，均不含 Markdown 语法与源码长度），默认 true",
    );
  server.registerTool(
    "get_note_outline",
    {
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      title: "读取笔记大纲",
      description:
        "读取 Markdown 文档级标题结构和 version；sectionId 在正文修改后失效，不返回正文。仅定位章节时可用 includeStats=false。",
      inputSchema: z
        .object({ noteId: sectionSelector.noteId, includeStats: includeStatsOption })
        .strict(),
    },
    ({ noteId, includeStats = true }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      const result = readMcpNote(options, user, noteId);
      if ("error" in result) return mcpOperationError(result.error);
      const note = result.note;
      const headings = getMarkdownOutline(note.contentMarkdown);
      return responseValue({
        note: conciseWriteNote(note, includeStats),
        version: note.version,
        headings: headings
          .slice(0, MAX_OUTLINE_HEADINGS)
          .map(({ sectionId, level, text }) => ({ sectionId, level, text })),
        ...(headings.length > MAX_OUTLINE_HEADINGS
          ? { truncated: true, totalHeadings: headings.length }
          : {}),
      });
    },
  );
  server.registerTool(
    "get_note_section",
    {
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      title: "读取笔记章节",
      description:
        "按 sectionId 或精确 heading 读取章节，包含标题和子章节；重复标题用 occurrence 指定。局部编辑时可用 includeStats=false。",
      inputSchema: z.object({ ...sectionSelector, includeStats: includeStatsOption }).strict(),
    },
    ({ noteId, includeStats = true, ...selector }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      const result = readMcpNote(options, user, noteId);
      if ("error" in result) return mcpOperationError(result.error);
      const note = result.note;
      const body = note.contentMarkdown;
      const located = locateMarkdownSection(body, selector);
      if ("error" in located) return responseValue({ error: located.error }, true);
      const { start, end, ...section } = located.section;
      return responseValue({
        note: conciseWriteNote(note, includeStats),
        version: note.version,
        section: { ...section, contentMarkdown: body.slice(start, end) },
      });
    },
  );
  server.registerTool(
    "replace_note_section",
    {
      annotations: { destructiveHint: true, openWorldHint: false },
      title: "替换笔记章节",
      description:
        "替换整个章节（包括标题及子章节），保留其他正文；重复标题需 occurrence，建议将读取的 version 作为 expectedVersion。仅需保存结果和新版本时可用 includeStats=false。图片仅接受 HTTPS 地址或当前用户可用于该笔记的已上传附件，MCP 不上传图片。",
      inputSchema: z
        .object({
          ...sectionSelector,
          contentMarkdown: z.string().max(NOTE_CONTENT_MAX_LENGTH),
          expectedVersion: z.number().int().positive().optional(),
          includeContent: z.boolean().optional(),
          includeStats: includeStatsOption,
        })
        .strict(),
    },
    ({
      noteId,
      contentMarkdown,
      expectedVersion: version,
      includeContent = false,
      includeStats = true,
      ...selector
    }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      const current = readMcpNote(options, user, noteId);
      if ("error" in current) return mcpOperationError(current.error);
      const note = current.note;
      if (version !== undefined && version !== note.version)
        return responseValue(
          {
            error: {
              code: "VERSION_CONFLICT",
              message: "笔记已更新，请重新读取章节",
              current: note,
            },
          },
          true,
          { includeStats },
        );
      if (isDeletedNote(note)) return noteInTrashError();
      const countTrailingLineBreaks = (text: string) => {
        let count = 0;
        let index = text.length - 1;
        while (index >= 0) {
          const code = text.charCodeAt(index);
          if (code === 10) {
            count += 1;
            index -= index > 0 && text.charCodeAt(index - 1) === 13 ? 2 : 1;
          } else if (code === 13) {
            count += 1;
            index -= 1;
          } else {
            break;
          }
        }
        return count;
      };

      const body = note.contentMarkdown;
      const located = locateMarkdownSection(body, selector);
      if ("error" in located) return responseValue({ error: located.error }, true);
      const { start, end } = located.section;
      const lineBreak = body.match(/\r\n|\n|\r/u)?.[0] ?? "\n";
      // Keep a block boundary: a following setext heading must not absorb the
      // replacement's trailing paragraph into its heading text.
      const trailingBreaks = countTrailingLineBreaks(contentMarkdown);
      const addition =
        end < body.length && contentMarkdown
          ? `${contentMarkdown}${lineBreak.repeat(Math.max(0, 2 - trailingBreaks))}`
          : contentMarkdown;
      const markdown = `${body.slice(0, start)}${addition}${body.slice(end)}`;
      const result = updateMcpNote(options, user, {
        noteId,
        version: note.version,
        contentMarkdown: markdown,
        includeContent,
        includeStats,
      });
      return !("error" in result)
        ? responseValue(result, false, { writeResult: true, includeContent, includeStats })
        : noteWriteError(result.error, includeStats);
    },
  );
}
