import type { SqliteDatabase } from "./db";
import { first, now } from "./sql";

export function json(payload: unknown, status = 200, headers: HeadersInit = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  if (!responseHeaders.has("Cache-Control")) responseHeaders.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(payload), { status, headers: responseHeaders });
}

export function jsonError(
  status: number,
  code: string,
  message: string,
  headers: HeadersInit = {},
) {
  return json({ error: { code, message } }, status, headers);
}

export type ReadBodyResult =
  { ok: true; bytes: Uint8Array } | { ok: false; reason: "invalid" | "too-large" };

type BodySource = Pick<Request, "headers" | "body">;

export async function readBodyBytes(
  request: BodySource,
  maxBytes: number,
): Promise<ReadBodyResult> {
  const contentLengthHeader = request.headers.get("Content-Length");
  const contentLength = contentLengthHeader === null ? null : Number(contentLengthHeader);
  if (contentLength !== null) {
    if (!Number.isInteger(contentLength) || contentLength < 0)
      return { ok: false, reason: "invalid" };
    if (contentLength > maxBytes) return { ok: false, reason: "too-large" };
  }

  const reader = request.body?.getReader();
  if (!reader) return { ok: true, bytes: new Uint8Array() };
  const chunks: Uint8Array[] = [];
  let buffer: Uint8Array | undefined;
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const offset = total;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The request is already being rejected; cancellation failure is not actionable here.
        }
        return { ok: false, reason: "too-large" };
      }
      if (contentLength !== null && total <= contentLength) {
        buffer ??= new Uint8Array(contentLength);
        buffer.set(value, offset);
      } else {
        if (buffer) {
          chunks.push(buffer.subarray(0, offset));
          buffer = undefined;
        }
        chunks.push(value);
      }
    }

    if (buffer)
      return { ok: true, bytes: total === buffer.length ? buffer : buffer.slice(0, total) };
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes };
  } catch {
    return { ok: false, reason: "invalid" };
  } finally {
    reader.releaseLock();
  }
}

const JSON_CONTENT_TYPE_RE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;.*)?$/iu;

export type ReadJsonResult<T> =
  { ok: true; value: T } | { ok: false; reason: "invalid" | "too-large" };

export function readJsonResult<T>(request: Request, maxBytes: number): Promise<ReadJsonResult<T>> {
  return readJsonResultImpl<T>(request, maxBytes);
}

async function readJsonResultImpl<T>(
  request: Request,
  maxBytes: number,
): Promise<ReadJsonResult<T>> {
  // Reject non-JSON bodies (defence in depth against cross-site form posts).
  // A missing Content-Type is still accepted so existing clients keep working.
  const contentType = request.headers.get("Content-Type")?.trim();
  if (contentType && !JSON_CONTENT_TYPE_RE.test(contentType))
    return { ok: false, reason: "invalid" };
  const body = await readBodyBytes(request, maxBytes);
  if (!body.ok) return body;

  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body.bytes)) as T };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

export async function readJson<T>(request: Request, maxBytes: number): Promise<T | null> {
  const result = await readJsonResult<T>(request, maxBytes);
  return result.ok ? result.value : null;
}

export async function readOptionalJson<T>(
  request: Request,
  maxBytes: number,
  tooLargeMessage = "请求体超过大小限制",
): Promise<{ ok: true; value: T | null } | { ok: false; response: Response }> {
  const result = await readJsonResult<T>(request, maxBytes);
  if (!result.ok && result.reason === "too-large") {
    return { ok: false, response: jsonError(413, "PAYLOAD_TOO_LARGE", tooLargeMessage) };
  }
  return { ok: true, value: result.ok ? result.value : null };
}

export function consumeFixedWindowRateLimit(
  database: SqliteDatabase,
  options: {
    action: string;
    key: string;
    windowSeconds: number;
    maxRequests: number;
    timestamp?: number;
  },
): { retryAfter: number } | null {
  const timestamp = options.timestamp ?? now();
  return database
    .transaction((): { retryAfter: number } | null => {
      const row = first<{ points: number; window_started_at: number }>(
        database,
        "SELECT points, window_started_at FROM rate_limits WHERE action = ? AND key = ?",
        options.action,
        options.key,
      );

      if (!row || timestamp - row.window_started_at >= options.windowSeconds) {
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
          .run(options.action, options.key, timestamp, timestamp);
        return null;
      }

      if (row.points >= options.maxRequests) {
        return {
          retryAfter: Math.max(1, row.window_started_at + options.windowSeconds - timestamp),
        };
      }

      database
        .query(
          "UPDATE rate_limits SET points = points + 1, updated_at = ? WHERE action = ? AND key = ?",
        )
        .run(timestamp, options.action, options.key);
      return null;
    })
    .immediate();
}
