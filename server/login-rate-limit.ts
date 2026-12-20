import {
  first,
  LOGIN_ADDRESS_MAX_FAILURES,
  LOGIN_ATTEMPT_CLEANUP_INTERVAL_SECONDS,
  LOGIN_ATTEMPT_MAX_ENTRIES,
  LOGIN_BLOCK_SECONDS,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_SECONDS,
  rateLimitClientAddress,
  type SqliteDatabase,
} from "./core";

type RuntimeEnvironment = Record<string, string | undefined>;

export type LoginAttempt = {
  windowStartedAt: number;
  failures: number;
  blockedUntil: number;
};

export function loginClientKey(
  request: Request,
  environment: RuntimeEnvironment,
  clientAddress: string | undefined,
  username?: string,
) {
  const address = rateLimitClientAddress(request, environment, clientAddress);
  // Include the submitted username so failed guesses for other names cannot
  // exhaust the owner's budget, which matters when a proxy collapses every
  // client onto one address (TRUST_PROXY not configured).
  const scope = username?.trim().toLowerCase() ?? "";
  // JSON encoding preserves both values, including a full 128-character
  // username; truncating the combined key could drop the address entirely.
  return scope ? JSON.stringify([scope, address]) : address;
}

const nextRateLimitCleanupAt = new WeakMap<SqliteDatabase, number>();

type LoginRateLimitAction = "login" | "login_address";
type LoginRateLimitRecordResult = { recorded: true } | { recorded: false; retryAfter: number };

export function cleanupExpiredRateLimits(database: SqliteDatabase, timestamp: number) {
  const nextAt = nextRateLimitCleanupAt.get(database) ?? 0;
  if (timestamp < nextAt) return;
  nextRateLimitCleanupAt.set(database, timestamp + LOGIN_ATTEMPT_CLEANUP_INTERVAL_SECONDS);
  database
    .query(
      `
    DELETE FROM rate_limits
    WHERE (blocked_until > 0 AND blocked_until <= ?)
       OR (blocked_until = 0 AND updated_at < ?)
  `,
    )
    .run(timestamp, timestamp - 3600);
  pruneRateLimitAction(database, "login", LOGIN_ATTEMPT_MAX_ENTRIES, timestamp);
  pruneRateLimitAction(database, "login_address", LOGIN_ATTEMPT_MAX_ENTRIES, timestamp);
}

function pruneRateLimitAction(
  database: SqliteDatabase,
  action: LoginRateLimitAction,
  maxEntries: number,
  timestamp: number,
) {
  const row = database
    .query("SELECT COUNT(*) AS count FROM rate_limits WHERE action = ?")
    .get(action) as { count: number };
  const excess = Number(row.count) - maxEntries;
  if (excess <= 0) return;
  database
    .query(
      `
    DELETE FROM rate_limits
    WHERE action = ? AND key IN (
      SELECT key FROM rate_limits WHERE action = ? AND blocked_until <= ?
      ORDER BY updated_at ASC, key ASC LIMIT ?
    )
  `,
    )
    .run(action, action, timestamp, excess);
}

export function getLoginAttempt(
  database: SqliteDatabase,
  key: string,
  timestamp: number,
  action: LoginRateLimitAction = "login",
): LoginAttempt {
  cleanupExpiredRateLimits(database, timestamp);
  const row = database
    .query(
      "SELECT points, window_started_at, blocked_until FROM rate_limits WHERE action = ? AND key = ?",
    )
    .get(action, key) as
    { points: number; window_started_at: number; blocked_until: number } | null | undefined;

  if (!row) {
    return { windowStartedAt: timestamp, failures: 0, blockedUntil: 0 };
  }

  if (row.blocked_until > timestamp) {
    return {
      windowStartedAt: row.window_started_at,
      failures: row.points,
      blockedUntil: row.blocked_until,
    };
  }

  if (timestamp - row.window_started_at > LOGIN_WINDOW_SECONDS) {
    return { windowStartedAt: timestamp, failures: 0, blockedUntil: 0 };
  }

  return { windowStartedAt: row.window_started_at, failures: row.points, blockedUntil: 0 };
}

export function recordFailedLogin(
  database: SqliteDatabase,
  key: string,
  timestamp: number,
  action: LoginRateLimitAction = "login",
): LoginRateLimitRecordResult {
  return database
    .transaction((): LoginRateLimitRecordResult => {
      const current = getLoginAttempt(database, key, timestamp, action);
      const existing = database
        .query("SELECT 1 AS found FROM rate_limits WHERE action = ? AND key = ?")
        .get(action, key);
      if (!existing) {
        pruneRateLimitAction(database, action, LOGIN_ATTEMPT_MAX_ENTRIES - 1, timestamp);
        const count =
          first<{ count: number }>(
            database,
            "SELECT COUNT(*) AS count FROM rate_limits WHERE action = ?",
            action,
          )?.count ?? 0;
        if (Number(count) >= LOGIN_ATTEMPT_MAX_ENTRIES) {
          const nextRelease = first<{ next_release: number | null }>(
            database,
            "SELECT MIN(blocked_until) AS next_release FROM rate_limits WHERE action = ? AND blocked_until > ?",
            action,
            timestamp,
          )?.next_release;
          return {
            recorded: false,
            retryAfter:
              nextRelease === null || nextRelease === undefined
                ? LOGIN_BLOCK_SECONDS
                : Math.max(1, nextRelease - timestamp),
          };
        }
      }
      const failures = current.failures + 1;
      const windowStartedAt = current.failures === 0 ? timestamp : current.windowStartedAt;
      const maxFailures =
        action === "login_address" ? LOGIN_ADDRESS_MAX_FAILURES : LOGIN_MAX_FAILURES;
      const blockedUntil = failures >= maxFailures ? timestamp + LOGIN_BLOCK_SECONDS : 0;

      database
        .query(
          `
      INSERT INTO rate_limits (action, key, points, window_started_at, blocked_until, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(action, key) DO UPDATE SET
        points = excluded.points,
        window_started_at = excluded.window_started_at,
        blocked_until = excluded.blocked_until,
        updated_at = excluded.updated_at
    `,
        )
        .run(action, key, failures, windowStartedAt, blockedUntil, timestamp);
      return { recorded: true };
    })
    .immediate();
}

export function resetLoginAttempt(
  database: SqliteDatabase,
  key: string,
  action: LoginRateLimitAction = "login",
) {
  database.query("DELETE FROM rate_limits WHERE action = ? AND key = ?").run(action, key);
}
