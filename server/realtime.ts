import type {
  WorkspaceChangeMessage,
  WorkspaceChangeResource,
  WorkspaceSyncMessage,
} from "../shared/realtime";
import {
  digestHex,
  getPublicOrigin,
  jsonError,
  now,
  SESSION_COOKIE,
  type ServerOptions,
  type SqliteDatabase,
} from "./core";
import { cleanupExpiredSessions, cookieValue, isResponse, requireUser } from "./routes/auth";

export const REALTIME_PATH = "/api/realtime";
export const REALTIME_CLIENT_ID_HEADER = "X-Xiangying-Client-Id";
export const REALTIME_HEARTBEAT_MS = 25_000;
export const MAX_CONNECTIONS_PER_USER = 32;

const CLIENT_ID_PATTERN = /^[\x21-\x7E]{1,128}$/u;

export type RealtimeSocketData = {
  userId: string;
  clientId: string | null;
  sessionTokenHash?: string;
};

function normalizeClientId(value: string | null | undefined) {
  const normalized = value?.trim() ?? "";
  return normalized && CLIENT_ID_PATTERN.test(normalized) ? normalized : null;
}

export function requestClientId(request: Request) {
  return normalizeClientId(request.headers.get(REALTIME_CLIENT_ID_HEADER));
}

export function realtimeClientIdFromUrl(request: Request) {
  return normalizeClientId(new URL(request.url).searchParams.get("clientId"));
}

// socket 已关闭或发送通道已断开时 close 会抛错；连接已被移除，失败无后续动作。
function closeSocket(
  socket: Bun.ServerWebSocket<RealtimeSocketData>,
  code: number,
  reason: string,
) {
  try {
    socket.close(code, reason);
  } catch {
    // 见 closeSocket 定义处的说明。
  }
}

export class RealtimeHub {
  private readonly connections = new Map<string, Set<Bun.ServerWebSocket<RealtimeSocketData>>>();
  private readonly revisions = new Map<string, number>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly database?: SqliteDatabase) {}

  private hasActiveSession(socket: Bun.ServerWebSocket<RealtimeSocketData>) {
    const { userId, sessionTokenHash } = socket.data ?? {};
    // Unit-level hubs without a database retain their in-memory behavior.
    // The production hub always has a database and must fail closed when the
    // upgraded socket is missing its session identity.
    if (!this.database) return true;
    if (!sessionTokenHash || !userId) return false;
    try {
      return Boolean(
        this.database
          .query(
            `
        SELECT 1 AS active
        FROM sessions
        WHERE token_hash = ? AND user_id = ? AND expires_at > ?
      `,
          )
          .get(sessionTokenHash, userId, now()),
      );
    } catch {
      // If session state cannot be checked, fail closed for realtime delivery.
      return false;
    }
  }

  private closeMatching(
    predicate: (socket: Bun.ServerWebSocket<RealtimeSocketData>) => boolean,
    reason: string,
  ) {
    for (const userConnections of this.connections.values()) {
      for (const socket of userConnections) {
        if (!predicate(socket)) continue;
        this.remove(socket);
        closeSocket(socket, 1008, reason);
      }
    }
  }

  revokeUser(userId: string) {
    this.closeMatching((socket) => socket.data?.userId === userId, "session revoked");
  }

  revokeSession(tokenHash: string) {
    this.closeMatching((socket) => socket.data?.sessionTokenHash === tokenHash, "session revoked");
  }

  add(socket: Bun.ServerWebSocket<RealtimeSocketData>) {
    const userId = socket.data?.userId;
    if (!userId) return;
    const userConnections =
      this.connections.get(userId) ?? new Set<Bun.ServerWebSocket<RealtimeSocketData>>();
    if (userConnections.size >= MAX_CONNECTIONS_PER_USER) {
      const oldest = userConnections.values().next().value;
      if (oldest) {
        userConnections.delete(oldest);
        closeSocket(oldest, 1008, "connection limit exceeded");
      }
    }
    userConnections.add(socket);
    this.connections.set(userId, userConnections);

    const syncMessage: WorkspaceSyncMessage = {
      type: "workspace.sync",
      revision: this.revisions.get(userId) ?? 0,
    };
    try {
      socket.sendText(JSON.stringify(syncMessage));
    } catch {
      this.remove(socket);
      closeSocket(socket, 1011, "sync failed");
    }
  }

  remove(socket: Bun.ServerWebSocket<RealtimeSocketData>) {
    const userId = socket.data?.userId;
    if (!userId) return;
    const userConnections = this.connections.get(userId);
    if (!userConnections) return;
    userConnections.delete(socket);
    if (!userConnections.size) this.connections.delete(userId);
  }

  publish(
    userId: string,
    change: { resource: WorkspaceChangeResource; noteId?: string },
    sourceClientId: string | null = null,
  ) {
    const revision = (this.revisions.get(userId) ?? 0) + 1;
    this.revisions.set(userId, revision);
    const userConnections = this.connections.get(userId);
    if (!userConnections?.size) return;

    const message: WorkspaceChangeMessage = {
      type: "workspace.changed",
      revision,
      resource: change.resource,
      ...(change.noteId ? { noteId: change.noteId } : {}),
    };
    const serialized = JSON.stringify(message);
    const revokedSockets: Bun.ServerWebSocket<RealtimeSocketData>[] = [];
    const deadSockets: Bun.ServerWebSocket<RealtimeSocketData>[] = [];
    for (const socket of userConnections) {
      if (!this.hasActiveSession(socket)) {
        revokedSockets.push(socket);
        continue;
      }
      if (sourceClientId && socket.data?.clientId === sourceClientId) continue;
      try {
        socket.sendText(serialized);
      } catch {
        deadSockets.push(socket);
      }
    }
    for (const socket of revokedSockets) {
      this.remove(socket);
      closeSocket(socket, 1008, "session revoked");
    }
    for (const socket of deadSockets) {
      this.remove(socket);
      closeSocket(socket, 1011, "send failed");
    }
  }

  startHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const revokedSockets: Bun.ServerWebSocket<RealtimeSocketData>[] = [];
      const deadSockets: Bun.ServerWebSocket<RealtimeSocketData>[] = [];
      for (const userConnections of this.connections.values()) {
        for (const socket of userConnections) {
          if (!this.hasActiveSession(socket)) {
            revokedSockets.push(socket);
            continue;
          }
          try {
            socket.ping();
          } catch {
            deadSockets.push(socket);
          }
        }
      }
      for (const socket of revokedSockets) {
        this.remove(socket);
        closeSocket(socket, 1008, "session revoked");
      }
      for (const socket of deadSockets) {
        this.remove(socket);
        closeSocket(socket, 1011, "heartbeat failed");
      }
    }, REALTIME_HEARTBEAT_MS);
  }

  stop() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const userConnections of this.connections.values()) {
      for (const socket of userConnections) {
        closeSocket(socket, 1001, "server shutting down");
      }
    }
    this.connections.clear();
  }

  getConnectionCount(userId?: string) {
    if (userId) return this.connections.get(userId)?.size ?? 0;
    let count = 0;
    for (const userConnections of this.connections.values()) count += userConnections.size;
    return count;
  }
}

export function publishWorkspaceChange(
  options: Pick<ServerOptions, "realtime"> | undefined,
  userId: string,
  change: { resource: WorkspaceChangeResource; noteId?: string },
  request?: Request,
) {
  options?.realtime?.publish(userId, change, request ? requestClientId(request) : null);
}

export async function upgradeRealtimeRequest(
  request: Request,
  server: Bun.Server<RealtimeSocketData>,
  options: ServerOptions,
): Promise<Response | null> {
  if (request.method !== "GET")
    return jsonError(405, "METHOD_NOT_ALLOWED", "实时连接只支持 GET", { Allow: "GET" });
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
    return jsonError(426, "UPGRADE_REQUIRED", "需要使用 WebSocket 连接");
  if (!options.realtime) return jsonError(503, "REALTIME_NOT_CONFIGURED", "实时连接暂不可用");

  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite === "same-site" || fetchSite === "cross-site") {
    return jsonError(403, "FORBIDDEN_ORIGIN", "非法的实时连接来源");
  }
  const origin = request.headers.get("Origin");
  if (origin) {
    const requestUrl = new URL(request.url);
    const allowedOrigins = new Set([requestUrl.origin]);
    try {
      allowedOrigins.add(
        getPublicOrigin(requestUrl, options.environment, request, options.clientAddress),
      );
    } catch {
      // 公开来源无法解析时只用请求自身 origin 继续校验。
    }
    if (!allowedOrigins.has(origin)) {
      return jsonError(403, "FORBIDDEN_ORIGIN", "非法的实时连接来源");
    }
  }

  cleanupExpiredSessions(options.database);
  const user = await requireUser(
    options.database,
    options.environment ?? {},
    request,
    options.realtime,
  );
  if (isResponse(user)) return user;

  const session = cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
  if (!session) return jsonError(401, "UNAUTHENTICATED", "请先登录");
  const sessionTokenHash = await digestHex(session);
  const data: RealtimeSocketData = {
    userId: user.id,
    clientId: realtimeClientIdFromUrl(request),
    sessionTokenHash,
  };

  const upgraded = server.upgrade(request, {
    data,
  });
  return upgraded ? null : jsonError(400, "REALTIME_UPGRADE_FAILED", "无法建立实时连接");
}
