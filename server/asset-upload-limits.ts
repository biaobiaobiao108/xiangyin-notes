import { consumeFixedWindowRateLimit, first, jsonError, now, type UserRow } from "./core";
import type { SqliteDatabase } from "./core";

export const ASSET_UPLOAD_WINDOW_SECONDS = 60;
export const ASSET_UPLOAD_MAX_REQUESTS = 30;
export const ASSET_UPLOAD_HOURLY_MAX_BYTES = 200 * 1024 * 1024;
const ASSET_UPLOAD_HOURLY_WINDOW_SECONDS = 3600;

/** 上传入口限流：每分钟次数在读 body 前拦截；每小时体积在确认真实字节后按字节累计。 */
export function checkAssetUploadRateLimit(database: SqliteDatabase, user: UserRow) {
  const blocked = consumeFixedWindowRateLimit(database, {
    action: "asset-upload",
    key: user.id,
    windowSeconds: ASSET_UPLOAD_WINDOW_SECONDS,
    maxRequests: ASSET_UPLOAD_MAX_REQUESTS,
  });
  if (blocked)
    return jsonError(429, "TOO_MANY_ASSET_UPLOADS", "图片上传过于频繁，请稍后再试", {
      "Retry-After": String(blocked.retryAfter),
    });
  return null;
}

export function consumeAssetUploadBytes(
  database: SqliteDatabase,
  userId: string,
  byteSize: number,
) {
  const timestamp = now();
  return database
    .transaction((): { retryAfter: number } | null => {
      const row = first<{ points: number; window_started_at: number }>(
        database,
        "SELECT points, window_started_at FROM rate_limits WHERE action = 'asset-upload-bytes' AND key = ?",
        userId,
      );
      if (!row || timestamp - row.window_started_at >= ASSET_UPLOAD_HOURLY_WINDOW_SECONDS) {
        database
          .query(
            `INSERT INTO rate_limits (action, key, points, window_started_at, blocked_until, updated_at)
             VALUES ('asset-upload-bytes', ?, ?, ?, 0, ?)
             ON CONFLICT(action, key) DO UPDATE SET points = excluded.points,
               window_started_at = excluded.window_started_at, updated_at = excluded.updated_at`,
          )
          .run(userId, byteSize, timestamp, timestamp);
        return byteSize > ASSET_UPLOAD_HOURLY_MAX_BYTES
          ? { retryAfter: ASSET_UPLOAD_HOURLY_WINDOW_SECONDS }
          : null;
      }
      if (row.points + byteSize > ASSET_UPLOAD_HOURLY_MAX_BYTES)
        return {
          retryAfter: Math.max(
            1,
            row.window_started_at + ASSET_UPLOAD_HOURLY_WINDOW_SECONDS - timestamp,
          ),
        };
      database
        .query(
          "UPDATE rate_limits SET points = points + ?, updated_at = ? WHERE action = 'asset-upload-bytes' AND key = ?",
        )
        .run(byteSize, timestamp, userId);
      return null;
    })
    .immediate();
}
