import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  jsonError,
  getPublicOrigin,
  isSecureRequest,
  PASSWORD_MIN_LENGTH,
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

const DEFAULT_CLIENT_ROOT = "./dist/client";
const CLIENT_ROUTES = new Set(["/", "/app", "/login", "/setup"]);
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

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
};

const DEV_PWA_ASSETS = new Set([
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "icon-maskable-1024.png",
  "apple-touch-icon.png",
  "favicon.png",
]);

function invalidCookieMutationOrigin(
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
  if (fetchSite === "same-site" || fetchSite === "cross-site") return true;
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  const publicOrigin = getPublicOrigin(requestUrl, environment, request, clientAddress);
  if (environment.PUBLIC_URL?.trim()) {
    return origin !== publicOrigin;
  }
  return origin !== requestUrl.origin && origin !== publicOrigin;
}

type StaticContentEncoding = "br" | "gzip";

function preferredContentEncoding(
  header: string | null,
  available: readonly StaticContentEncoding[],
): StaticContentEncoding | null {
  const encodings = (header ?? "").split(",").map((entry) => {
    const [name, ...parameters] = entry.trim().toLowerCase().split(";");
    const qualityParameter = parameters.find((parameter) => /^\s*q\s*=/u.test(parameter));
    const parsedQuality = qualityParameter ? Number(qualityParameter.split("=")[1]?.trim()) : 1;
    const quality =
      Number.isFinite(parsedQuality) && parsedQuality >= 0 && parsedQuality <= 1
        ? parsedQuality
        : 0;
    return { name: name.trim(), quality };
  });
  const wildcard = encodings.find((entry) => entry.name === "*");
  let selected: { encoding: StaticContentEncoding; quality: number } | null = null;
  for (const encoding of available) {
    const quality =
      encodings.find((entry) => entry.name === encoding)?.quality ?? wildcard?.quality ?? 0;
    if (quality > 0 && (!selected || quality > selected.quality)) selected = { encoding, quality };
  }
  return selected?.encoding ?? null;
}

type CachedStaticEntry = {
  rawPath: string;
  gzPath: string | null;
  brPath: string | null;
  contentType: string;
  compressible: boolean;
  cacheControl: string;
  rawMeta: { size: number; lastModified: number; etag: string } | null;
  gzMeta: { size: number; lastModified: number; etag: string } | null;
  brMeta: { size: number; lastModified: number; etag: string } | null;
};

const STATIC_CACHE_LIMIT = 512;
const productionStaticCache = new Map<string, CachedStaticEntry>();

function staticCacheKey(
  rootPath: string,
  requestedPath: string,
  relativePath: string,
  hasExtension: boolean,
) {
  return `${rootPath}\0${requestedPath}\0${relativePath}\0${hasExtension ? "1" : "0"}`;
}

function readStaticCache(key: string) {
  const entry = productionStaticCache.get(key);
  if (!entry) return undefined;
  productionStaticCache.delete(key);
  productionStaticCache.set(key, entry);
  return entry;
}

function writeStaticCache(key: string, entry: CachedStaticEntry) {
  productionStaticCache.delete(key);
  productionStaticCache.set(key, entry);
  while (productionStaticCache.size > STATIC_CACHE_LIMIT) {
    const oldestKey = productionStaticCache.keys().next().value;
    if (oldestKey === undefined) break;
    productionStaticCache.delete(oldestKey);
  }
}

function buildStaticMeta(file: ReturnType<typeof Bun.file>) {
  const lastModified = Math.floor(Number(file.lastModified ?? 0));
  const size = Number(file.size ?? 0);
  return {
    size,
    lastModified,
    etag: `W/"${size.toString(16)}-${lastModified.toString(16)}"`,
  };
}

async function resolveStaticEntry(
  rootPath: string,
  requestedPath: string,
  relativePath: string,
  hasExtension: boolean,
  environment: Record<string, string | undefined>,
): Promise<CachedStaticEntry | null> {
  const isProd = environment.NODE_ENV === "production";
  const cacheKey = staticCacheKey(rootPath, requestedPath, relativePath, hasExtension);
  if (isProd) {
    const cached = readStaticCache(cacheKey);
    if (cached !== undefined) return cached;
  }

  let rawPath = requestedPath;
  let rawFile = Bun.file(rawPath);
  let rawExists = await rawFile.exists();
  if (
    !rawExists &&
    environment.NODE_ENV === "development" &&
    DEV_PWA_ASSETS.has(relativePath.toLowerCase())
  ) {
    rawPath = resolve("app", relativePath);
    rawFile = Bun.file(rawPath);
    rawExists = await rawFile.exists();
  }
  if (!rawExists) return null;

  const ext = extname(requestedPath).toLowerCase();
  const compressible = /\.(?:css|html|js|json|webmanifest)$/u.test(ext);
  let gzPath: string | null = null;
  let gzMeta: CachedStaticEntry["gzMeta"] = null;
  let brPath: string | null = null;
  let brMeta: CachedStaticEntry["brMeta"] = null;
  if (compressible && rawPath === requestedPath) {
    const candidateGz = `${requestedPath}.gz`;
    const candidateBr = `${requestedPath}.br`;
    const gzFile = Bun.file(candidateGz);
    const brFile = Bun.file(candidateBr);
    const [gzExists, brExists] = await Promise.all([gzFile.exists(), brFile.exists()]);
    if (gzExists) {
      gzPath = candidateGz;
      gzMeta = buildStaticMeta(gzFile);
    }
    if (brExists) {
      brPath = candidateBr;
      brMeta = buildStaticMeta(brFile);
    }
  }

  const basename = relativePath.toLowerCase();
  const mutablePwaAsset =
    basename === "manifest.webmanifest" ||
    /^(?:favicon\.png|apple-touch-icon\.png|icon-(?:192|512|maskable-(?:512|1024))\.png)$/u.test(
      basename,
    );
  const entry: CachedStaticEntry = {
    rawPath,
    gzPath,
    brPath,
    contentType: MIME_TYPES[ext] ?? rawFile.type ?? "application/octet-stream",
    compressible,
    cacheControl:
      hasExtension && relativePath !== "index.html" && !mutablePwaAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    rawMeta: buildStaticMeta(rawFile),
    gzMeta,
    brMeta,
  };

  if (isProd) writeStaticCache(cacheKey, entry);
  return entry;
}

async function serveStatic(
  request: Request,
  clientRoot: string,
  environment: Record<string, string | undefined> = {},
  requestUrl?: URL,
) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = requestUrl ?? new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (pathname.includes("\0") || pathname.split(/[\\/]/).includes(".."))
    return new Response("Forbidden", { status: 403 });

  const relativePath = pathname.replace(/^[/\\]+/, "");
  const hasExtension = extname(relativePath) !== "";
  const routePathname = pathname.length > 1 ? pathname.replace(/\/+$/u, "") : pathname;
  if (!hasExtension && !CLIENT_ROUTES.has(routePathname))
    return new Response("Not Found", { status: 404 });
  const rootPath = resolve(clientRoot);
  const requestedPath = hasExtension
    ? resolve(rootPath, relativePath)
    : join(rootPath, "index.html");
  const pathFromRoot = relative(rootPath, requestedPath);
  if (
    isAbsolute(pathFromRoot) ||
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${sep}`) ||
    pathFromRoot.startsWith(sep)
  )
    return new Response("Forbidden", { status: 403 });

  const entry = await resolveStaticEntry(
    rootPath,
    requestedPath,
    relativePath,
    hasExtension,
    environment,
  );
  if (!entry) return new Response("Not Found", { status: 404 });

  const availableEncodings: StaticContentEncoding[] = [];
  if (entry.brPath) availableEncodings.push("br");
  if (entry.gzPath) availableEncodings.push("gzip");
  const contentEncoding = preferredContentEncoding(
    request.headers.get("Accept-Encoding"),
    availableEncodings,
  );
  const filePath =
    contentEncoding === "br" && entry.brPath
      ? entry.brPath
      : contentEncoding === "gzip" && entry.gzPath
        ? entry.gzPath
        : entry.rawPath;
  const meta =
    contentEncoding === "br" && entry.brMeta
      ? entry.brMeta
      : contentEncoding === "gzip" && entry.gzMeta
        ? entry.gzMeta
        : entry.rawMeta;

  const headers = new Headers();
  headers.set("Content-Type", entry.contentType);
  if (entry.compressible) headers.set("Vary", "Accept-Encoding");
  if (contentEncoding) headers.set("Content-Encoding", contentEncoding);
  headers.set("Cache-Control", entry.cacheControl);

  const lastModified = meta?.lastModified ?? 0;
  if (Number.isFinite(lastModified) && lastModified > 0)
    headers.set("Last-Modified", new Date(lastModified).toUTCString());
  const etag = meta?.etag ?? 'W/"0-0"';
  headers.set("ETag", etag);

  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch) {
    const candidates = ifNoneMatch.split(",").map((value) => value.trim());
    if (candidates.includes(etag) || candidates.includes("*"))
      return new Response(null, { status: 304, headers });
  } else if (lastModified > 0) {
    const ifModifiedSince = Date.parse(request.headers.get("If-Modified-Since") ?? "");
    if (
      Number.isFinite(ifModifiedSince) &&
      Math.floor(ifModifiedSince / 1000) >= Math.floor(lastModified / 1000)
    ) {
      return new Response(null, { status: 304, headers });
    }
  }
  return new Response(request.method === "HEAD" ? null : Bun.file(filePath), { headers });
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
      throw new Error(
        `XIANGYING_USERNAME 和 XIANGYING_PASSWORD 未配置或密码长度不足 ${PASSWORD_MIN_LENGTH} 字符，服务无法启动。`,
      );
    console.warn("[config] 未配置登录凭据；登录页面会提示先设置环境变量。");
  }
  if (
    Bun.env.PUBLIC_URL?.trim().toLowerCase().startsWith("https://") &&
    Bun.env.COOKIE_SECURE?.trim().toLowerCase() !== "true"
  ) {
    console.warn(
      "[config] PUBLIC_URL 使用 HTTPS，但 COOKIE_SECURE 未设为 true；请确认反向代理会覆盖 X-Forwarded-Proto。",
    );
  }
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
  const assetCleanupTimer = setInterval(
    cleanupAssets,
    ORPHAN_ASSET_CLEANUP_INTERVAL_SECONDS * 1_000,
  );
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
