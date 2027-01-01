import { createHash } from "node:crypto";
import type { NoteView } from "../shared/types";
import type { RealtimeHub } from "./realtime";
import type { SqliteDatabase } from "./db";

export { formatPreview, NOTE_PREVIEW_LIMIT, NOTE_PREVIEW_SCAN_LIMIT } from "./note-preview";
export {
  ASSET_REFERENCE_PATTERN,
  assetUrl,
  InvalidNoteAssetsError,
  noteAssetIds,
  noteImageSources,
  PRIVATE_ASSET_SOURCE_PATTERN,
  rewriteMarkdownAssetDestinations,
  thumbnailFromNoteRow,
  toImageAsset,
  validNoteImageSource,
  validNoteLinkDestination,
} from "./note-assets";

export type { SqliteDatabase };

export { getPublicOrigin, isSecureRequest, rateLimitClientAddress } from "./request-origin";

export function normalizeNoteTitle(value: string) {
  return value.trim() === "" ? "" : value;
}

export type ServerOptions = {
  database: SqliteDatabase;
  environment?: Record<string, string | undefined>;
  clientRoot?: string;
  assetRoot?: string;
  clientAddress?: string;
  realtime?: RealtimeHub;
};

export type AuthCredentials = {
  username: string;
  password: string;
};

export const AUTH_PASSWORD_RECOMMENDED_MIN_LENGTH = 12;

/**
 * Non-empty passwords stay accepted for compatibility with existing
 * deployments, but a short one is warned about once at startup. Login
 * throttling and PBKDF2 iterations remain the hard controls; this is
 * guidance, not a lockout.
 */
export function authPasswordWarning(credentials: AuthCredentials | null): string | null {
  if (!credentials) return null;
  if (credentials.password.length >= AUTH_PASSWORD_RECOMMENDED_MIN_LENGTH) return null;
  return `XIANGYING_PASSWORD 长度只有 ${credentials.password.length} 个字符，建议至少 ${AUTH_PASSWORD_RECOMMENDED_MIN_LENGTH} 个字符（口令仍可登录，此为弱口令提醒）`;
}

export type UserRow = {
  id: string;
  username: string;
};

export type NotebookRow = {
  id: string;
  user_id: string;
  name: string;
  color: string;
  is_system: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
};

export type NoteRow = {
  id: string;
  title: string;
  content_markdown: string;
  notebook_id: string;
  notebook_name: string;
  notebook_color: string;
  is_favorite: number;
  deleted_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
  thumbnail_asset_id: string | null;
  thumbnail_storage_path: string | null;
  thumbnail_original_name: string | null;
  thumbnail_mime_type: string | null;
  thumbnail_byte_size: number | null;
  thumbnail_width: number | null;
  thumbnail_height: number | null;
  thumbnail_created_at: number | null;
};

export type ImageAssetRow = {
  id: string;
  user_id: string;
  note_id: string | null;
  storage_path: string;
  original_name: string;
  mime_type: string;
  byte_size: number;
  width: number;
  height: number;
  document_order: number | null;
  created_at: number;
};

export type RateLimitEntry = {
  count: number;
  resetAt: number;
};

export type RouteContext = {
  request: Request;
  url: URL;
  method: string;
  segments: string[];
  options: ServerOptions;
};

export const SESSION_COOKIE = "xiangying_session";
export const SESSION_TTL = 60 * 60 * 24 * 30;
export const SESSION_COOKIE_TTL = 60 * 60 * 24 * 400;
export const SESSION_REFRESH_WINDOW = 60 * 60 * 24 * 7;
export const PASSWORD_ITERATIONS = 600_000;
export const LEGACY_PASSWORD_ITERATIONS = 100_000;
export const TOKEN_MIN_LENGTH = 32;
export const NOTE_PAGE_SIZE = 100;
export const BACKLINK_REFERENCE_LIMIT = 100;
export const BACKLINK_MENTION_LIMIT = 100;
export const BACKLINK_CANDIDATE_LIMIT = 100;
export const BACKLINK_SCAN_CHAR_LIMIT = 8 * 1024 * 1024;
export const NOTE_BODY_MAX_BYTES = 4_500_000;
export const NOTEBOOK_BODY_MAX_BYTES = 64 * 1024;
export const NOTE_CONTENT_MAX_LENGTH = 1_000_000;
export const LOGIN_WINDOW_SECONDS = 15 * 60;
export const LOGIN_MAX_FAILURES = 8;
// A separate, higher address budget stops username rotation without making a few typos block shared networks.
export const LOGIN_ADDRESS_MAX_FAILURES = 100;
export const LOGIN_BLOCK_SECONDS = 15 * 60;
export const LOGIN_ATTEMPT_MAX_ENTRIES = 2_000;
export const LOGIN_ATTEMPT_CLEANUP_INTERVAL_SECONDS = 60;
export const SESSION_CLEANUP_INTERVAL_SECONDS = 60;
export const NOTE_VIEWS: NoteView[] = ["all", "inbox", "favorites", "trash"];

export const welcomeMarkdown =
  "## 欢迎来到象映笔记\n\n这是你的第一个笔记。Windows 用户按下 **Alt + K**，macOS 用户按下 **Command + K**，即可打开命令菜单，开始记录你的想法。\n\n- 写下值得保留的东西\n- 用笔记本整理上下文\n- 随时整理值得保留的想法\n";

export { all, escapeLikePattern, first, now, type SqlValue } from "./sql";
export {
  consumeFixedWindowRateLimit,
  json,
  jsonError,
  readBodyBytes,
  readJson,
  readJsonResult,
  readOptionalJson,
  type ReadBodyResult,
  type ReadJsonResult,
} from "./http-body";
export {
  getNote,
  NOTE_FROM,
  NOTE_LIST_SELECT,
  NOTE_SELECT,
  parseIndexedTags,
  syncNoteTags,
  toFullNote,
  toNote,
  findNotesByTitlePattern,
  type TitleMatchRow,
} from "./note-row";

export function validText(value: unknown, maxLength: number) {
  return typeof value === "string" && value.length <= maxLength;
}

export function createOpaqueToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("base64url");
}

export async function digestHex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}

export async function derivePassword(
  password: string,
  saltHex: string,
  iterations = PASSWORD_ITERATIONS,
) {
  const passwordKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const salt = Buffer.from(saltHex, "hex");
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    passwordKey,
    256,
  );
  return Buffer.from(bits).toString("hex");
}

export async function hashPassword(password: string) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = Buffer.from(saltBytes).toString("hex");
  const hash = await derivePassword(password, salt);
  return { hash, salt, iterations: PASSWORD_ITERATIONS };
}

export function constantTimeEqual(a: string, value: string) {
  const hashA = createHash("sha256").update(a).digest();
  const hashB = createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function parseSearchTerms(query: string) {
  const parts = query.trim().split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  const ftsTokens: string[] = [];
  const directTokens: string[] = [];

  for (const part of parts) {
    const cleaned = part.replaceAll('"', "").trim();
    if (!cleaned) continue;
    tokens.push(cleaned);
    if (Array.from(cleaned).length >= 3) {
      ftsTokens.push(cleaned);
    } else {
      directTokens.push(cleaned);
    }
  }

  return { tokens, ftsTokens, directTokens };
}

export function buildFtsQuery(query: string) {
  return query
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}\p{N}_-]/gu, ""))
    .filter(Boolean)
    .map((part) => `"${part.replaceAll('"', '""')}"`)
    .join(" AND ");
}
