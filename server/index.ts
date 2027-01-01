import { fillCounts, stopBackfill } from "./word-count";
import { resolve } from "node:path";
import {
  jsonError,
  getPublicOrigin,
  isSecureRequest,
  authPasswordWarning,
  type RouteContext,
  type ServerOptions,
} from "./core";
import { checkpointDatabase, openDatabase } from "./db";
import { startSemanticIndexer } from "./semantic-indexer";
import {
  assetRootFromEnv,
  cleanupOrphanAssets,
  handleAssetsRoute,
  ORPHAN_ASSET_CLEANUP_INTERVAL_SECONDS,
  waitForOrphanAssetCleanup,
} from "./routes/assets";
import {
  cleanupExpiredSessions,
  getAuthCredentials,
  handleAuthRoute,
  isResponse,
  requireUser,
} from "./routes/auth";
import { handleExportRoute } from "./routes/export";
import { handleImportRoute } from "./routes/import";
import { handleMcpRequest, MCP_PATH, MCP_POST_IDLE_TIMEOUT_SECONDS } from "./mcp-transport";
import { handleNotebooksRoute } from "./routes/notebooks";
import { handleNotesRoute } from "./routes/notes";
import { handleMemoImportRoute, handleMemosRoute } from "./routes/memos";
import { handleKanbanRoute } from "./routes/kanban";
import { handleVersionedApiRoute } from "./routes/versioned-api";
import {
  REALTIME_PATH,
  RealtimeHub,
  upgradeRealtimeRequest,
  type RealtimeSocketData,
} from "./realtime";
import { serveStatic } from "./static-files";

const DEFAULT_CLIENT_ROOT = "./dist/client";
const API_RESOURCES = new Set([
  "health",
  "bootstrap",
  "setup",
  "auth",
  "me",
  "notes",
  "memos",
  "tasks",
  "kanban",
  "notebooks",
  "assets",
  "trash",
  "wiki-notes",
  "import",
  "export",
  "realtime",
]);

const SECURITY_HEADERS: Record<string, string> = {
  // SHA-256 of the inline theme bootstrap in app/index.html.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'sha256-8tdUv/vkv1znh6HXt4BQi9QHfpsZlFIpgFnYEVFhH/Q='; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: https:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
};

function withSecurityHeaders(
  response: Response,
  environment: Record<string, string | undefined> = {},
  request?: Request,
  clientAddress?: string,
  requestUrl?: URL,
) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  const browserLibraryExport =
    requestUrl?.pathname === "/api/export/library" &&
    requestUrl.searchParams.get("browser") === "1";
  const contentSecurityPolicy = SECURITY_HEADERS["Content-Security-Policy"];
  if (browserLibraryExport && contentSecurityPolicy) {
    // The hidden iframe needs to receive either the ZIP download or the small
    // same-origin error page; all other responses keep frame-ancestors 'none'.
    headers.set(
      "Content-Security-Policy",
      contentSecurityPolicy.replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
    );
    headers.set("X-Frame-Options", "SAMEORIGIN");
  }
  if (request && isMcpPath((requestUrl ?? new URL(request.url)).pathname)) {
    headers.set("Cache-Control", "no-store");
    headers.set("Referrer-Policy", "no-referrer");
  }
  if (request && isSecureRequest(request, environment, clientAddress))
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isMcpPath(pathname: string) {
  return pathname === MCP_PATH || pathname.startsWith(`${MCP_PATH}/`);
}

export function redactSensitivePath(pathname: string) {
  const segments = pathname.split("/");
  if (segments[1] === "mcp" && segments.length > 2) {
    segments[2] = "[REDACTED]";
  }
  return segments.join("/");
}

export function invalidCookieMutationOrigin(
  request: Request,
  environment: Record<string, string | undefined>,
  requestUrl: URL,
  clientAddress?: string,
) {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS")
    return false;
  const pathname = requestUrl.pathname;
  if (pathname === "/api/import" || pathname === "/api/memos/import" || pathname === "/api/setup")
    return false;

  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite === "same-origin") return false;
  if (fetchSite === "same-site" || fetchSite === "cross-site" || fetchSite === "none") return true;
  const origin = request.headers.get("Origin");
  // 浏览器发写请求必带 Origin；缺失 Origin 的非浏览器客户端不受浏览器 CSRF 面影响，放行。
  if (!origin) return false;
  const publicOrigin = getPublicOrigin(requestUrl, environment, request, clientAddress);
  if (environment.PUBLIC_URL?.trim()) {
    return origin !== publicOrigin;
  }
  return origin !== requestUrl.origin && origin !== publicOrigin;
}

async function handleApi(request: Request, options: ServerOptions, requestUrl?: URL) {
  const { database, environment = {} } = options;
  const url = requestUrl ?? new URL(request.url);
  if (invalidCookieMutationOrigin(request, environment, url, options.clientAddress))
    return jsonError(403, "FORBIDDEN_ORIGIN", "请求来源无效");
  const assetRoot = resolve(options.assetRoot ?? assetRootFromEnv(environment));
  const method = request.method.toUpperCase();
  let segments: string[];
  try {
    segments = url.pathname
      .split("/")
      .filter(Boolean)
      .slice(1)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return jsonError(400, "INVALID_PATH", "请求路径无效");
  }

  const ctx: RouteContext = { request, url, method, segments, options };
  if (segments[0] === "v1") return handleVersionedApiRoute(ctx);
  if (!API_RESOURCES.has(segments[0] ?? "")) return jsonError(404, "NOT_FOUND", "接口不存在");
  if (segments[0] === "export" && url.pathname !== "/api/export/library")
    return jsonError(404, "NOT_FOUND", "接口不存在");

  cleanupExpiredSessions(database);
  const authResponse = await handleAuthRoute(ctx);
  if (authResponse) return authResponse;

  const importResponse = await handleImportRoute(ctx);
  if (importResponse) return importResponse;

  const memoImportResponse = await handleMemoImportRoute(ctx);
  if (memoImportResponse) return memoImportResponse;

  const user = await requireUser(database, environment, request, options.realtime);
  if (isResponse(user)) return user;

  const kanbanResponse = await handleKanbanRoute(ctx, user);
  if (kanbanResponse) return kanbanResponse;

  const notesResponse = await handleNotesRoute(ctx, user, assetRoot);
  if (notesResponse) return notesResponse;

  const memosResponse = await handleMemosRoute(ctx, user);
  if (memosResponse) return memosResponse;

  const notebooksResponse = await handleNotebooksRoute(ctx, user);
  if (notebooksResponse) return notebooksResponse;

  const assetsResponse = await handleAssetsRoute(ctx, user, assetRoot);
  if (assetsResponse) return assetsResponse;

  const exportResponse = await handleExportRoute(ctx, user);
  if (exportResponse) return exportResponse;

  return jsonError(404, "NOT_FOUND", "接口不存在");
}

function tryParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

export async function handleRequest(request: Request, options: ServerOptions) {
  const startedAt = performance.now();
  const requestId = crypto.randomUUID();
  const parsedUrl = tryParseUrl(request.url);
  if (!parsedUrl) {
    return withSecurityHeaders(
      new Response("Bad Request", { status: 400 }),
      options.environment,
      request,
      options.clientAddress,
    );
  }
  try {
    const url = parsedUrl;
    const environment = options.environment ?? {};
    let response: Response;
    if (isMcpPath(url.pathname)) {
      response = await handleMcpRequest(request, options);
    } else if (url.pathname.startsWith("/api/")) {
      response = await handleApi(request, options, url);
    } else {
      response = await serveStatic(
        request,
        options.clientRoot ?? DEFAULT_CLIENT_ROOT,
        environment,
        url,
      );
    }
    const secured = withSecurityHeaders(response, environment, request, options.clientAddress, url);
    secured.headers.set("X-Request-Id", requestId);
    if (
      (environment.NODE_ENV === "production" || environment.NODE_ENV === "development") &&
      (url.pathname.startsWith("/api/") || isMcpPath(url.pathname))
    ) {
      console.log(
        JSON.stringify({
          requestId,
          method: request.method,
          path: redactSensitivePath(url.pathname),
          status: secured.status,
          durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
        }),
      );
    }
    return secured;
  } catch (error) {
    console.error(`[request] ${request.method} ${redactSensitivePath(parsedUrl.pathname)}`, error);
    const errorResponse =
      parsedUrl.pathname.startsWith("/api/") || isMcpPath(parsedUrl.pathname)
        ? jsonError(500, "INTERNAL_ERROR", "服务器暂时无法处理请求")
        : new Response("Internal Server Error", { status: 500 });
    const secured = withSecurityHeaders(
      errorResponse,
      options.environment,
      request,
      options.clientAddress,
    );
    secured.headers.set("X-Request-Id", requestId);
    return secured;
  }
}

if (import.meta.main) {
  const database = await openDatabase();
  const credentials = getAuthCredentials(Bun.env);
  if (!credentials) {
    if (Bun.env.NODE_ENV === "production")
      throw new Error("XIANGYING_USERNAME 和 XIANGYING_PASSWORD 未配置，服务无法启动。");
    console.warn("[config] 未配置登录凭据；登录页面会提示先设置环境变量。");
  } else {
    const passwordWarning = authPasswordWarning(credentials);
    if (passwordWarning) console.warn(`[config] ${passwordWarning}`);
  }
  if (
    Bun.env.PUBLIC_URL?.trim().toLowerCase().startsWith("https://") &&
    Bun.env.COOKIE_SECURE?.trim().toLowerCase() !== "true"
  ) {
    console.warn(
      "[config] PUBLIC_URL 使用 HTTPS，但 COOKIE_SECURE 未设为 true；请确认反向代理会覆盖 X-Forwarded-Proto。",
    );
  }
  const pruneWords = () =>
    database
      .query("DELETE FROM word_changes WHERE minute<?")
      .run(Math.floor(Date.now() / 60000) - 31 * 1440);
  pruneWords();

  void fillCounts(database);
  const stopSemanticIndexer = startSemanticIndexer(database, Bun.env);
  const realtime = new RealtimeHub(database);
  const port = Number.parseInt(Bun.env.PORT ?? "3000", 10) || 3000;
  const hostname = Bun.env.HOST?.trim() || "localhost";
  const clientRoot = Bun.env.CLIENT_ROOT?.trim() || DEFAULT_CLIENT_ROOT;
  const assetRoot = assetRootFromEnv(Bun.env);
  const cleanupAssets = () => {
    void cleanupOrphanAssets(database, assetRoot).catch((error) =>
      console.warn("[assets] orphan cleanup failed", error),
    );
  };
  const server = Bun.serve({
    hostname,
    port,
    async fetch(request, server) {
      const options: ServerOptions = {
        database,
        environment: Bun.env,
        clientRoot,
        assetRoot,
        realtime,
        clientAddress: server.requestIP(request)?.address,
      };
      const pathname = tryParseUrl(request.url)?.pathname ?? "";
      if (pathname === REALTIME_PATH) {
        const realtimeResponse = await upgradeRealtimeRequest(request, server, options);
        if (realtimeResponse)
          return withSecurityHeaders(realtimeResponse, Bun.env, request, options.clientAddress);
        return undefined;
      }
      // A slow MCP upload may pause before the full request body reaches the tool.
      if (request.method === "POST" && isMcpPath(pathname))
        server.timeout(request, MCP_POST_IDLE_TIMEOUT_SECONDS);
      return handleRequest(request, options);
    },
    websocket: {
      data: {} as RealtimeSocketData,
      open(socket) {
        realtime.add(socket);
      },
      close(socket) {
        realtime.remove(socket);
      },
      message() {
        // The realtime channel is intentionally server-to-client only.
      },
    },
    error(error) {
      console.error("[server] uncaught error", error);
      return withSecurityHeaders(
        jsonError(500, "INTERNAL_ERROR", "服务器暂时无法处理请求"),
        Bun.env,
      );
    },
  });
  cleanupAssets();
  const assetCleanupTimer = setInterval(() => {
    cleanupAssets();
    try {
      pruneWords();
    } catch (error) {
      console.error("清理字数历史失败", error);
    }
  }, ORPHAN_ASSET_CLEANUP_INTERVAL_SECONDS * 1_000);
  realtime.startHeartbeat();
  console.log(`象映笔记服务已启动：${server.url}`);

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (signal: string) => {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = (async () => {
      console.log(`[server] 收到 ${signal}，开始关闭服务`);
      clearInterval(assetCleanupTimer);

      let forceShutdownTimer: ReturnType<typeof setTimeout> | null = null;
      const forceShutdown = new Promise<"forced">((resolveForceShutdown) => {
        forceShutdownTimer = setTimeout(() => {
          console.warn("[server] 优雅关闭超时，强制关闭活动连接");
          void server.stop(true).then(
            () => resolveForceShutdown("forced"),
            (error) => {
              console.error("[server] 强制关闭服务失败", error);
              resolveForceShutdown("forced");
            },
          );
        }, 5_000);
      });

      const indexingStopped = stopSemanticIndexer().catch((error) =>
        console.error("[semantic] 索引服务关闭失败", error),
      );
      try {
        realtime.stop();
        await Promise.race([server.stop(), forceShutdown]);
      } finally {
        if (forceShutdownTimer) clearTimeout(forceShutdownTimer);
        await indexingStopped;
        await stopBackfill(database);
        try {
          await waitForOrphanAssetCleanup(database);
        } catch (error) {
          console.warn("[assets] orphan cleanup failed during shutdown", error);
        }
        try {
          checkpointDatabase(database);
        } catch (error) {
          console.warn("[db] WAL checkpoint failed during shutdown", error);
        }
        database.close();
        console.log("[server] 服务已关闭");
      }
    })();

    return shutdownPromise;
  };

  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}
