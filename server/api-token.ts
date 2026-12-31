import {
  constantTimeEqual,
  consumeFixedWindowRateLimit,
  jsonError,
  now,
  rateLimitClientAddress,
  TOKEN_MIN_LENGTH,
  type SqliteDatabase,
} from "./core";
import { cleanupExpiredRateLimits } from "./routes/auth";

export const API_TOKEN_FAILURE_WINDOW_SECONDS = 60;
export const API_TOKEN_FAILURE_MAX_REQUESTS = 30;

const nextTokenFailureCleanupAt = new WeakMap<SqliteDatabase, number>();

function tokenFailureKey(
  request: Request,
  environment: Record<string, string | undefined>,
  clientAddress: string | undefined,
) {
  return rateLimitClientAddress(request, environment, clientAddress).slice(0, 128) || "unknown";
}

// 失败先计数再返回 401；校验通过不消耗额度。计数按客户端地址，换令牌猜测不换地址无效。
export function recordApiTokenFailure(
  database: SqliteDatabase,
  request: Request,
  environment: Record<string, string | undefined>,
  clientAddress: string | undefined,
) {
  const timestamp = now();
  const nextCleanupAt = nextTokenFailureCleanupAt.get(database) ?? 0;
  if (timestamp >= nextCleanupAt) {
    nextTokenFailureCleanupAt.set(database, timestamp + API_TOKEN_FAILURE_WINDOW_SECONDS);
    database
      .query("DELETE FROM rate_limits WHERE action = 'api_token' AND updated_at < ?")
      .run(timestamp - 3600);
  }
  cleanupExpiredRateLimits(database, timestamp);
  return consumeFixedWindowRateLimit(database, {
    action: "api_token",
    key: tokenFailureKey(request, environment, clientAddress),
    windowSeconds: API_TOKEN_FAILURE_WINDOW_SECONDS,
    maxRequests: API_TOKEN_FAILURE_MAX_REQUESTS,
    timestamp,
  });
}

type ApiTokenOptions = {
  database?: SqliteDatabase;
  clientAddress?: string;
};

export function requireApiToken(
  request: Request,
  environment: Record<string, string | undefined>,
  realm = "xiangying-api",
  options: ApiTokenOptions = {},
) {
  const expectedToken = environment.XIANGYING_API_TOKEN?.trim();
  if (!expectedToken || expectedToken.length < TOKEN_MIN_LENGTH)
    return jsonError(
      503,
      "API_AUTH_NOT_CONFIGURED",
      `请先配置至少 ${TOKEN_MIN_LENGTH} 字符的 XIANGYING_API_TOKEN`,
    );

  const header = request.headers.get("Authorization")?.trim();
  const match = header ? /^Bearer\s+(\S+)$/iu.exec(header) : null;
  const suppliedToken = match?.[1];
  if (!suppliedToken || !constantTimeEqual(suppliedToken, expectedToken)) {
    if (options.database) {
      const blocked = recordApiTokenFailure(
        options.database,
        request,
        environment,
        options.clientAddress,
      );
      if (blocked)
        return jsonError(429, "TOO_MANY_API_TOKEN_ATTEMPTS", "API 令牌尝试过于频繁，请稍后再试", {
          "Retry-After": String(blocked.retryAfter),
        });
    }
    return jsonError(401, "INVALID_API_TOKEN", "API Token 无效或缺失", {
      "WWW-Authenticate": `Bearer realm="${realm}"`,
    });
  }
  return null;
}
