import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listNotes } from "./note-query";
import { SEMANTIC_SEARCH_LIMIT } from "./semantic-config";
import { semanticSearch } from "./semantic-search";
import { checkSemanticSearchRateLimit } from "./semantic-rate-limit";
import {
  all,
  NOTE_CONTENT_MAX_LENGTH,
  NOTE_PREVIEW_LIMIT,
  NOTE_VIEWS,
  parseIndexedTags,
} from "./core";
import {
  noteTagsSchema,
  validMcpTags,
  invalidMcpTagsError,
  withPreviewLimit,
  withoutNotePreview,
  conciseWriteNote,
  mcpOperationError,
  noteWriteError,
  readMcpNote,
  readMcpNoteSummary,
  updateMcpNote,
  noteByTitle,
  resolveNotebook,
  type McpToolContext,
} from "./mcp-helpers";

export function registerMcpNoteTools(
  server: McpServer,
  { options, user, responseValue }: McpToolContext,
) {
  server.registerTool(
    "semantic_search_notes",
    {
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      title: "语义搜索笔记",
      description:
        "用自然语言搜索笔记。按相关性排序，返回 semanticScore（向量相似度）、semanticSnippet（原文摘要）、semanticEvidenceType（direct 直接答案、related 相关原文、heading 仅章节定位）、可选 semanticEvidence（主要原文锚点）和 semanticRelatedEvidence（其他引文及锚点），以及 incomplete、pending、failed、truncated、degraded、degradedReason、rerankStatus、lexicalStatus。混合搜索的 total 为通过本次候选筛选的去重笔记数，可以少于请求条数；旧索引为向量达标笔记数。最多返回 10 条，无分页，不含回收站和随记。查询会发送至远程嵌入服务和已配置的重排服务，并按用户限流。",
      inputSchema: z
        .object({
          query: z
            .string()
            .trim()
            .min(1)
            .max(80)
            .describe("描述要查找的主题或含义，最多 80 个字符"),
          notebookId: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe("仅搜索指定笔记本；同时提供名称时优先使用 ID"),
          notebookName: z
            .string()
            .trim()
            .min(1)
            .max(40)
            .optional()
            .describe("仅搜索指定名称的笔记本"),
          view: z.enum(["all", "inbox", "favorites"]).optional().describe("搜索范围，默认 all"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(SEMANTIC_SEARCH_LIMIT)
            .optional()
            .describe("最多返回的笔记数，默认 10，最大 10"),
        })
        .strict(),
    },
    async ({ query, notebookId, notebookName, view, limit }, ctx) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      const rateLimit = checkSemanticSearchRateLimit(options.database, user.id);
      if (rateLimit)
        return responseValue(
          {
            error: {
              code: "TOO_MANY_SEMANTIC_SEARCHES",
              message: `语义搜索请求过于频繁，请 ${rateLimit.retryAfter} 秒后重试`,
              retryAfter: rateLimit.retryAfter,
            },
          },
          true,
        );
      const resolved = resolveNotebook(options, user, { notebookId, notebookName });
      if (resolved.error) return responseValue({ error: resolved.error }, true);
      const result = await semanticSearch(options.database, options.environment ?? {}, user.id, {
        query,
        notebookId: resolved.notebook?.id,
        view,
        limit,
        // 只取消本调用的等待；共享查询由 waitForShared 保留给其他等待者。
        signal: ctx.mcpReq.signal,
      });
      if ("error" in result && result.error) return mcpOperationError(result.error);
      return responseValue(result);
    },
  );

  server.registerTool(
    "search_notes",
    {
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      title: "搜索笔记",
      description:
        "搜索标题或正文，按笔记本、多标签和视图筛选；返回有界摘要及命中线索，支持分页和排序。",
      inputSchema: z
        .object({
          query: z.string().max(80).optional().describe("搜索词；省略或留空时列出最近笔记"),
          tags: noteTagsSchema.max(20).optional(),
          tagMode: z.enum(["all", "any"]).optional(),
          sort: z.enum(["relevance", "updated_desc", "created_desc"]).optional(),
          notebookId: z.string().min(1).max(200).optional().describe("仅搜索指定笔记本"),
          notebookName: z.string().trim().min(1).max(40).optional(),
          view: z.enum(NOTE_VIEWS).optional().describe("笔记视图，默认 all；trash 搜索回收站"),
          cursor: z
            .string()
            .max(2048)
            .optional()
            .describe("上一次搜索的 nextCursor；收到 SEARCH_CURSOR_STALE 时省略游标重新搜索"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(100)
            .optional()
            .describe("每页数量，默认 20，最大 100"),
          previewLength: z
            .number()
            .int()
            .min(0)
            .max(NOTE_PREVIEW_LIMIT)
            .optional()
            .describe(`每篇笔记的摘要长度，默认 120，最大 ${NOTE_PREVIEW_LIMIT} 个 Unicode 字符`),
        })
        .strict(),
    },
    ({
      query,
      tags,
      tagMode,
      sort,
      notebookId,
      notebookName,
      view,
      cursor,
      limit = 20,
      previewLength = 120,
    }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      const resolved = resolveNotebook(options, user, { notebookId, notebookName });
      if (resolved.error) return responseValue({ error: resolved.error }, true);
      notebookId = resolved.notebook?.id;

      if (tags && !validMcpTags(tags)) return invalidMcpTagsError(tags);
      const result = listNotes(options.database, user.id, {
        tags,
        tagMode,
        sort:
          sort === "created_desc" ? "created" : sort === "updated_desc" ? "updated" : "relevance",
        includeMatch: true,
        // Match the UTF-8 normalization of the former query-string path.
        query: query === undefined ? undefined : Buffer.from(query).toString("utf8"),
        notebookId,
        view,
        cursor,
        // Counting every page doubles the query cost. The cursor already signals more results.
        includeTotal: !cursor,
        limit,
      });
      if ("error" in result) return mcpOperationError(result.error);
      return responseValue({ ...result, notes: withPreviewLimit(result.notes, previewLength) });
    },
  );

  server.registerTool(
    "get_note",
    {
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      title: "读取笔记",
      description:
        "按 ID 或精确标题读取；标题匹配忽略 ASCII 大小写并裁剪查询参数首尾空白，仅改变查询大小写或空白不能消歧。模糊查找用 search_notes，长笔记局部读取用 get_note_section；只取版本用 includeContent=false。统计字段 wordCount（阅读词数：汉字/emoji 单计、连续字母数字连计、不含标点）与 textCharacterCount（正文非空白字素数，含标点）均不含 Markdown 语法与链接地址，非源码长度。歧义最多返回 5 个候选，matchCount 上限 6、可能为总数下限；truncated 表示候选未列全。",
      inputSchema: z
        .object({
          noteId: z.string().min(1).max(200).optional(),
          title: z.string().trim().min(1).max(200).optional(),
          notebookId: z.string().min(1).max(200).optional(),
          notebookName: z.string().trim().min(1).max(40).optional(),
          includeDeleted: z
            .boolean()
            .optional()
            .describe(
              "仅按 title 查找时是否包含回收站笔记，默认 false；按 noteId 读取回收站笔记不需要此参数",
            ),
          includeContent: z
            .boolean()
            .optional()
            .describe("是否回传完整正文，默认 true；只想拿 version 时传 false"),
        })
        .strict(),
    },
    ({
      noteId,
      title,
      notebookId,
      notebookName,
      includeDeleted = false,
      includeContent = true,
    }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      if (Boolean(noteId) === Boolean(title)) {
        return responseValue(
          {
            error: {
              code: "INVALID_NOTE_SELECTOR",
              message: "请且仅提供 noteId 或 title 其中一个",
            },
          },
          true,
        );
      }
      if (title !== undefined) {
        const resolved = resolveNotebook(options, user, { notebookId, notebookName });
        if (resolved.error) return responseValue({ error: resolved.error }, true);
        const match = noteByTitle(options, user, title, includeDeleted, resolved.notebook?.id);
        if ("error" in match) return responseValue(match, true);
        noteId = match.noteId;
      }
      const result = includeContent
        ? readMcpNote(options, user, noteId!)
        : readMcpNoteSummary(options, user, noteId!);
      if ("error" in result) return mcpOperationError(result.error);
      if (includeContent) return responseValue(withoutNotePreview(result));
      return responseValue({ note: conciseWriteNote(result.note) });
    },
  );

  server.registerTool(
    "get_notes_batch",
    {
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      title: "批量读取笔记",
      description: "批量读取正文，保留总字符预算；各篇分别读取，不构成同一时刻的一致快照。",
      inputSchema: z
        .object({
          noteIds: z
            .array(z.string().min(1).max(200))
            .min(1)
            .max(50)
            .describe("要读取的笔记 ID，最多 50 个且不能重复"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe("本次最多返回的笔记数；省略时取 min(noteIds.length, 50)，最大 50"),
          maxTotalCharacters: z
            .number()
            .int()
            .min(1)
            .max(100_000)
            .optional()
            .describe(
              "正文总 Unicode 字符预算（按 Markdown 源码长度计），默认 20,000，最大 100,000",
            ),
        })
        .strict(),
    },
    async ({ noteIds, limit, maxTotalCharacters = 20_000 }) => {
      // Passing 50 ids should return 50 notes by default instead of silently deferring 30.
      const effectiveLimit = limit ?? Math.min(noteIds.length, 50);
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      if (new Set(noteIds).size !== noteIds.length) {
        return responseValue(
          { error: { code: "DUPLICATE_NOTE_ID", message: "noteIds 中不能重复出现同一篇笔记" } },
          true,
        );
      }
      // One read transaction for the whole batch: keeps metadata, tags, and
      // content_markdown on a single consistent snapshot without repeating the join.
      const { rows, contentById } = options.database.transaction(() => {
        const rows = all<{
          id: string;
          title: string;
          content_length: number;
          notebook_id: string;
          notebook_name: string;
          is_favorite: number;
          deleted_at: number | null;
          version: number;
          created_at: number;
          updated_at: number;
          tags_json: string;
        }>(
          options.database,
          `
        SELECT n.id, n.title, length(n.content_markdown) AS content_length,
          n.notebook_id, b.name AS notebook_name,
          n.is_favorite, n.deleted_at, n.version, n.created_at, n.updated_at,
          COALESCE((SELECT json_group_array(tag) FROM (SELECT tag FROM note_tags WHERE note_id = n.id ORDER BY position)), '[]') AS tags_json
        FROM notes n
        JOIN notebooks b ON b.id = n.notebook_id AND b.user_id = n.user_id
        WHERE n.user_id = ? AND n.id IN (${noteIds.map(() => "?").join(",")})
      `,
          user.id,
          ...noteIds,
        );
        const contentStatement = options.database.query(
          "SELECT content_markdown FROM notes WHERE id = ? AND user_id = ?",
        );
        const contentById = new Map<string, string>();
        let count = 0;
        let totalCharacters = 0;
        for (const noteId of noteIds) {
          if (count >= effectiveLimit) continue;
          const row = rows.find((item) => item.id === noteId);
          if (!row) continue;
          if (totalCharacters + row.content_length > maxTotalCharacters) continue;
          const contentRow = contentStatement.get(noteId, user.id) as {
            content_markdown: string;
          } | null;
          if (!contentRow) continue;
          contentById.set(noteId, contentRow.content_markdown);
          count += 1;
          totalCharacters += row.content_length;
        }
        return { rows, contentById };
      })();
      const rowsById = new Map(rows.map((row) => [row.id, row]));

      const notes: Record<string, unknown>[] = [];
      const notFoundIds: string[] = [];
      const oversizedIds: string[] = [];
      let deferredCount = 0;
      let totalContentCharacters = 0;
      for (const noteId of noteIds) {
        // Ids beyond the effective limit stay unclassified so the caller can retry
        // them with a larger limit instead of treating them as missing.
        if (notes.length >= effectiveLimit) {
          deferredCount += 1;
          continue;
        }
        const row = rowsById.get(noteId);
        if (!row) {
          notFoundIds.push(noteId);
          continue;
        }
        const contentCharacters = row.content_length;
        if (totalContentCharacters + contentCharacters > maxTotalCharacters) {
          oversizedIds.push(noteId);
          continue;
        }
        const contentMarkdown = contentById.get(noteId);
        if (contentMarkdown === undefined) {
          notFoundIds.push(noteId);
          continue;
        }
        notes.push({
          id: row.id,
          notebookId: row.notebook_id,
          notebookName: row.notebook_name,
          title: row.title,
          tags: parseIndexedTags(row.tags_json),
          isFavorite: Boolean(row.is_favorite),
          deletedAt: row.deleted_at,
          version: row.version,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          contentMarkdown,
        });
        totalContentCharacters += contentCharacters;
      }
      const returned = new Set(notes.map((note) => note.id as string));
      const notFound = new Set(notFoundIds);
      const remainingIds = noteIds.filter(
        (noteId) => !returned.has(noteId) && !notFound.has(noteId),
      );
      const checkedCount = noteIds.length - deferredCount;
      return responseValue({
        notes,
        notFoundIds,
        oversizedIds,
        remainingIds,
        checkedCount,
        uncheckedCount: noteIds.length - checkedCount,
        returnedCount: notes.length,
        totalContentCharacters,
        maxTotalCharacters,
        skippedForCharacterLimit: oversizedIds.length > 0,
      });
    },
  );

  server.registerTool(
    "update_note",
    {
      annotations: { destructiveHint: true, openWorldHint: false },
      title: "更新笔记",
      description:
        "修改标题或覆盖完整正文；所有写入的版本参数统一 expectedVersion，不接受 version/baseVersion 别名；全文覆盖必须提供 expectedVersion，局部修改优先用片段或章节工具。 图片仅接受 HTTPS 地址或当前用户可用于该笔记的已上传附件，MCP 不上传图片。",
      inputSchema: z
        .object({
          noteId: z.string().min(1).max(200),
          expectedVersion: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("预期版本；仅改标题可省略，覆盖正文必须提供版本"),
          title: z.string().max(200).optional(),
          contentMarkdown: z
            .string()
            .max(NOTE_CONTENT_MAX_LENGTH)
            .optional()
            .describe(
              "完整替换 Markdown 正文；最多 1,000,000 个 UTF-16 code units（JavaScript string.length）",
            ),
          includeContent: z
            .boolean()
            .optional()
            .describe("是否在成功结果中回传完整正文，默认 false"),
        })
        .strict(),
    },
    ({ noteId, expectedVersion: version, title, contentMarkdown, includeContent = false }) => {
      if (!user)
        return responseValue(
          { error: { code: "UNAUTHENTICATED", message: "MCP 请求未通过认证" } },
          true,
        );
      if (title === undefined && contentMarkdown === undefined) {
        return responseValue(
          { error: { code: "EMPTY_UPDATE", message: "请至少提供一个要更新的字段" } },
          true,
        );
      }
      if (contentMarkdown !== undefined && version === undefined)
        return responseValue(
          {
            error: {
              code: "VERSION_REQUIRED",
              message: "全文覆盖必须提供读取时的 expectedVersion",
            },
          },
          true,
        );
      const result = updateMcpNote(options, user, {
        noteId,
        version,
        title,
        contentMarkdown,
        includeContent,
      });
      return !("error" in result)
        ? responseValue(result, false, { writeResult: true, includeContent })
        : noteWriteError(result.error);
    },
  );
}
