import { createMcpHandler, type AuthInfo, type McpHttpHandler } from "@modelcontextprotocol/server";
import {
  constantTimeEqual,
  digestHex,
  getPublicOrigin,
  jsonError,
  NOTE_BODY_MAX_BYTES,
  NOTE_CONTENT_MAX_LENGTH,
  now,
  rateLimitClientAddress,
  type ServerOptions,
  type SqliteDatabase,
} from "./core";
import { cleanupExpiredRateLimits, ensureEnvironmentUser, getAuthCredentials } from "./routes/auth";
import { createNoteMcpServer } from "./mcp";

export const MCP_PATH = "/mcp";
export const MCP_POST_IDLE_TIMEOUT_SECONDS = 60;
export const MCP_RATE_LIMIT_WINDOW_SECONDS = 60;
export const MCP_RATE_LIMIT_MAX_REQUESTS = 240;
export const MCP_AUTH_FAILURE_MAX_REQUESTS = 30;

const MCP_CONTENT_FIELDS = new Map([
  ["save_note", "contentMarkdown"],
  ["replace_note_section", "contentMarkdown"],
  ["update_note", "contentMarkdown"],
  ["append_to_note", "contentMarkdown"],
  ["replace_in_note", "newText"],
]);

const handlerByDatabase = new WeakMap<SqliteDatabase, { key: string; handler: McpHttpHandler }>();
const realtimeIds = new WeakMap<object, number>();
let nextRealtimeId = 1;

function realtimeKey(realtime: ServerOptions["realtime"]) {
  if (!realtime) return "";
  let id = realtimeIds.get(realtime);
  if (id === undefined) {
    id = nextRealtimeId++;
    realtimeIds.set(realtime, id);
  }
  return String(id);
}

function getMcpHandler(options: ServerOptions) {
  // The handler closes over `options`, so a cache keyed only by the database would
  // keep serving the first environment/asset root/realtime hub it saw in the process.
  const cacheKey = [
    options.assetRoot ?? "",
    options.clientRoot ?? "",
    options.environment?.PUBLIC_URL ?? "",
    options.environment?.XIANGYING_USERNAME ?? "",
    realtimeKey(options.realtime),
  ].join("\u0000");
  const cached = handlerByDatabase.get(options.database);
  if (cached && cached.key === cacheKey) return cached.handler;
  const handler = createMcpHandler((context) => createNoteMcpServer(options, context));
  handlerByDatabase.set(options.database, { key: cacheKey, handler });
  return handler;
}

function pathToken(request: Request) {
  const pathname = new URL(request.url).pathname;
  const prefix = `${MCP_PATH}/`;
  if (!pathname.startsWith(prefix)) return null;
  const encodedToken = pathname.slice(prefix.length);
  if (!encodedToken || encodedToken.includes("/")) return null;
  try {
    return decodeURIComponent(encodedToken) || null;
  } catch {
    return null;
  }
}

const nextMcpRateLimitCleanupAt = new WeakMap<SqliteDatabase, number>();

function checkMcpRateLimit(
  database: SqliteDatabase,
  key: string,
  action: "mcp" | "mcp_auth" = "mcp",
  maxRequests = MCP_RATE_LIMIT_MAX_REQUESTS,
) {
  const timestamp = now();
  const nextCleanupAt = nextMcpRateLimitCleanupAt.get(database) ?? 0;
  if (timestamp >= nextCleanupAt) {
    nextMcpRateLimitCleanupAt.set(database, timestamp + MCP_RATE_LIMIT_WINDOW_SECONDS);
    cleanupExpiredRateLimits(database, timestamp);
    database
      .query("DELETE FROM rate_limits WHERE action IN ('mcp', 'mcp_auth') AND updated_at < ?")
      .run(timestamp - 3600);
  }

  return database
    .transaction((): { retryAfter: number } | null => {
      const row = database
        .query("SELECT points, window_started_at FROM rate_limits WHERE action = ? AND key = ?")
        .get(action, key) as { points: number; window_started_at: number } | null | undefined;

      if (!row || timestamp - row.window_started_at >= MCP_RATE_LIMIT_WINDOW_SECONDS) {
        database
          .query(
            `
        INSERT INTO rate_limits (action, key, points, window_started_at, blocked_until, updated_at)
        VALUES (?, ?, 1, ?, 0, ?)
        ON CONFLICT(action, key) DO UPDATE SET
          points = 1,
          window_started_at = excluded.window_started_at,
          blocked_until = 0,
          updated_at = excluded.updated_at
      `,
          )
          .run(action, key, timestamp, timestamp);
        return null;
      }

      if (row.points >= maxRequests) {
        return {
          retryAfter: Math.max(
            1,
            row.window_started_at + MCP_RATE_LIMIT_WINDOW_SECONDS - timestamp,
          ),
        };
      }

      database
        .query(
          "UPDATE rate_limits SET points = points + 1, updated_at = ? WHERE action = ? AND key = ?",
        )
        .run(timestamp, action, key);
      return null;
    })
    .immediate();
}

function validateOrigin(request: Request, environment: Record<string, string | undefined>) {
  const originHeader = request.headers.get("Origin");
  if (!originHeader) return null;
  try {
    if (originHeader === "null") return jsonError(403, "INVALID_ORIGIN", "MCP 请求来源无效");
    const origin = new URL(originHeader);
    if (origin.origin !== getPublicOrigin(new URL(request.url), environment)) {
      return jsonError(403, "INVALID_ORIGIN", "MCP 请求来源无效");
    }
  } catch {
    return jsonError(403, "INVALID_ORIGIN", "MCP 请求来源无效");
  }
  return null;
}

function escapeUnescapedControlsInJsonStrings(value: string) {
  let inString = false;
  let escaped = false;
  let output: string[] | null = null;
  let copiedThrough = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    const code = character.charCodeAt(0);
    if (!inString) {
      if (character === '"') inString = true;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === '"') {
      inString = false;
      continue;
    }
    if (code < 0x20) {
      output ??= [];
      output.push(
        value.slice(copiedThrough, index),
        code === 0x08
          ? "\\b"
          : code === 0x09
            ? "\\t"
            : code === 0x0a
              ? "\\n"
              : code === 0x0c
                ? "\\f"
                : code === 0x0d
                  ? "\\r"
                  : `\\u${code.toString(16).padStart(4, "0")}`,
      );
      copiedThrough = index + 1;
      continue;
    }
  }
  if (!output) return { value, changed: false };
  output.push(value.slice(copiedThrough));
  return { value: output.join(""), changed: true };
}

function invalidMcpArguments(id: unknown, message: string) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: typeof id === "string" || typeof id === "number" ? id : null,
      error: { code: -32602, message },
    }),
    { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } },
  );
}

async function readMcpBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return { kind: "complete", value: "", bytes: new Uint8Array(0) } as const;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > NOTE_BODY_MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return { kind: "tooLarge" } as const;
      }
      chunks.push(value);
    }
  } catch (error) {
    if (!request.signal.aborted && !(error instanceof DOMException && error.name === "AbortError"))
      throw error;
    console.warn("[mcp] request body interrupted", { receivedBytes: totalBytes });
    return { kind: "interrupted" } as const;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "complete", value: new TextDecoder().decode(bytes), bytes } as const;
}

function normalizeMcpMessage(
  message: Record<string, unknown>,
  initialRewritten: boolean,
): { rewritten: boolean; error?: Response } {
  let rewritten = initialRewritten;
  if (message.method === "tools/call") {
    const params =
      message.params && typeof message.params === "object" && !Array.isArray(message.params)
        ? (message.params as Record<string, unknown>)
        : null;
    const rawArguments = params?.arguments;
    let argumentsValue: unknown = rawArguments;
    if (typeof rawArguments === "string") {
      const inner = escapeUnescapedControlsInJsonStrings(rawArguments);
      try {
        argumentsValue = JSON.parse(rawArguments);
      } catch {
        if (!inner.changed) {
          return {
            rewritten,
            error: invalidMcpArguments(
              message.id,
              "tools/call 的 arguments 必须是 JSON 对象，不能是字符串；请传入未二次序列化的对象参数。",
            ),
          };
        }
        try {
          argumentsValue = JSON.parse(inner.value);
          rewritten = true;
        } catch {
          return {
            rewritten,
            error: invalidMcpArguments(
              message.id,
              "字符串中存在未转义的控制字符（U+0000–U+001F），请检查 contentMarkdown；arguments 还必须是完整 JSON 对象。",
            ),
          };
        }
      }
      rewritten = true;
    }
    if (
      rawArguments !== undefined &&
      (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue))
    ) {
      return {
        rewritten,
        error: invalidMcpArguments(
          message.id,
          "tools/call 的 arguments 必须是 JSON 对象；多行正文请放在 contentMarkdown 字段中。",
        ),
      };
    }
    const toolName = params?.name;
    const contentField =
      typeof toolName === "string" ? MCP_CONTENT_FIELDS.get(toolName) : undefined;
    const contentValue =
      contentField &&
      argumentsValue &&
      typeof argumentsValue === "object" &&
      !Array.isArray(argumentsValue)
        ? (argumentsValue as Record<string, unknown>)[contentField]
        : undefined;
    if (typeof contentValue === "string" && contentValue.length > NOTE_CONTENT_MAX_LENGTH) {
      const nextStep = "请缩短本次字段；替换或分段追加仍受单篇笔记正文总长度上限约束。";
      return {
        rewritten,
        error: invalidMcpArguments(
          message.id,
          `${contentField} 超过单次字段 1,000,000 个 UTF-16 code units 上限；${nextStep}`,
        ),
      };
    }
    if (rewritten && params && argumentsValue !== rawArguments) params.arguments = argumentsValue;
  }
  return { rewritten };
}

async function normalizeMcpRequest(
  request: Request,
): Promise<{ request: Request; error?: Response }> {
  if (request.method !== "POST" || !request.body) return { request };
  const body = await readMcpBody(request);
  if (body.kind === "interrupted")
    return {
      request,
      error: jsonError(408, "MCP_UPLOAD_INTERRUPTED", "MCP 请求体上传中断，工具尚未执行"),
    };
  if (body.kind === "tooLarge")
    return {
      request,
      error: invalidMcpArguments(
        null,
        "MCP 请求体超过 4.5 MB 传输上限；请拆分本次参数或把新增正文分段调用 append_to_note。普通笔记在单次请求未超限时应优先直接创建；分段写入仍受单篇笔记正文总长度上限约束。",
      ),
    };
  const outer = escapeUnescapedControlsInJsonStrings(body.value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(outer.value) as unknown;
  } catch {
    if (!outer.changed) return { request: new Request(request, { body: body.bytes }) };
    return {
      request,
      error: invalidMcpArguments(
        null,
        "字符串中存在未转义的控制字符（U+0000–U+001F），请检查 contentMarkdown；修正后仍需发送完整 JSON。",
      ),
    };
  }

  let rewritten = outer.changed;
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const result = normalizeMcpMessage(entry as Record<string, unknown>, rewritten);
      if (result.error) return { request, error: result.error };
      rewritten = result.rewritten;
    }
  } else if (parsed && typeof parsed === "object") {
    const result = normalizeMcpMessage(parsed as Record<string, unknown>, rewritten);
    if (result.error) return { request, error: result.error };
    rewritten = result.rewritten;
  } else {
    return { request: new Request(request, { body: body.bytes }) };
  }

  if (!rewritten) return { request: new Request(request, { body: body.bytes }) };
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  return { request: new Request(request, { headers, body: JSON.stringify(parsed) }) };
}

export async function handleMcpRequest(request: Request, options: ServerOptions) {
  const environment = options.environment ?? {};
  const expectedToken = environment.XIANGYING_MCP_TOKEN?.trim();
  if (!expectedToken)
    return jsonError(503, "MCP_AUTH_NOT_CONFIGURED", "请先配置 XIANGYING_MCP_TOKEN");

  const clientIp = rateLimitClientAddress(request, environment, options.clientAddress);
  const suppliedToken = pathToken(request);
  if (!suppliedToken || !constantTimeEqual(suppliedToken, expectedToken)) {
    const authLimit = checkMcpRateLimit(
      options.database,
      clientIp,
      "mcp_auth",
      MCP_AUTH_FAILURE_MAX_REQUESTS,
    );
    if (authLimit)
      return jsonError(429, "TOO_MANY_MCP_REQUESTS", "MCP 请求过于频繁，请稍后再试", {
        "Retry-After": String(authLimit.retryAfter),
      });
    return jsonError(401, "INVALID_MCP_TOKEN", "MCP URL 令牌无效或缺失");
  }

  const originError = validateOrigin(request, environment);
  if (originError) return originError;

  const rateLimitKey = `${clientIp}:${(await digestHex(suppliedToken)).slice(0, 32)}`;
  const rateLimit = checkMcpRateLimit(options.database, rateLimitKey);
  if (rateLimit)
    return jsonError(429, "TOO_MANY_MCP_REQUESTS", "MCP 请求过于频繁，请稍后再试", {
      "Retry-After": String(rateLimit.retryAfter),
    });

  const credentials = getAuthCredentials(environment);
  if (!credentials)
    return jsonError(
      503,
      "AUTH_NOT_CONFIGURED",
      "请先配置 XIANGYING_USERNAME 和 XIANGYING_PASSWORD",
    );
  const user = await ensureEnvironmentUser(options.database, credentials, options.realtime);
  const authInfo: AuthInfo = {
    token: suppliedToken,
    clientId: "xiangying-notes-static-token",
    scopes: ["notes:read", "notes:write"],
    extra: { user, publicUrl: environment.PUBLIC_URL },
  };

  const normalized = await normalizeMcpRequest(request);
  if (normalized.error) return normalized.error;
  const response = await getMcpHandler(options).fetch(normalized.request, { authInfo });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  if (headers.get("Content-Type")?.toLowerCase().includes("text/event-stream"))
    headers.set("X-Accel-Buffering", "no");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
