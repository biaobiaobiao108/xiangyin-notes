import { fingerprint } from "./draft-record";

export const LOCAL_STORAGE_DRAFT_MAX_BYTES = 128 * 1024;
const DRAFT_DATABASE_NAME = "xiangying-notes-drafts";
const DRAFT_STORE_NAME = "drafts";

let draftDatabasePromise: Promise<IDBDatabase | null> | null = null;
// Keep only short fingerprints for the last value seen in each store. Recovery
// contents can be large, so completed drafts are never retained in memory.
const knownRecoveries = new Map<string, { local?: string; indexed?: string }>();
const MAX_KNOWN_RECOVERIES = 256;
const pendingOperations = new Map<string, { token: symbol; fingerprint?: string }>();
const pendingRecoveryReads = new Map<string, Set<{ invalidated: boolean }>>();

export function rememberRecovery(
  key: string,
  store: "local" | "indexed",
  serialized: string | null,
) {
  const known = knownRecoveries.get(key) ?? {};
  if (serialized === null) delete known[store];
  else known[store] = fingerprint(serialized);
  if (known.local === undefined && known.indexed === undefined) knownRecoveries.delete(key);
  else {
    knownRecoveries.delete(key);
    knownRecoveries.set(key, known);
    while (knownRecoveries.size > MAX_KNOWN_RECOVERIES) {
      const oldestKey = knownRecoveries.keys().next().value;
      if (oldestKey === undefined) break;
      knownRecoveries.delete(oldestKey);
    }
  }
}

export function knownRecovery(key: string) {
  return knownRecoveries.get(key);
}

export function invalidateRecoveryReads(key: string) {
  for (const read of pendingRecoveryReads.get(key) ?? []) read.invalidated = true;
}

export function beginRecoveryRead(key: string) {
  const read = { invalidated: false };
  const reads = pendingRecoveryReads.get(key) ?? new Set<{ invalidated: boolean }>();
  reads.add(read);
  pendingRecoveryReads.set(key, reads);
  return {
    isCurrent: () => !read.invalidated,
    finish: () => {
      reads.delete(read);
      if (reads.size === 0) pendingRecoveryReads.delete(key);
    },
  };
}

export function beginDraftOperation(key: string, serialized?: string) {
  const token = Symbol();
  const pendingFingerprint = serialized ? fingerprint(serialized) : undefined;
  const previousFingerprint = pendingOperations.get(key)?.fingerprint;
  pendingOperations.set(key, { token, fingerprint: pendingFingerprint });
  return {
    pendingFingerprints: [previousFingerprint, pendingFingerprint].filter(
      (value): value is string => Boolean(value),
    ),
    isCurrent: () => pendingOperations.get(key)?.token === token,
    finish: () => {
      if (pendingOperations.get(key)?.token === token) pendingOperations.delete(key);
    },
  };
}

export function pendingDraftFingerprint(key: string) {
  return pendingOperations.get(key)?.fingerprint;
}

export function readLocalDraft(key: string) {
  try {
    return {
      readable: true,
      serialized: window.localStorage.getItem(key),
    };
  } catch {
    return { readable: false, serialized: null };
  }
}

export function writeLocalDraft(key: string, serialized: string) {
  try {
    window.localStorage.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

export function removeLocalDraft(key: string) {
  try {
    window.localStorage.removeItem(key);
    rememberRecovery(key, "local", null);
  } catch {}
}

export function readLocalRecoveries(
  noteKey: string,
  records: Map<string, { local?: string; indexed?: string }>,
) {
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key && (key === noteKey || key.startsWith(`${noteKey}:`))) {
        const serialized = window.localStorage.getItem(key);
        if (serialized !== null) records.set(key, { local: serialized });
      }
    }
  } catch {}
}

export function removeLocalDraftIfUnchanged(
  key: string,
  previous: { readable: boolean; serialized: string | null },
) {
  if (!previous.readable || previous.serialized === null) return;
  try {
    if (window.localStorage.getItem(key) !== previous.serialized) return;
    window.localStorage.removeItem(key);
    rememberRecovery(key, "local", null);
  } catch {}
}

function canUseIndexedDb() {
  return typeof window !== "undefined" && typeof indexedDB !== "undefined";
}

function openDraftDatabase() {
  if (!canUseIndexedDb()) return Promise.resolve<IDBDatabase | null>(null);
  if (draftDatabasePromise) return draftDatabasePromise;
  const pending = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DRAFT_DATABASE_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DRAFT_STORE_NAME))
          request.result.createObjectStore(DRAFT_STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        if (draftDatabasePromise === pending) draftDatabasePromise = null;
        resolve(null);
      };
      request.onblocked = () => {
        if (draftDatabasePromise === pending) draftDatabasePromise = null;
        resolve(null);
      };
    } catch {
      if (draftDatabasePromise === pending) draftDatabasePromise = null;
      resolve(null);
    }
  });
  draftDatabasePromise = pending;
  return pending;
}

export async function writeIndexedDraft(key: string, serialized: string, isCurrent: () => boolean) {
  const database = await openDraftDatabase();
  if (!database || !isCurrent()) return false;
  return await new Promise<boolean>((resolve) => {
    try {
      const transaction = database.transaction(DRAFT_STORE_NAME, "readwrite");
      transaction.objectStore(DRAFT_STORE_NAME).put(serialized, key);
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function readIndexedDraft(key: string) {
  const database = await openDraftDatabase();
  if (!database) return null;
  return await new Promise<string | null>((resolve) => {
    try {
      const request = database
        .transaction(DRAFT_STORE_NAME, "readonly")
        .objectStore(DRAFT_STORE_NAME)
        .get(key);
      request.onsuccess = () => resolve(typeof request.result === "string" ? request.result : null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function readIndexedRecoveries(
  noteKey: string,
  records: Map<string, { local?: string; indexed?: string }>,
) {
  const database = await openDraftDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = database.transaction(DRAFT_STORE_NAME, "readonly");
      const request = transaction
        .objectStore(DRAFT_STORE_NAME)
        .openCursor(IDBKeyRange.bound(noteKey, `${noteKey}:\uffff`));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const key = cursor.key;
        if (
          typeof key === "string" &&
          (key === noteKey || key.startsWith(`${noteKey}:`)) &&
          typeof cursor.value === "string"
        ) {
          records.set(key, { ...records.get(key), indexed: cursor.value });
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => resolve();
      transaction.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteIndexedDraft(
  key: string,
  matches: (serialized: string) => boolean,
  isCurrent: () => boolean,
) {
  const database = await openDraftDatabase();
  if (!database || !isCurrent()) return false;
  return await new Promise<boolean>((resolve) => {
    let removed = false;
    try {
      const transaction = database.transaction(DRAFT_STORE_NAME, "readwrite");
      const store = transaction.objectStore(DRAFT_STORE_NAME);
      const request = store.get(key);
      request.onsuccess = () => {
        if (!isCurrent() || typeof request.result !== "string" || !matches(request.result)) return;
        store.delete(key);
        removed = true;
      };
      transaction.oncomplete = () => resolve(removed);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export function clearDraftStorageState() {
  for (const read of [...pendingRecoveryReads.values()].flatMap((reads) => [...reads])) {
    read.invalidated = true;
  }
  pendingOperations.clear();
  knownRecoveries.clear();
}

export async function clearIndexedDrafts() {
  const database = await openDraftDatabase();
  if (!database) return;
  try {
    const transaction = database.transaction(DRAFT_STORE_NAME, "readwrite");
    transaction.objectStore(DRAFT_STORE_NAME).clear();
  } catch {}
}
