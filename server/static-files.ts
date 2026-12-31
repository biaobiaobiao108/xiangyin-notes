import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const CLIENT_ROUTES = new Set(["/", "/app", "/login", "/setup"]);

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
  "sw.js",
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "icon-maskable-1024.png",
  "apple-touch-icon.png",
  "favicon.png",
]);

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
    basename === "sw.js" ||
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

export async function serveStatic(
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
