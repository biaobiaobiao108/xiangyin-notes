import { consumeFixedWindowRateLimit, now, type SqliteDatabase } from "./core";

export const SEMANTIC_SEARCH_RATE_LIMIT_WINDOW_SECONDS = 60;
export const SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS = 30;

const nextCleanupAt = new WeakMap<SqliteDatabase, number>();

export function checkSemanticSearchRateLimit(
  database: SqliteDatabase,
  userId: string,
  timestamp = now(),
) {
  const cleanupAt = nextCleanupAt.get(database) ?? 0;
  if (timestamp >= cleanupAt) {
    nextCleanupAt.set(database, timestamp + 3600);
    database
      .query("DELETE FROM rate_limits WHERE action = 'semantic-search' AND updated_at < ?")
      .run(timestamp - 3600);
  }
  return consumeFixedWindowRateLimit(database, {
    action: "semantic-search",
    key: userId,
    windowSeconds: SEMANTIC_SEARCH_RATE_LIMIT_WINDOW_SECONDS,
    maxRequests: SEMANTIC_SEARCH_RATE_LIMIT_MAX_REQUESTS,
    timestamp,
  });
}
