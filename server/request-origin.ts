import { isIP } from "node:net";

function normalizedIp(value: string | null | undefined) {
  const address = value?.trim().toLowerCase() ?? "";
  if (address.startsWith("::ffff:") && isIP(address.slice(7)) === 4) return address.slice(7);
  return isIP(address) ? address : null;
}

function forwardedClientIp(
  header: string | null,
  trustedProxies: ReadonlySet<string>,
): string | null {
  if (!header) return null;
  const entries = header.split(",").map((entry) => entry.trim());
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const ip = normalizedIp(entries[index]);
    if (!ip) return null;
    if (!trustedProxies.has(ip)) return ip;
  }
  return null;
}

export function rateLimitClientAddress(
  request: Request,
  environment: Record<string, string | undefined>,
  clientAddress: string | undefined,
) {
  const directAddress = clientAddress?.trim() || "unknown";
  if (environment.TRUST_PROXY !== "true") return directAddress;

  const peerAddress = normalizedIp(clientAddress);
  if (!peerAddress) return directAddress;
  const trustedProxies = new Set(
    (environment.TRUSTED_PROXY_ADDRESSES ?? "")
      .split(",")
      .map((value) => normalizedIp(value) ?? "")
      .filter(Boolean),
  );
  if (!trustedProxies.has(peerAddress)) return directAddress;

  // Prefer proxy-overwritten X-Real-IP, or the rightmost untrusted hop in X-Forwarded-For,
  // so clients cannot spoof the leftmost entry when an upstream proxy appends.
  const realIp = normalizedIp(request.headers.get("X-Real-IP"));
  if (realIp && !trustedProxies.has(realIp)) return realIp;
  return (
    forwardedClientIp(request.headers.get("X-Forwarded-For"), trustedProxies) ??
    realIp ??
    directAddress
  );
}

function isTrustedProxyPeer(
  environment: Record<string, string | undefined> = {},
  clientAddress?: string,
) {
  if (environment.TRUST_PROXY !== "true") return false;
  const peerAddress = normalizedIp(clientAddress);
  if (!peerAddress) return false;
  const trustedProxies = new Set(
    (environment.TRUSTED_PROXY_ADDRESSES ?? "")
      .split(",")
      .map((value) => normalizedIp(value) ?? "")
      .filter(Boolean),
  );
  return trustedProxies.has(peerAddress);
}

export function isSecureRequest(
  request: Request,
  environment: Record<string, string | undefined> = {},
  clientAddress?: string,
) {
  const configured = environment.COOKIE_SECURE?.trim().toLowerCase();
  if (configured === "true") return true;
  if (configured === "false") return false;
  if (new URL(request.url).protocol === "https:") return true;
  // TLS terminated by a reverse proxy: honour X-Forwarded-Proto only when the proxy is trusted.
  if (isTrustedProxyPeer(environment, clientAddress)) {
    return (
      request.headers.get("X-Forwarded-Proto")?.split(",")[0]?.trim().toLowerCase() === "https"
    );
  }
  return false;
}

let publicOriginWarningShown = false;

export function getPublicOrigin(
  requestUrl: URL,
  environment: Record<string, string | undefined> = {},
  request?: Request,
  clientAddress?: string,
) {
  const configuredUrl = environment.PUBLIC_URL?.trim();
  if (configuredUrl) {
    try {
      const publicUrl = new URL(configuredUrl);
      if (publicUrl.protocol !== "http:" && publicUrl.protocol !== "https:")
        throw new Error("PUBLIC_URL must use http or https");
      return publicUrl.origin;
    } catch (error) {
      // A malformed PUBLIC_URL must not turn every write request into a 500.
      if (!publicOriginWarningShown) {
        publicOriginWarningShown = true;
        console.warn("[config] PUBLIC_URL 无效，已回退为请求 origin", error);
      }
    }
  }
  if (request && isTrustedProxyPeer(environment, clientAddress)) {
    const forwardedProto = request.headers
      .get("X-Forwarded-Proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    const protocol =
      forwardedProto === "http" || forwardedProto === "https"
        ? `${forwardedProto}:`
        : requestUrl.protocol;
    const forwardedHost = request.headers.get("X-Forwarded-Host")?.split(",")[0]?.trim();
    const host = forwardedHost || requestUrl.host;
    try {
      return new URL(`${protocol}//${host}`).origin;
    } catch {
      return requestUrl.origin;
    }
  }
  return requestUrl.origin;
}
