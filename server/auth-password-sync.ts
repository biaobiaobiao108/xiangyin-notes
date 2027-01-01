import {
  constantTimeEqual,
  derivePassword,
  digestHex,
  first,
  hashPassword,
  PASSWORD_ITERATIONS,
  type AuthCredentials,
  type SqliteDatabase,
  type UserRow,
} from "./core";

export type RealtimeSessionRevoker = {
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

/**
 * Reconciles the stored password hash with the environment credentials at
 * most once per credential signature per database: a changed env password
 * rehashes and revokes every session; an iteration-count upgrade only
 * rehashes. Concurrent callers share the in-flight task instead of racing
 * the same UPDATE.
 */
export async function syncEnvironmentPassword(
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
