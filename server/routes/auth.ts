import {
  type AuthCredentials,
  constantTimeEqual,
  createOpaqueToken,
  derivePassword,
  digestHex,
  first,
  hashPassword,
  isSecureRequest,
  json,
  jsonError,
  LOGIN_ATTEMPT_CLEANUP_INTERVAL_SECONDS,
  LOGIN_ATTEMPT_MAX_ENTRIES,
  LOGIN_ADDRESS_MAX_FAILURES,
  LOGIN_BLOCK_SECONDS,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_SECONDS,
  now,
  PASSWORD_ITERATIONS,
  PASSWORD_MIN_LENGTH,
  rateLimitClientAddress,
  readJson,
  type RouteContext,
  SESSION_COOKIE,
  SESSION_CLEANUP_INTERVAL_SECONDS,
  SESSION_COOKIE_TTL,
  SESSION_REFRESH_WINDOW,
  SESSION_TTL,
  syncNoteTags,
  type SqliteDatabase,
  type UserRow,
  welcomeMarkdown,
} from "../core";
import { normalizeSearchTitle } from "../search-text";
import { syncNoteSearchIndexes } from "../note-search";

type RuntimeEnvironment = Record<string, string | undefined>;
const LOGIN_USERNAME_MAX_LENGTH = 128;
const MAX_SESSIONS_PER_USER = 50;

type LoginAttempt = {
  windowStartedAt: number;
  failures: number;
  blockedUntil: number;
};

type RealtimeSessionRevoker = {
  revokeUser(userId: string): void;
  revokeSession(tokenHash: string): void;
};

type CredentialCheck = {
  signature: string;
  task: Promise<string | null>;
  revocationNotified: boolean;
};

type StoredPassword = UserRow & {
  password_hash: string;
  password_salt: string;
  password_iterations: number;
};

const credentialChecks = new WeakMap<SqliteDatabase, CredentialCheck>();
const loginAttemptLocks = new WeakMap<SqliteDatabase, Map<string, Promise<void>>>();

async function withLoginAttemptLock<T>(
  database: SqliteDatabase,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  let locks = loginAttemptLocks.get(database);
  if (!locks) {
    locks = new Map();
    loginAttemptLocks.set(database, locks);
  }
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  locks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (locks.get(key) === current) locks.delete(key);
  }
}

async function syncEnvironmentPassword(
  database: SqliteDatabase,
  credentials: AuthCredentials,
  realtime?: RealtimeSessionRevoker,
) {
  const signature = await digestHex(`${credentials.username}\0${credentials.password}`);
  const previous = credentialChecks.get(database);
  if (previous?.signature === signature) {
    const revokedUserId = await previous.task;
    if (revokedUserId && realtime && !previous.revocationNotified) {
      previous.revocationNotified = true;
      realtime.revokeUser(revokedUserId);
    }
    return;
  }

  const task = (async () => {
    await previous?.task.catch(() => undefined);
    const existing = first<StoredPassword>(
      database,
      "SELECT id, username, password_hash, password_salt, password_iterations FROM users WHERE username = ?",
      credentials.username,
    );
    if (!existing) return null;
    const derived = await derivePassword(
      credentials.password,
      existing.password_salt,
      existing.password_iterations,
    );
    const passwordMatches = constantTimeEqual(derived, existing.password_hash);
    if (passwordMatches && existing.password_iterations >= PASSWORD_ITERATIONS) return null;

    const replacement = await hashPassword(credentials.password);
    return database
      .transaction(() => {
        const updated = database
          .query(
            "UPDATE users SET password_hash = ?, password_salt = ?, password_iterations = ? WHERE id = ? AND password_hash = ? AND password_salt = ? AND password_iterations = ?",
          )
          .run(
            replacement.hash,
            replacement.salt,
            replacement.iterations,
            existing.id,
            existing.password_hash,
            existing.password_salt,
            existing.password_iterations,
          );
        if (!updated.changes) return null;
        if (!passwordMatches) {
          database.query("DELETE FROM sessions WHERE user_id = ?").run(existing.id);
          return existing.id;
        }
        return null;
      })
      .immediate();
  })();
  const check = { signature, task, revocationNotified: false };
  credentialChecks.set(database, check);
  try {
    const revokedUserId = await task;
    if (revokedUserId && realtime && !check.revocationNotified) {
      check.revocationNotified = true;
      realtime.revokeUser(revokedUserId);
    }
  } catch (error) {
    if (credentialChecks.get(database)?.task === task) credentialChecks.delete(database);
    throw error;
  }
}

export function getAuthCredentials(
  environment: RuntimeEnvironment = Bun.env,
): AuthCredentials | null {
  const username = environment.XIANGYING_USERNAME?.trim();
  const password = environment.XIANGYING_PASSWORD;
  if (
    !username ||
    username.length > LOGIN_USERNAME_MAX_LENGTH ||
    password === undefined ||
    password.length < PASSWORD_MIN_LENGTH
  )
    return null;
  return { username, password };
}

export function cookieValue(cookieHeader: string | null, name: string) {
  if (!cookieHeader) return null;
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${escapedName}=([^;]+)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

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

export function setSessionCookie(
  headers: Headers,
  request: Request,
  token: string,
  environment: RuntimeEnvironment,
  maxAge = SESSION_COOKIE_TTL,
  clientAddress?: string,
) {
  const secure = isSecureRequest(request, environment, clientAddress);
  headers.set(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  );
}

const nextSessionCleanupAt = new WeakMap<SqliteDatabase, number>();

export function cleanupExpiredSessions(database: SqliteDatabase, force = false) {
  const timestamp = now();
  if (!force && timestamp < (nextSessionCleanupAt.get(database) ?? 0)) return;
  nextSessionCleanupAt.set(database, timestamp + SESSION_CLEANUP_INTERVAL_SECONDS);
  database.query("DELETE FROM sessions WHERE expires_at <= ?").run(timestamp);
}

export async function ensureEnvironmentUser(
  database: SqliteDatabase,
  credentials: AuthCredentials,
  realtime?: RealtimeSessionRevoker,
): Promise<UserRow> {
  await syncEnvironmentPassword(database, credentials, realtime);
  const existing = first<UserRow>(
    database,
    "SELECT id, username FROM users WHERE username = ?",
    credentials.username,
  );
  if (existing) return existing;

  // Changing XIANGYING_USERNAME creates a new account; the previous account's
  // notes stay in the database but become unreachable from the UI.
  const hasPreviousUser = first<{ found: number }>(
    database,
    "SELECT 1 AS found FROM users WHERE username != ? LIMIT 1",
    credentials.username,
  );
  if (hasPreviousUser) {
    console.warn(
      "[auth] 环境变量 XIANGYING_USERNAME 与已有账号不一致，将创建新账号；原账号的笔记仍保留在数据库中，当前账号不可见。如需继续使用原笔记，请把用户名改回原先的值。",
    );
  }

  const userId = crypto.randomUUID();
  const inboxId = crypto.randomUUID();
  const noteId = crypto.randomUUID();
  const createdAt = now();
  const password = await hashPassword(credentials.password);

  try {
    const seed = database.transaction(() => {
      database
        .query(
          "INSERT INTO users (id, username, password_hash, password_salt, password_iterations, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          userId,
          credentials.username,
          password.hash,
          password.salt,
          password.iterations,
          createdAt,
        );
      database
        .query(
          "INSERT INTO notebooks (id, user_id, name, color, is_system, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, ?, ?)",
        )
        .run(inboxId, userId, "收件箱", "#d96245", createdAt, createdAt);
      database
        .query(
          "INSERT INTO notes (id, user_id, notebook_id, title, title_normalized, content_markdown, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
        )
        .run(
          noteId,
          userId,
          inboxId,
          "开始记录你的想法",
          normalizeSearchTitle("开始记录你的想法"),
          welcomeMarkdown,
          createdAt,
          createdAt,
        );
      syncNoteTags(database, userId, noteId, welcomeMarkdown);
      syncNoteSearchIndexes(database, userId, noteId, "开始记录你的想法", welcomeMarkdown);
    });
    seed.immediate();
    return { id: userId, username: credentials.username };
  } catch (error) {
    const concurrent = first<UserRow>(
      database,
      "SELECT id, username FROM users WHERE username = ?",
      credentials.username,
    );
    if (concurrent) return concurrent;
    throw error;
  }
}

export async function getCurrentUser(
  database: SqliteDatabase,
  environment: RuntimeEnvironment,
  request: Request,
  realtime?: RealtimeSessionRevoker,
) {
  const credentials = getAuthCredentials(environment);
  if (!credentials) return null;
  const session = cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
  if (!session) return null;
  await syncEnvironmentPassword(database, credentials, realtime);
  const tokenHash = await digestHex(session);
  const timestamp = now();
  const current = first<UserRow & { session_expires_at: number }>(
    database,
    `
    SELECT users.id, users.username, sessions.expires_at AS session_expires_at
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.username = ?
  `,
    tokenHash,
    timestamp,
    credentials.username,
  );
  if (!current) return null;
  if (current.session_expires_at <= timestamp + SESSION_REFRESH_WINDOW) {
    database
      .query("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
      .run(timestamp + SESSION_TTL, tokenHash);
  }
  return { id: current.id, username: current.username };
}

export async function requireUser(
  database: SqliteDatabase,
  environment: RuntimeEnvironment,
  request: Request,
  realtime?: RealtimeSessionRevoker,
) {
  return (
    (await getCurrentUser(database, environment, request, realtime)) ??
    jsonError(401, "UNAUTHENTICATED", "请先登录")
  );
}

function pruneUserSessions(database: SqliteDatabase, userId: string) {
  const row = database
    .query("SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?")
    .get(userId) as { count: number };
  const excess = Number(row.count) - MAX_SESSIONS_PER_USER;
  if (excess <= 0) return;
  database
    .query(
      `
    DELETE FROM sessions
    WHERE token_hash IN (
      SELECT token_hash FROM sessions
      WHERE user_id = ?
      ORDER BY created_at ASC, token_hash ASC
      LIMIT ?
    )
  `,
    )
    .run(userId, excess);
}

export function isResponse(value: UserRow | Response): value is Response {
  return value instanceof Response;
}

async function handleSessionRequest(ctx: RouteContext) {
  const { request, url, options } = ctx;
  const { database, environment = {}, clientAddress, realtime } = options;
  const bootstrap = url.pathname === "/api/bootstrap";
  const includeSession = !bootstrap || url.searchParams.get("session") === "1";
  const headers = new Headers();
  let user: UserRow | null = null;
  if (bootstrap) {
    const credentials = getAuthCredentials(environment);
    if (!credentials) return json({ configured: false });
    if (environment.NODE_ENV === "development" && environment.XIANGYING_DEV_AUTO_LOGIN === "true") {
      user = await getCurrentUser(database, environment, request, realtime);
      if (!user) {
        user = await ensureEnvironmentUser(database, credentials, realtime);
        const session = createOpaqueToken();
        const createdAt = now();
        database
          .query(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
          )
          .run(await digestHex(session), user.id, createdAt, createdAt + SESSION_TTL);
        pruneUserSessions(database, user.id);
        setSessionCookie(headers, request, session, environment, SESSION_COOKIE_TTL, clientAddress);
        return json(
          includeSession ? { configured: true, user } : { configured: true },
          200,
          headers,
        );
      }
    }
    if (!includeSession) return json({ configured: true });
  }

  const current = user ?? (await requireUser(database, environment, request, realtime));
  if (isResponse(current)) return current;
  const session = cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
  if (session)
    setSessionCookie(headers, request, session, environment, SESSION_COOKIE_TTL, clientAddress);
  return json(bootstrap ? { configured: true, user: current } : { user: current }, 200, headers);
}

export async function handleAuthRoute(ctx: RouteContext): Promise<Response | null> {
  const { request, url, method, options } = ctx;
  const { database, environment = {}, clientAddress } = options;

  if (method === "GET" && url.pathname === "/api/health") {
    first(database, "SELECT 1 AS ok");
    const version = first<{ user_version: number }>(database, "PRAGMA user_version");
    return json({
      status: "ok",
      database: "ok",
      schemaVersion: Number(version?.user_version ?? 0),
    });
  }

  if (method === "GET" && (url.pathname === "/api/bootstrap" || url.pathname === "/api/me"))
    return handleSessionRequest(ctx);

  if (method === "POST" && url.pathname === "/api/setup") {
    return getAuthCredentials(environment)
      ? jsonError(409, "AUTH_MANAGED_BY_ENV", "登录凭据由环境变量管理，无需网页初始化")
      : jsonError(503, "AUTH_NOT_CONFIGURED", "请先配置 XIANGYING_USERNAME 和 XIANGYING_PASSWORD");
  }

  if (method === "POST" && url.pathname === "/api/auth/login") {
    const payload = await readJson<{ username?: unknown; password?: unknown }>(request, 64 * 1024);
    if (!payload || typeof payload.username !== "string" || typeof payload.password !== "string")
      return jsonError(400, "INVALID_LOGIN", "请输入用户名和密码");
    const username = payload.username;
    const password = payload.password;
    if (username.length > LOGIN_USERNAME_MAX_LENGTH)
      return jsonError(400, "INVALID_LOGIN", "用户名或密码格式无效");
    const credentials = getAuthCredentials(environment);
    if (!credentials)
      return jsonError(
        503,
        "AUTH_NOT_CONFIGURED",
        "请先配置 XIANGYING_USERNAME 和 XIANGYING_PASSWORD",
      );
    const attemptKey = loginClientKey(request, environment, clientAddress, username);
    const addressKey = loginClientKey(request, environment, clientAddress);
    return await withLoginAttemptLock(database, attemptKey, async () => {
      const timestamp = now();
      const attempt = getLoginAttempt(database, attemptKey, timestamp);
      const addressAttempt = getLoginAttempt(database, addressKey, timestamp, "login_address");
      const retryAfter = Math.max(attempt.blockedUntil, addressAttempt.blockedUntil) - timestamp;
      if (retryAfter > 0)
        return jsonError(429, "TOO_MANY_LOGIN_ATTEMPTS", "登录尝试过于频繁，请稍后再试", {
          "Retry-After": String(retryAfter),
        });
      const user = await ensureEnvironmentUser(database, credentials, options.realtime);
      const storedPassword = first<StoredPassword>(
        database,
        "SELECT id, username, password_hash, password_salt, password_iterations FROM users WHERE id = ?",
        user.id,
      );
      const usernameMatches = constantTimeEqual(username, credentials.username);
      const passwordMatches = storedPassword
        ? constantTimeEqual(
            await derivePassword(
              password,
              storedPassword.password_salt,
              storedPassword.password_iterations,
            ),
            storedPassword.password_hash,
          )
        : false;
      if (!usernameMatches || !passwordMatches) {
        const userResult = recordFailedLogin(database, attemptKey, timestamp);
        const addressResult = recordFailedLogin(database, addressKey, timestamp, "login_address");
        if (!userResult.recorded || !addressResult.recorded) {
          const capacityRetryAfter = Math.max(
            userResult.recorded ? 0 : userResult.retryAfter,
            addressResult.recorded ? 0 : addressResult.retryAfter,
          );
          return jsonError(429, "TOO_MANY_LOGIN_ATTEMPTS", "登录尝试过于频繁，请稍后再试", {
            "Retry-After": String(capacityRetryAfter),
          });
        }
        return jsonError(401, "INVALID_CREDENTIALS", "用户名或密码不正确");
      }
      resetLoginAttempt(database, attemptKey);
      resetLoginAttempt(database, addressKey, "login_address");

      const session = createOpaqueToken();
      const createdAt = now();
      database
        .query(
          "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        )
        .run(await digestHex(session), user.id, createdAt, createdAt + SESSION_TTL);
      pruneUserSessions(database, user.id);
      const headers = new Headers();
      setSessionCookie(headers, request, session, environment, SESSION_COOKIE_TTL, clientAddress);
      return json({ user }, 200, headers);
    });
  }

  if (method === "POST" && url.pathname === "/api/auth/logout") {
    const session = cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
    if (session) {
      const tokenHash = await digestHex(session);
      database.query("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
      options.realtime?.revokeSession(tokenHash);
    }
    const headers = new Headers();
    setSessionCookie(headers, request, "", environment, 0, clientAddress);
    headers.set("Clear-Site-Data", '"cookies"');
    return json({ ok: true }, 200, headers);
  }

  return null;
}
