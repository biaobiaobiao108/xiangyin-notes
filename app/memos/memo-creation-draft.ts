import { createUuid } from "../uuid";

const SUBMISSION_FORMAT = "xiangying.memo-submission.v1";
const DRAFT_FORMAT = "xiangying.memo-draft.v1";

export type MemoSubmission = {
  id: string;
  markdown: string;
  createdAt?: number;
};

type DraftRecord = {
  markdown: string;
  submission?: MemoSubmission;
  updatedAt: number;
  closed?: boolean;
};

function parseDraft(serialized: string): DraftRecord {
  if (
    serialized.startsWith(`{"format":"${SUBMISSION_FORMAT}",`) ||
    serialized.startsWith(`{"format":"${DRAFT_FORMAT}",`)
  ) {
    try {
      const record = JSON.parse(serialized);
      if (typeof record.markdown === "string") {
        const updatedAt = Number.isSafeInteger(record.updatedAt) ? record.updatedAt : 0;
        const draft = { markdown: record.markdown, updatedAt, closed: record.closed === true };
        if (record.format === DRAFT_FORMAT) return draft;
        if (
          typeof record.id === "string" &&
          (record.createdAt === undefined || Number.isSafeInteger(record.createdAt))
        ) {
          return {
            ...draft,
            submission: { id: record.id, markdown: record.markdown, createdAt: record.createdAt },
          };
        }
      }
    } catch {
      // Older drafts can contain arbitrary Markdown, including JSON examples.
    }
  }
  return { markdown: serialized, updatedAt: 0 };
}

export function beginMemoCreationDraft(
  userKey: string,
  storage = globalThis as Pick<Window, "localStorage" | "sessionStorage">,
) {
  const legacyKey = `xiangying:memo-draft:${userKey || "default"}`;
  const prefix = `${legacyKey}:session:`;
  const key = `${prefix}${createUuid()}`;
  let previousKey: string | null = null;
  try {
    previousKey = storage.sessionStorage.getItem(legacyKey);
  } catch {
    // Durable drafts can still be recovered by timestamp.
  }

  type StoredDraft = DraftRecord & { key: string; serialized: string };
  function read(candidate: string): StoredDraft | undefined {
    const serialized = storage.localStorage.getItem(candidate);
    if (!serialized) return undefined;
    return { ...parseDraft(serialized), serialized, key: candidate };
  }

  let recovered: StoredDraft | undefined;
  try {
    const ownPointer = Boolean(previousKey?.startsWith(prefix));
    if (ownPointer) recovered = read(previousKey!);
    if (!recovered) {
      const fallbackToClosedOnly = ownPointer;
      recovered = fallbackToClosedOnly ? undefined : read(legacyKey);
      for (let index = 0; index < storage.localStorage.length; index += 1) {
        const candidate = storage.localStorage.key(index);
        if (!candidate?.startsWith(prefix)) continue;
        const draft = read(candidate);
        if (!draft) continue;
        // A tab whose own record was just cleared must not take over another
        // tab's still-open draft. A brand-new tab keeps the existing recovery
        // behavior for drafts left by a crashed tab.
        if (fallbackToClosedOnly && !draft.closed) continue;
        if (!recovered || draft.updatedAt > recovered.updatedAt) recovered = draft;
      }
    }
  } catch {
    // The composer reports storage errors on the first write.
  }

  let closed = false;
  const initial: DraftRecord = recovered ?? { markdown: "", updatedAt: 0 };
  function clearRecovered() {
    if (!recovered) return;
    if (storage.localStorage.getItem(recovered.key) === recovered.serialized)
      storage.localStorage.removeItem(recovered.key);
    recovered = undefined;
  }

  function rememberSession() {
    try {
      storage.sessionStorage.setItem(legacyKey, key);
    } catch {
      // The durable record remains available to a newly opened tab.
    }
  }

  return {
    initial,
    setClosed(value: boolean) {
      closed = value;
      const current = read(key);
      if (current && Boolean(current.closed) !== closed) {
        storage.localStorage.setItem(
          key,
          JSON.stringify({ ...JSON.parse(current.serialized), closed }),
        );
      }
    },
    write(markdown: string, submission?: MemoSubmission) {
      if (markdown) {
        const updatedAt = Date.now();
        const record = submission
          ? { format: SUBMISSION_FORMAT, ...submission, updatedAt, closed }
          : { format: DRAFT_FORMAT, markdown, updatedAt, closed };
        storage.localStorage.setItem(key, JSON.stringify(record));
      } else {
        storage.localStorage.removeItem(key);
      }
      rememberSession();
      // A duplicated tab can inherit a pointer to a draft whose editor is still open.
      if (recovered?.closed || recovered?.key === legacyKey) clearRecovered();
    },
    complete(submission: MemoSubmission) {
      storage.localStorage.removeItem(key);
      rememberSession();
      if (
        recovered?.closed ||
        recovered?.key === legacyKey ||
        recovered?.markdown === submission.markdown ||
        recovered?.submission?.id === submission.id
      )
        clearRecovered();
    },
  };
}
