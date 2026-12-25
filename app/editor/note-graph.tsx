import { GraphMatchesList, showGraphTags } from "./graph-tags";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Expand, Minus, Plus, X, ExternalLink, Network, Focus } from "lucide-react";
import type { GraphNode, GraphReference } from "../../shared/note-graph";
import { api, ApiError } from "../api";
import { FloatingScrollbar } from "../floating-scrollbar";
import { useScrollEdges } from "../ui/use-scroll-edges";
import { cleanDisplayTitle, highlightSnippetParts } from "./backlink-display";
import { useGraphExit } from "./use-graph-exit";
import { attachGraph } from "./graph-canvas";
import {
  withoutTags,
  mergeGraph,
  mergeMentions,
  mergeOutgoingMentions,
  noteIds,
  sourceId,
  type MentionPoint,
  type GraphData,
} from "./graph-model";

import { GraphMention, refreshGraphAfterLink } from "./graph-mentions";

function References({ node }: { node: GraphNode }) {
  const [refs, setRefs] = useState<GraphReference[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const version = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api
      .getGraphReferences(node.id, offset, controller.signal, version.current)
      .then((page) => {
        if (controller.signal.aborted) return;
        if (offset === 0) setRefs(page.references);
        else setRefs((old) => [...old, ...page.references]);
        setMore(page.more);
        version.current = page.version;
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        // 跨页期间引用集合变化：丢弃已加载页，重新取首页而不是继续拼接。
        if (
          reason instanceof ApiError &&
          reason.status === 409 &&
          reason.code === "GRAPH_REFERENCES_CHANGED"
        ) {
          setRefs([]);
          setMore(false);
          version.current = null;
          setOffset(0);
          setLoading(true);
          setRetry((value) => value + 1);
          return;
        }
        setError(true);
        setLoading(false);
      });
    return () => controller.abort();
  }, [node.id, offset, retry]);
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !more || loading || error) return;
    const loadNext = () => {
      if (refs.length === offset) return;
      setLoading(true);
      setOffset(refs.length);
    };
    if (typeof IntersectionObserver === "undefined") {
      loadNext();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadNext();
      },
      { root: sentinel.closest("#graph-references"), rootMargin: "0px 0px 240px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [more, loading, error, refs.length, offset]);
  return (
    <>
      {refs.map((ref, i) => {
        const incoming = ref.target === node.id;
        return (
          <article key={i}>
            <strong>
              {incoming ? "来自" : "引用"} ·{" "}
              {cleanDisplayTitle(incoming ? ref.sourceTitle : ref.targetTitle)}
              {ref.count > 1 && ` · ${ref.count} 次`}
            </strong>
            <p>
              {highlightSnippetParts(ref.snippet, ref.targetTitle, ref.target).map((part, index) =>
                part.highlighted ? (
                  <mark className="backlink-snippet-mark" key={index}>
                    {part.text}
                  </mark>
                ) : (
                  part.text
                ),
              )}
            </p>
          </article>
        );
      })}
      <div ref={sentinelRef} aria-hidden="true" />
      {loading ? (
        <p role="status">正在加载引用…</p>
      ) : error ? (
        <button
          className="graph-action-button"
          onClick={() => {
            setLoading(true);
            setError(false);
            setRetry((v) => v + 1);
          }}
        >
          加载引用失败，重试
        </button>
      ) : !refs.length ? (
        <p>暂无引用</p>
      ) : null}
    </>
  );
}

type Props = {
  noteId: string;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  onCount: (count: number, mentions: number) => void;
  onBacklinkCountChange?: (count: number, incomplete: boolean) => void;
};
export default function NoteGraph({
  noteId,
  selected,
  onSelect,
  onOpen,
  onCount,
  onBacklinkCountChange,
}: Props) {
  const [tags, setTags] = useState(showGraphTags);
  const [center, setCenter] = useState(noteId);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [query, setQuery] = useState<{
    id: string;
    offset: number;
    cursor?: string;
    tagsOnly?: boolean;
  }>({
    id: noteId,
    offset: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"图谱布局失败" | "图谱加载失败" | "提及加载失败" | null>(null);
  const zoomLabel = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ReturnType<typeof attachGraph> | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const referenceScrollEdges = useScrollEdges(scroll, selected ?? "");
  const select = useEffectEvent(onSelect);
  const open = useEffectEvent(onOpen);
  const count = useEffectEvent((next: GraphData) =>
    onCount(
      new Set(next.nodes.filter((n) => !n.tagKey).map(sourceId)).size,
      next.nodes.filter((n) => n.mention).length,
    ),
  );
  useLayoutEffect(() => {
    if (graph) count(graph);
  }, [graph]);
  const [referenceVersions, setReferenceVersions] = useState(new Map<string, number>());
  const [pending, setPending] = useState<MentionPoint | null>(null);
  const [notice, setNotice] = useState("");
  const linkRequest = useRef<AbortController | null>(null);
  useEffect(() => () => linkRequest.current?.abort(), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const tagsEnabled = useEffectEvent(() => tags);
  const current = useEffectEvent(() => graph);
  const ready = !!graph;
  const detail = useRef<HTMLElement>(null);
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (selected || !ready) setLastSelected(selected);
  }, [selected, ready]);
  const node = graph?.nodes.find((n) => n.id === (selected ?? lastSelected));
  const closing = !!node && !selected;
  useGraphExit(detail, closing, () => setLastSelected(null));
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function fetchGraph() {
      let next = current();
      let scanning = query.cursor !== undefined;
      try {
        if (query.tagsOnly && next) {
          const page = await api.getGraphTags(center, signal);
          if (!signal.aborted) setGraph({ ...mergeGraph(next, page), offsets: next.offsets });
          return;
        }
        if (!scanning) {
          const page = await api.getGraph(
            query.id,
            query.offset,
            next ? noteIds(next) : [],
            signal,
          );
          if (signal.aborted) return;
          next = mergeGraph(next, page);
          if (tagsEnabled() && query.id === center && query.offset === 0) {
            const tagPage = await api.getGraphTags(center, signal);
            if (signal.aborted) return;
            const offsets = next.offsets;
            next = { ...mergeGraph(next, tagPage), offsets };
          }
          setGraph(next);
        }
        if (!next || next.nodesFull || query.offset !== 0) return;
        scanning = true;
        let page;
        try {
          page = await api.getGraphMentions(query.id, signal, query.cursor);
        } catch (reason) {
          if (!(
            reason instanceof ApiError &&
            reason.code === "BACKLINK_CURSOR_STALE" &&
            query.cursor
          ))
            throw reason;
          page = await api.getGraphMentions(query.id, signal);
          if (signal.aborted) return;
          const nodes = next.nodes.filter((node) => node.mention?.target !== query.id);
          const ids = new Set(nodes.map((node) => node.id));
          const mentionPages = new Map(next.mentionPages);
          mentionPages.delete(query.id);
          next = {
            ...next,
            nodes,
            mentionPages,
            edges: next.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
          };
          if (selectedRef.current && !ids.has(selectedRef.current)) select(null);
          setNotice("笔记已变化，已重新加载提及");
        }
        if (
          signal.aborted ||
          (!page.unlinkedMentions.length &&
            !page.outgoingMentions?.length &&
            !page.nextCursor &&
            !query.cursor)
        )
          return;
        next = mergeMentions(next, query.id, page);
        if (page.outgoingMentions?.length)
          next = mergeOutgoingMentions(next, query.id, page.outgoingMentions);
        setGraph(next);
      } catch {
        if (!signal.aborted) setError(scanning ? "提及加载失败" : "图谱加载失败");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void fetchGraph();
    return () => controller.abort();
  }, [query, center]);
  useLayoutEffect(() => {
    if (!ready) return;
    const canvas = canvasRef.current!;
    const instance = attachGraph(canvas, {
      select,
      open: (id) => (id.startsWith("tag:") ? select(id) : open(id)),
      scale: (value) => {
        const label = zoomLabel.current;
        if (label && label.textContent !== value + "%") label.textContent = value + "%";
      },
      error: () => setError("图谱布局失败"),
    });
    engine.current = instance;
    return () => {
      instance.destroy();
      engine.current = null;
    };
  }, [ready]);
  const anchor = useEffectEvent(() => query.id);
  useLayoutEffect(() => {
    if (graph) engine.current?.update(graph, anchor());
  }, [graph]);
  useLayoutEffect(() => {
    engine.current?.select(selected);
    if (selected && scroll.current) scroll.current.scrollTop = 0;
  }, [selected, graph]);
  function load(id: string, offset = 0, cursor?: string) {
    setError(null);
    setLoading(true);
    setQuery({ id, offset, cursor });
  }
  function reset(id: string) {
    onSelect(null);
    setCenter(id);
    setGraph(null);
    onCount(0, 0);
    load(id);
  }
  async function link(match: MentionPoint) {
    if (!graph || linkRequest.current || loading) return;
    const controller = new AbortController();
    linkRequest.current = controller;
    const { signal } = controller;
    setPending(match);
    setNotice("");
    let saved = false;
    try {
      await api.linkMention(match.target, {
        sourceNoteId: match.sourceNoteId,
        sourceVersion: match.sourceVersion,
        matchStart: match.matchIndex,
        matchEnd: match.matchIndex + match.matchText.length,
        matchText: match.matchText,
      });
      if (signal.aborted) return;
      saved = true;
      setReferenceVersions((previous) => {
        const next = new Map(previous);
        for (const id of [match.target, match.sourceNoteId]) next.set(id, (next.get(id) ?? 0) + 1);
        return next;
      });
      const next = await refreshGraphAfterLink(graph, match, signal);
      if (signal.aborted) return;
      setGraph(next);
      if (selectedRef.current === selected) {
        onSelect(match.sourceNoteId);
        canvasRef.current?.focus({ preventScroll: true });
      } else if (selectedRef.current && !next.nodes.some((n) => n.id === selectedRef.current))
        onSelect(null);
      setNotice("已添加链接");
      if (match.target === noteId && onBacklinkCountChange) {
        try {
          const { counts } = await api.getBacklinkCounts(noteId, { signal });
          if (!signal.aborted)
            onBacklinkCountChange(
              counts.linkedReferences + counts.unlinkedMentions,
              !counts.unlinkedMentionsComplete,
            );
        } catch {
          if (!signal.aborted) setNotice("已添加链接，徽标更新失败");
        }
      }
    } catch (reason) {
      if (signal.aborted) return;
      if (saved || (reason instanceof ApiError && [404, 409].includes(reason.status))) {
        reset(center);
        setNotice(
          saved
            ? "已添加链接，正在重新加载图谱"
            : reason instanceof ApiError
              ? reason.message
              : "提及已变化，请重新选择",
        );
      } else setNotice(reason instanceof ApiError ? reason.message : "添加链接失败，请重试");
    } finally {
      linkRequest.current = null;
      if (!signal.aborted) setPending(null);
    }
  }
  function retry() {
    if (error === "图谱布局失败") reset(center);
    else if (error === "提及加载失败") load(query.id, 0, query.cursor ?? "");
    else if (query.tagsOnly) {
      setLoading(true);
      setError(null);
      setQuery({ ...query });
    } else load(query.id, query.offset);
  }
  const next = graph?.offsets.get(center);
  const expansion = node && graph?.offsets.get(node.id);
  function moreMentions(id: string) {
    const cursor = graph?.mentions.get(id);
    return (
      cursor &&
      !graph?.nodesFull && (
        <button
          className="graph-action-button"
          disabled={loading || !!pending}
          onClick={() => load(id, 0, cursor)}
        >
          加载更多提及
        </button>
      )
    );
  }
  return (
    <section className="note-graph" aria-label="笔记关系" aria-busy={loading}>
      {graph && (
        <>
          <div className="graph-viewport">
            <canvas
              ref={canvasRef}
              tabIndex={0}
              role="application"
              aria-label="关系图谱，方向键选择笔记，回车打开，加减键缩放，数字零适合窗口"
            />
            <div className="graph-controls">
              <button
                type="button"
                className="icon-button"
                aria-label="缩小图谱"
                onClick={() => engine.current?.zoom(0.8)}
              >
                <Minus size={16} />
              </button>
              <span ref={zoomLabel}>100%</span>
              <button
                type="button"
                className="icon-button"
                aria-label="放大图谱"
                onClick={() => engine.current?.zoom(1.25)}
              >
                <Plus size={16} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="适合窗口"
                onClick={() => engine.current?.fit()}
              >
                <Expand size={16} />
              </button>
            </div>
          </div>
          <div className="graph-actions">
            <label>
              <input
                type="checkbox"
                checked={tags}
                disabled={loading || !!pending}
                onChange={() => {
                  onSelect(null);
                  if (tags) setGraph(withoutTags(graph));
                  else {
                    setLoading(true);
                    setError(null);
                    setQuery({ id: center, offset: 0, tagsOnly: true });
                  }
                  setTags(!tags);
                  try {
                    localStorage.setItem("xiangying_graph_tags", tags ? "off" : "on");
                  } catch (error) {
                    console.warn(error);
                  }
                }}
              />
              显示标签
            </label>
            {graph.nodes.some((n) => n.mention) && (
              <span className="graph-mention-key">未链接提及</span>
            )}
            {center !== noteId && (
              <button
                className="graph-action-button"
                disabled={!!pending}
                onClick={() => reset(noteId)}
              >
                返回当前笔记
              </button>
            )}
            {graph.edgesTruncated && !graph.nodesFull && <span role="status">已隐藏部分连线</span>}
            {graph.nodesFull ? (
              <span role="status">已达显示上限，选中笔记可切换中心</span>
            ) : (
              next != null && (
                <button
                  className="graph-action-button"
                  disabled={loading || !!pending}
                  onClick={() => load(center, next)}
                >
                  加载更多
                </button>
              )
            )}
            {moreMentions(center)}
          </div>
          {graph.nodes.length === 1 && !loading && !error && (
            <p className="graph-empty">
              {graph.mentions.has(center) ? "暂未找到关联笔记" : "暂无链接或提及"}
            </p>
          )}
          {node && (
            <aside
              ref={detail}
              inert={closing}
              data-closing={closing || undefined}
              className="graph-detail"
              aria-label="笔记详情"
            >
              <header>
                <div className="graph-detail-topline">
                  <small>
                    {node.notebookName}
                    {node.mention && " · 第 " + node.mention.ordinal + " 处提及"}
                  </small>
                  <div className="graph-buttons">
                    {!node.tagKey && (
                      <>
                        <button
                          className="graph-icon-button"
                          aria-label={`打开笔记：${cleanDisplayTitle(node.title)}`}
                          onClick={() => onOpen(sourceId(node))}
                        >
                          <ExternalLink size={15} strokeWidth={1.8} />
                        </button>
                        {!node.mention && !graph.nodesFull && expansion !== null && (
                          <button
                            className="graph-icon-button"
                            aria-label={expansion ? "继续展开关联" : "展开关联"}
                            disabled={loading || !!pending}
                            onClick={() => load(node.id, expansion ?? 0)}
                          >
                            <Network size={15} strokeWidth={1.8} />
                          </button>
                        )}
                        {sourceId(node) !== center && (
                          <button
                            className="graph-icon-button"
                            aria-label="以此笔记为中心"
                            disabled={!!pending}
                            onClick={() => reset(sourceId(node))}
                          >
                            <Focus size={15} strokeWidth={1.8} />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <button
                    className="icon-button"
                    aria-label="关闭详情"
                    onClick={() => {
                      onSelect(null);
                      canvasRef.current?.focus();
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>
                <h3 key={node.id} aria-live="polite">
                  {cleanDisplayTitle(node.title)}
                </h3>
              </header>
              <div
                className={`graph-scroll scroll-edge${referenceScrollEdges.before ? " has-scroll-before" : ""}${referenceScrollEdges.after ? " has-scroll-after" : ""}`}
              >
                <div ref={scroll} id="graph-references" className="floating-scrollbar-target">
                  {node.id !== center && moreMentions(node.id)}
                  {!node.mention && (
                    <GraphMatchesList
                      key={node.id}
                      node={node}
                      center={center}
                      onOpen={onOpen}
                      disabled={loading || !!pending || graph.nodesFull}
                      offset={expansion}
                      expand={(page) =>
                        setGraph(
                          mergeGraph(graph, {
                            nodes: [node, ...page.notes],
                            edges: page.notes.map((n) => ({
                              source: node.id,
                              target: n.id,
                              count: 1,
                            })),
                            nextOffset: page.nextOffset,
                            truncated: false,
                          }),
                        )
                      }
                    />
                  )}
                  {node.tagKey ? null : node.mention ? (
                    <GraphMention
                      match={node.mention}
                      title={
                        graph.nodes.find((n) => n.id === node.mention?.target)?.title ??
                        node.mention?.targetTitle
                      }
                      disabled={loading || !!pending}
                      busy={node.mention === pending}
                      onLink={() => void link(node.mention!)}
                    />
                  ) : (
                    <References
                      key={node.id + ":" + (referenceVersions.get(node.id) ?? 0)}
                      node={node}
                    />
                  )}
                </div>
                <FloatingScrollbar
                  scrollTargetRef={scroll}
                  controlsId="graph-references"
                  ariaLabel="引用片段滚动条"
                  placement="right"
                />
              </div>
            </aside>
          )}
        </>
      )}
      {notice && !loading && !error && (
        <div role="status" className="graph-status">
          {notice}
        </div>
      )}
      {(loading || error) && (
        <div className="graph-status" role="status">
          {error ? (
            <button className="graph-action-button" onClick={retry}>
              {error}，重试
            </button>
          ) : (
            "正在加载图谱…"
          )}
        </div>
      )}
    </section>
  );
}
