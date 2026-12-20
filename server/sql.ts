import type { SqliteDatabase } from "./db";

export type SqlValue = string | number | null | Uint8Array | bigint;

export function now() {
  return Math.floor(Date.now() / 1000);
}

export function first<T>(database: SqliteDatabase, sql: string, ...values: SqlValue[]) {
  return database.query(sql).get(...values) as T | null | undefined;
}

export function all<T>(database: SqliteDatabase, sql: string, ...values: SqlValue[]) {
  return database.query(sql).all(...values) as T[];
}

export function escapeLikePattern(value: string) {
  return value.replace(/[!%_]/g, "!$&");
}
