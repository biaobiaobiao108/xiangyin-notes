import { useEffect, useState, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { SemanticCitation, SemanticNavigation } from "../../shared/types";
import { computeElementScrollTop } from "./document-navigation";
import { findSemanticEvidenceTarget, findSemanticNavigationMatch } from "./semantic-navigation";
import { searchHighlightPluginKey } from "../editor-search";
import { cancelScrollIntent, startScrollIntent } from "../ui/scroll-intent";

type SemanticNavigationParams = {
  editor: Editor | null;
  isLoading: boolean;
  noteId: string;
  noteVersion: number;
  reloadToken: number;
  semanticNavigation: SemanticNavigation | null;
  wikiLinkTitles: ReadonlyMap<string, string>;
  editorScrollRef: RefObject<HTMLDivElement | null>;
  documentRef: RefObject<HTMLDivElement | null>;
  beginExternalScroll: () => void;
};

export function useSemanticNavigation({
  editor,
  isLoading,
  noteId,
  noteVersion,
  reloadToken,
  semanticNavigation,
  wikiLinkTitles,
  editorScrollRef,
  documentRef,
  beginExternalScroll,
}: SemanticNavigationParams) {
  const [selectedCitation, setSelectedCitation] = useState<{
    navigation: SemanticNavigation;
    citation: SemanticCitation;
  }>();
  const currentCitation =
    selectedCitation?.navigation === semanticNavigation ? selectedCitation : undefined;
  const citations =
    semanticNavigation?.kind === "evidence" ? semanticNavigation.citations : undefined;

  useEffect(() => {
    if (!editor || isLoading || !semanticNavigation) return;
    if (semanticNavigation.kind === "legacy" && semanticNavigation.version !== noteVersion) return;
    const container = editorScrollRef.current;
    if (!container) return;
    let frame: number | null = null;
    const resolveTarget = (doc: ProseMirrorNode) => {
      if (semanticNavigation.kind === "evidence")
        return findSemanticEvidenceTarget(
          doc,
          currentCitation?.citation.evidence ?? semanticNavigation.evidence,
          wikiLinkTitles,
        );
      const match = findSemanticNavigationMatch(
        doc,
        semanticNavigation.snippet,
        semanticNavigation.position,
      );
      return match ? { kind: "text" as const, from: match.from, to: match.to } : null;
    };
    const scheduleNavigation = (retry = true) => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        if (editor.isDestroyed || !editor.isInitialized) return;
        const doc = editor.state.doc;
        const target = resolveTarget(doc);
        if (!target) return;
        if (target.kind === "text") {
          editor.view.dispatch(
            editor.state.tr.setMeta(searchHighlightPluginKey, {
              type: "semanticRange",
              match: target,
            }),
          );
        }
        // A newly mounted editor can append its trailing paragraph on this transaction.
        if (editor.state.doc !== doc) {
          if (retry) scheduleNavigation(false);
          return;
        }
        beginExternalScroll();
        startScrollIntent({
          container,
          content: documentRef.current,
          resolveTop: () => {
            if (editor.isDestroyed || editor.state.doc !== doc) return null;
            if (target.kind === "block") {
              const element = editor.view.nodeDOM(target.from);
              return element instanceof HTMLElement
                ? computeElementScrollTop(container, element)
                : null;
            }
            const coordinates = editor.view.coordsAtPos(target.from);
            return (
              container.scrollTop +
              coordinates.top -
              container.getBoundingClientRect().top -
              container.clientHeight / 3
            );
          },
        });
      });
    };
    const navigate = () => scheduleNavigation();
    editor.on("mount", navigate);
    editor.on("create", navigate);
    navigate();
    return () => {
      editor.off("mount", navigate);
      editor.off("create", navigate);
      if (frame !== null) cancelAnimationFrame(frame);
      cancelScrollIntent(container);
      if (container.isConnected && !editor.isDestroyed)
        editor.view.dispatch(
          editor.state.tr.setMeta(searchHighlightPluginKey, { type: "query", query: "" }),
        );
    };
  }, [
    editor,
    isLoading,
    noteId,
    noteVersion,
    reloadToken,
    semanticNavigation,
    currentCitation,
    wikiLinkTitles,
    editorScrollRef,
    documentRef,
    beginExternalScroll,
  ]);
  const selectCitation = (citation: SemanticCitation) => {
    if (semanticNavigation) setSelectedCitation({ navigation: semanticNavigation, citation });
  };
  return { citations, currentCitation: currentCitation?.citation, selectCitation };
}

export function SemanticCitations({
  citations,
  currentCitation,
  onSelect,
}: {
  citations: SemanticCitation[];
  currentCitation?: SemanticCitation;
  onSelect: (citation: SemanticCitation) => void;
}) {
  return (
    <div className="editor-semantic-citations" role="group" aria-label="搜索引文">
      {citations.map((citation) => (
        <button
          key={citation.snippet}
          type="button"
          className="text-button"
          aria-current={(currentCitation ?? citations[0]) === citation ? "location" : undefined}
          onClick={() => onSelect(citation)}
        >
          {citation.evidence.heading?.at(-1) ? (
            <strong>{citation.evidence.heading.at(-1)} </strong>
          ) : null}
          {citation.snippet}
        </button>
      ))}
    </div>
  );
}
