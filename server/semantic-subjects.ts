const SUBJECT_STOP = new Set([
  "how",
  "what",
  "which",
  "where",
  "when",
  "why",
  "who",
  "can",
  "could",
  "should",
  "would",
  "will",
  "does",
  "did",
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "this",
  "that",
  "these",
  "those",
  "use",
  "using",
  "used",
  "ctrl",
  "control",
  "cmd",
  "command",
  "alt",
  "option",
  "shift",
  "meta",
  "fn",
  "tab",
  "tabs",
  "esc",
  "enter",
  "space",
  "arrow",
  "return",
  "backspace",
  "delete",
  "home",
  "end",
  "page",
  "close",
  "closed",
  "closing",
  "open",
  "reopen",
  "restore",
  "move",
  "focus",
  "switch",
  "next",
  "previous",
  "prev",
  "current",
  "key",
  "keys",
  "shortcut",
  "shortcuts",
  "left",
  "right",
  "up",
  "down",
]);

const GENERIC_HEADING = new Set([
  "overview",
  "introduction",
  "intro",
  "setup",
  "installation",
  "install",
  "usage",
  "example",
  "examples",
  "troubleshooting",
  "faq",
  "guide",
  "reference",
  "notes",
  "changelog",
  "configuration",
  "config",
  "advanced",
  "basic",
  "common",
  "quick",
  "start",
  "getting",
  "started",
  "user",
  "manual",
  "documentation",
  "docs",
  "tutorial",
]);

const GENERIC_HEADING_PHRASES = new Set([
  "quick start",
  "getting started",
  "configuration",
  "advanced",
  "basic usage",
  "advanced usage",
  "common usage",
  "common operations",
  "setup guide",
  "user guide",
  "overview",
  "introduction",
  "setup",
  "installation",
  "usage",
  "examples",
  "troubleshooting",
  "faq",
  "reference",
  "notes",
  "changelog",
]);

const GENERIC_HEADING_SUFFIXES = new Set([
  "guide",
  "tutorial",
  "manual",
  "reference",
  "overview",
  "notes",
  "documentation",
  "docs",
]);

function isGenericHeadingPhrase(value: string) {
  const tokens = value.split(/\s+/u).filter(Boolean);
  if (!tokens.length) return true;
  if (GENERIC_HEADING_PHRASES.has(value)) return true;
  if (GENERIC_HEADING_SUFFIXES.has(tokens.at(-1)!)) {
    const prefix = tokens.slice(0, -1);
    if (
      GENERIC_HEADING_PHRASES.has(prefix.join(" ")) ||
      prefix.every((token) => GENERIC_HEADING.has(token) || GENERIC_HEADING_PHRASES.has(token))
    )
      return true;
  }
  return tokens.every((token) => GENERIC_HEADING.has(token) || GENERIC_HEADING_PHRASES.has(token));
}

export function subjectTokens(text: string) {
  const tokens = text.normalize("NFKC").match(/\b[A-Za-z][A-Za-z0-9.+-]{2,}\b/g) ?? [];
  return [
    ...new Set(
      tokens.map((token) => token.toLowerCase()).filter((token) => !SUBJECT_STOP.has(token)),
    ),
  ];
}

function normalizedHeadingSegment(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^\s*\d+(?:\.\d+)*[.、)]?\s*/u, "")
    .replace(/[`*_~#>|：:]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function headingSubjects(heading: string) {
  try {
    const path = JSON.parse(heading);
    const segments = Array.isArray(path) ? path.map(String) : [String(path)];
    const owners = new Set<string>();
    for (const segment of segments) {
      const normalized = normalizedHeadingSegment(segment);
      if (!normalized || isGenericHeadingPhrase(normalized)) continue;
      for (const subject of subjectTokens(normalized)) {
        if (!GENERIC_HEADING.has(subject)) owners.add(subject);
      }
    }
    return owners;
  } catch {
    return new Set<string>();
  }
}

export function evidenceMatchesTargets(title: string, heading: string, targets: Set<string>) {
  if (!targets.size) return true;
  const owners = headingSubjects(heading);
  if (owners.size) return [...owners].some((owner) => targets.has(owner));
  const [primary, ...rest] = subjectTokens(title).filter(
    (subject) => !GENERIC_HEADING.has(subject),
  );
  return rest.length === 0 && primary !== undefined && targets.has(primary);
}

export function subjectTargets(query: string, notes: readonly { title: string }[]) {
  const candidates = subjectTokens(query).filter((token) => !GENERIC_HEADING.has(token));
  if (!candidates.length || !notes.length) return new Set<string>();
  const vocabulary = new Set(notes.flatMap((note) => subjectTokens(note.title)));
  return new Set(candidates.filter((token) => vocabulary.has(token)));
}
