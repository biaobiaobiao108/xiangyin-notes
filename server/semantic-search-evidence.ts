import { evidenceMatchesTargets, subjectTargets } from "./semantic-subjects";
import {
  isDefinitionQuery,
  queryTerms,
  queryWindowActionMatchers,
  selectHeadingEvidence,
  selectSemanticEvidence,
  SEMANTIC_EVIDENCE_CANDIDATES,
  semanticEvidenceTypeFor,
} from "./semantic-evidence";
import {
  NOTE_FROM,
  NOTE_LIST_SELECT,
  type NoteRow,
  parseIndexedTags,
  type SqliteDatabase,
  toNote,
} from "./core";
import { SEMANTIC_SEARCH_LIMIT, type SemanticConfig } from "./semantic-config";
import type { ScoredNote } from "./semantic-search";
import {
  projectSemanticSource,
  structuredSemanticChunks,
  type WikiLinkText,
  wikiLinkTextForUser,
} from "./semantic-chunks";
import type { NoteSummary } from "../shared/types";
import {
  FIELD_QUERY,
  fieldCitationMatches,
  operationCitationMatches,
  selectContrastEvidence,
  selectRareTermEvidence,
} from "./semantic-evidence-policy";

export type StructuredPassageRow = {
  version: number;
  text: string;
  start_offset: number;
  end_offset: number;
  heading: string;
  last_ordinal: number;
};

type RankedPassage = StructuredPassageRow & { ordinal: number; relevance?: number; fusion: number };

type EvidencePassage = {
  ordinal: number;
  text: string;
  start_offset: number;
  end_offset: number;
  heading: string;
  relevance?: number;
  fusion?: number;
  score?: number;
  expanded?: boolean;
};

type EvidenceSelection = {
  passage: EvidencePassage;
  evidence: ReturnType<typeof selectSemanticEvidence>;
};

type NoteEvidenceContext = {
  title: string;
  source: ReturnType<typeof projectSemanticSource>;
  config: SemanticConfig;
  signal?: AbortSignal;
};

export function structuredResultEvidence({
  database,
  config,
  userId,
  signal,
  query,
  scope: { visible, scopeParams },
  scores,
  byNote,
  windowQuery,
  operationQuery,
  targets,
  noAnswer,
  minimumScore,
  readPassage,
}: {
  database: SqliteDatabase;
  config: SemanticConfig;
  userId: string;
  signal?: AbortSignal;
  query: string;
  scope: { visible: string; scopeParams: string[] };
  scores: Map<string, ScoredNote>;
  byNote: Map<string, RankedPassage[]>;
  windowQuery: boolean;
  operationQuery: boolean;
  targets: ReturnType<typeof subjectTargets>;
  noAnswer: boolean;
  minimumScore: number;
  readPassage: (id: string, ordinal: number) => StructuredPassageRow | null;
}) {
  const citationOperationQuery = operationQuery && !isDefinitionQuery(query);
  const fieldQuery = !windowQuery && FIELD_QUERY.test(query);
  const actionMatchers = windowQuery ? (queryWindowActionMatchers(query) ?? []) : [];
  const read = database.query<
    NoteRow & { tags_json: string; evidence_markdown: string | null },
    (string | number)[]
  >(`
    SELECT ${NOTE_LIST_SELECT}, CASE WHEN ? THEN n.content_markdown END AS evidence_markdown
    FROM ${NOTE_FROM}
    JOIN semantic_structured_index i ON i.note_id = n.id AND i.version = n.semantic_revision AND i.config_hash = ?
    WHERE n.id = ? AND n.semantic_revision = ? AND ${visible}
  `);
  let wikiText: WikiLinkText | undefined;
  const notes: NoteSummary[] = [];
  const evidencePool = Math.min(byNote.size, SEMANTIC_SEARCH_LIMIT);
  for (const [id, matches] of byNote) {
    if (notes.length === evidencePool) break;
    const primary = matches[0];
    const needsEvidence =
      !noAnswer && primary.relevance !== undefined && primary.relevance >= minimumScore;
    const row = read.get(Number(needsEvidence), config.hash, id, primary.version, ...scopeParams);
    if (!row) continue;
    const vectorMatch = scores.get(id);
    const summary = {
      ...toNote(row, parseIndexedTags(row.tags_json)),
      semanticScore: vectorMatch?.revision === primary.version ? vectorMatch.score : undefined,
      semanticPosition: primary.ordinal / (primary.last_ordinal + 1),
    };
    if (row.evidence_markdown === null) {
      const heading: string[] = JSON.parse(primary.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    wikiText ??= wikiLinkTextForUser(database, userId);
    const source = projectSemanticSource(row.evidence_markdown, wikiText, true);
    const extract = (passage: EvidencePassage) =>
      selectSemanticEvidence(
        row.title,
        source,
        config,
        [
          {
            ordinal: passage.ordinal,
            text: passage.text,
            score: passage.relevance ?? passage.fusion ?? passage.score ?? 0,
            range: { start: passage.start_offset, end: passage.end_offset },
          },
        ],
        query,
      );
    const primaryEvidence = extract(primary);
    const context = { title: row.title, source, config, signal };
    let chosenPassage: EvidencePassage = primary;
    let chosenEvidence = primaryEvidence;
    let actionEvidence: EvidenceSelection[] = [];
    if (windowQuery) {
      const selected = selectWindowEvidence({
        context,
        matches,
        primaryEvidence,
        targets,
        minimumScore,
        actionMatchers,
        extract,
      });
      chosenPassage = selected.passage;
      chosenEvidence = selected.evidence;
      actionEvidence = selected.additional;
    } else {
      const selected = selectPassageEvidence({
        context,
        matches,
        shortlist: vectorMatch?.shortlist ?? [],
        query,
        fieldQuery,
        citationOperationQuery,
        readPassage: (ordinal) => readPassage(id, ordinal),
        extract,
      });
      if (selected) {
        chosenPassage = selected.passage;
        chosenEvidence = selected.evidence;
      }
    }
    if (windowQuery && chosenEvidence.direct !== true) {
      const heading: string[] = JSON.parse(chosenPassage.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    if (
      !windowQuery &&
      operationQuery &&
      targets.size &&
      !evidenceMatchesTargets(row.title, chosenPassage.heading, targets)
    ) {
      const heading: string[] = JSON.parse(chosenPassage.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    if (
      !windowQuery &&
      citationOperationQuery &&
      (!chosenEvidence.semanticSnippet ||
        !operationCitationMatches(
          query,
          chosenEvidence.semanticSnippet,
          chosenEvidence.kind,
          JSON.parse(chosenPassage.heading),
          chosenEvidence.direct,
          chosenEvidence.codeText,
          chosenEvidence.codeLanguage,
        ))
    ) {
      const heading: string[] = JSON.parse(chosenPassage.heading);
      notes.push({
        ...summary,
        semanticEvidence: { version: 1, heading: heading.length ? heading : undefined },
        semanticEvidenceType: heading.length ? "heading" : undefined,
      });
      continue;
    }
    if (fieldQuery) {
      const snippet = chosenEvidence.semanticSnippet;
      const directAnswer =
        snippet !== undefined &&
        fieldCitationMatches(query, snippet, chosenEvidence.kind, chosenEvidence.codeText);
      if (!directAnswer) {
        const headingPath: string[] = JSON.parse(chosenPassage.heading);
        const headingEvidence = selectHeadingEvidence(
          row.title,
          source,
          config,
          headingPath,
          query,
          chosenPassage.start_offset,
        );
        const headingSnippet = headingEvidence?.semanticSnippet;
        if (
          headingEvidence &&
          headingSnippet &&
          fieldCitationMatches(query, headingSnippet, headingEvidence.kind)
        ) {
          chosenEvidence = headingEvidence;
        } else {
          notes.push({
            ...summary,
            semanticEvidence: { version: 1, heading: headingPath.length ? headingPath : undefined },
            semanticEvidenceType: headingPath.length ? "heading" : undefined,
          });
          continue;
        }
      }
    }
    const { semanticEvidence, semanticSnippet } = chosenEvidence;
    const related: NonNullable<NoteSummary["semanticRelatedEvidence"]> = [];
    if (semanticSnippet && semanticEvidence.anchor) {
      const quoted = new Set([semanticSnippet]);
      for (const entry of actionEvidence) {
        if (!entry.evidence.semanticSnippet || !entry.evidence.semanticEvidence.anchor) continue;
        if (quoted.has(entry.evidence.semanticSnippet)) continue;
        quoted.add(entry.evidence.semanticSnippet);
        related.push({
          snippet: entry.evidence.semanticSnippet,
          evidence: entry.evidence.semanticEvidence,
        });
      }
    }
    notes.push({
      ...summary,
      semanticPosition: chosenPassage.ordinal / (primary.last_ordinal + 1),
      semanticSnippet,
      semanticEvidence,
      semanticEvidenceType: semanticEvidenceTypeFor(chosenEvidence),
      semanticRelatedEvidence: related.length ? related : undefined,
    });
  }
  if (operationQuery)
    notes.sort(
      (left, right) =>
        Number(Boolean(right.semanticSnippet)) - Number(Boolean(left.semanticSnippet)),
    );
  return notes;
}

function selectPassageEvidence({
  context: { title, source, config, signal },
  matches,
  shortlist,
  query,
  fieldQuery,
  citationOperationQuery,
  readPassage,
  extract,
}: {
  context: NoteEvidenceContext;
  matches: readonly RankedPassage[];
  shortlist: ScoredNote["shortlist"];
  query: string;
  fieldQuery: boolean;
  citationOperationQuery: boolean;
  readPassage: (ordinal: number) => StructuredPassageRow | null;
  extract: (passage: EvidencePassage) => EvidenceSelection["evidence"];
}): EvidenceSelection | undefined {
  const evidencePassages = new Map<number, EvidencePassage>();
  for (const passage of matches) {
    if (evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES) break;
    evidencePassages.set(passage.ordinal, passage);
  }
  for (const chunk of shortlist) {
    if (evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES) break;
    if (evidencePassages.has(chunk.ordinal)) continue;
    const evidenceRow = readPassage(chunk.ordinal);
    if (!evidenceRow) continue;
    evidencePassages.set(chunk.ordinal, {
      ordinal: chunk.ordinal,
      text: evidenceRow.text,
      start_offset: evidenceRow.start_offset,
      end_offset: evidenceRow.end_offset,
      heading: evidenceRow.heading,
      score: chunk.score,
    });
  }
  const anchors = [...evidencePassages.values()]
    .sort(
      (left, right) =>
        (right.relevance ?? right.fusion ?? right.score ?? 0) -
          (left.relevance ?? left.fusion ?? left.score ?? 0) || left.ordinal - right.ordinal,
    )
    .slice(0, 2);
  let supplemented = 0;
  for (const anchor of anchors) {
    for (const ordinal of [anchor.ordinal - 1, anchor.ordinal + 1]) {
      if (supplemented >= 2 || evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES + 2) break;
      if (ordinal < 0 || evidencePassages.has(ordinal)) continue;
      const evidenceRow = readPassage(ordinal);
      if (!evidenceRow || evidenceRow.heading !== anchor.heading) continue;
      evidencePassages.set(ordinal, {
        ordinal,
        text: evidenceRow.text,
        start_offset: evidenceRow.start_offset,
        end_offset: evidenceRow.end_offset,
        heading: evidenceRow.heading,
        score: anchor.score,
      });
      supplemented++;
    }
  }
  const choosePolicyEvidence = () => {
    const policyItems = [...evidencePassages.values()].map((passage) => ({
      passage,
      evidence: extract(passage),
    }));
    const accepted = policyItems
      .filter(({ passage, evidence }) => {
        const snippet = evidence.semanticSnippet;
        if (fieldQuery)
          return (
            snippet !== undefined &&
            fieldCitationMatches(query, snippet, evidence.kind, evidence.codeText)
          );
        if (citationOperationQuery)
          return (
            snippet !== undefined &&
            operationCitationMatches(
              query,
              snippet,
              evidence.kind,
              JSON.parse(passage.heading),
              evidence.direct,
              evidence.codeText,
              evidence.codeLanguage,
            )
          );
        return false;
      })
      .sort((left, right) => {
        const leftScore = left.passage.relevance ?? left.passage.score ?? 0;
        const rightScore = right.passage.relevance ?? right.passage.score ?? 0;
        return rightScore - leftScore || left.passage.ordinal - right.passage.ordinal;
      })[0];
    const policyEvidence = policyItems.map(({ passage, evidence }) => ({
      heading: passage.heading,
      kind: evidence.kind,
      ordinal: passage.ordinal,
      score: passage.relevance ?? passage.fusion ?? passage.score ?? 0,
      snippet: evidence.semanticSnippet,
      direct: evidence.direct,
      expanded: passage.expanded,
    }));
    const contrast = accepted ? undefined : selectContrastEvidence(policyEvidence, query);
    const rare =
      accepted || contrast
        ? undefined
        : selectRareTermEvidence(
            policyEvidence.filter(({ expanded }) => !expanded),
            query,
          );
    return (
      accepted ??
      policyItems.find(({ passage }) => passage.ordinal === contrast?.ordinal) ??
      policyItems.find(({ passage }) => passage.ordinal === rare?.ordinal)
    );
  };
  let selected = choosePolicyEvidence();
  if (!selected) {
    const sectionTerms = [...queryTerms(query)].map((term) => term.toLowerCase());
    const sectionCandidates: EvidencePassage[] = [];
    let ordinal = 0;
    let scanned = 0;
    let scannedCharacters = 0;
    for (const chunk of structuredSemanticChunks(title, source, config)) {
      if (ordinal >= 400 || signal?.aborted) break;
      const current = ordinal++;
      if (scanned >= 400 || scannedCharacters >= 100_000) break;
      if (evidencePassages.has(current)) continue;
      const heading = chunk.heading.join(" ").normalize("NFKC").toLowerCase();
      const headingHits = sectionTerms.filter((term) => heading.includes(term)).length;
      if (!headingHits) continue;
      const body = ("body" in chunk ? chunk.body : chunk.text).normalize("NFKC").toLowerCase();
      const bodyHits = sectionTerms.filter((term) => body.includes(term)).length;
      scanned++;
      scannedCharacters += chunk.text.length;
      sectionCandidates.push({
        ordinal: current,
        text: chunk.text,
        start_offset: chunk.start,
        end_offset: chunk.end,
        heading: JSON.stringify(chunk.heading),
        score: headingHits * 10 + bodyHits,
      });
    }
    sectionCandidates.sort(
      (left, right) => (right.score ?? 0) - (left.score ?? 0) || left.ordinal - right.ordinal,
    );
    for (const candidate of sectionCandidates.slice(0, 4)) {
      if (evidencePassages.size >= SEMANTIC_EVIDENCE_CANDIDATES + 6) break;
      evidencePassages.set(candidate.ordinal, { ...candidate, score: 0, expanded: true });
    }
    if (sectionCandidates.length) selected = choosePolicyEvidence();
  }
  return selected;
}

function selectWindowEvidence({
  context: { title, source, config, signal },
  matches,
  primaryEvidence,
  targets,
  minimumScore,
  actionMatchers,
  extract,
}: {
  context: NoteEvidenceContext;
  matches: readonly RankedPassage[];
  primaryEvidence: EvidenceSelection["evidence"];
  targets: ReturnType<typeof subjectTargets>;
  minimumScore: number;
  actionMatchers: NonNullable<ReturnType<typeof queryWindowActionMatchers>>;
  extract: (passage: EvidencePassage) => EvidenceSelection["evidence"];
}): EvidenceSelection & { additional: EvidenceSelection[] } {
  const primary = matches[0];
  type ReviewedEvidence = {
    passage: EvidencePassage;
    evidence: EvidenceSelection["evidence"];
    sameHeading: boolean;
    relevance: number;
  };
  const reviewed: ReviewedEvidence[] = [];
  const evaluated = new Set<number>();
  let fallbackHeading: string | undefined;
  const owned = (heading: string) => evidenceMatchesTargets(title, heading, targets);
  const review = (passage: EvidencePassage, sameHeading: boolean, relevance: number) => {
    if (evaluated.has(passage.ordinal)) return;
    evaluated.add(passage.ordinal);
    if (!owned(passage.heading)) return;
    fallbackHeading ??= passage.heading;
    const evidence = passage === primary ? primaryEvidence : extract(passage);
    if (!evidence.semanticSnippet || !evidence.semanticEvidence.anchor) return;
    reviewed.push({ passage, evidence, sameHeading, relevance });
  };
  const primaryOwned = owned(primary.heading);
  review(primary, primaryOwned, primary.relevance ?? 0);
  for (const passage of matches.slice(1)) {
    if (passage.relevance !== undefined && passage.relevance < minimumScore) continue;
    review(passage, passage.heading === primary.heading && primaryOwned, passage.relevance ?? 0);
  }
  const covered = () =>
    actionMatchers.every((matchesAction) =>
      reviewed.some(({ evidence }) => matchesAction(evidence.semanticSnippet ?? "")),
    );
  let scanned = 0;
  let scannedCharacters = 0;
  let iterated = 0;
  if (actionMatchers.length && !covered()) {
    let ordinal = 0;
    for (const chunk of structuredSemanticChunks(title, source, config)) {
      if (iterated++ >= 2000 || scanned >= 200 || scannedCharacters >= 120_000 || signal?.aborted)
        break;
      const current = ordinal++;
      if (evaluated.has(current)) continue;
      const heading = JSON.stringify(chunk.heading);
      if (!owned(heading)) continue;
      scanned++;
      scannedCharacters += chunk.text.length;
      review(
        {
          ordinal: current,
          text: chunk.text,
          start_offset: chunk.start,
          end_offset: chunk.end,
          heading,
          relevance: 0,
        },
        heading === primary.heading && primaryOwned,
        0,
      );
      if (covered()) break;
    }
  }
  if (!fallbackHeading) {
    let ordinal = 0;
    for (const chunk of structuredSemanticChunks(title, source, config)) {
      if (ordinal++ >= 200) break;
      const heading = JSON.stringify(chunk.heading);
      if (owned(heading)) {
        fallbackHeading = heading;
        break;
      }
    }
    fallbackHeading ??= JSON.stringify([title]);
  }
  const best = actionMatchers.map((matchesAction) => {
    const candidates = reviewed.filter(({ evidence }) =>
      matchesAction(evidence.semanticSnippet ?? ""),
    );
    candidates.sort(
      (left, right) =>
        Number(right.sameHeading) - Number(left.sameHeading) ||
        right.relevance - left.relevance ||
        left.passage.ordinal - right.passage.ordinal,
    );
    return candidates[0];
  });
  if (best.length && best.every((entry) => entry !== undefined)) {
    const first = best[0]!;
    const seen = new Set([first.passage.ordinal]);
    const additional: EvidenceSelection[] = [];
    for (const entry of best.slice(1)) {
      if (!entry || seen.has(entry.passage.ordinal)) continue;
      seen.add(entry.passage.ordinal);
      additional.push({ passage: entry.passage, evidence: entry.evidence });
    }
    return { passage: first.passage, evidence: { ...first.evidence, direct: true }, additional };
  }
  return {
    passage: fallbackHeading ? { ...primary, heading: fallbackHeading } : primary,
    evidence: { semanticEvidence: { version: 1 }, direct: false },
    additional: [],
  };
}
