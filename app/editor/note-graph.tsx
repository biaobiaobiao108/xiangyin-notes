import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Expand, Minus, Plus, X, ExternalLink, Network, Focus } from "lucide-react";
import type { GraphNode, GraphReference } from "../../shared/note-graph";
import { api } from "../api";
import { FloatingScrollbar } from "../floating-scrollbar";
import { cleanDisplayTitle, cleanSnippetForDisplay } from "./backlink-display";
import { attachGraph } from "./graph-canvas";
import { mergeGraph, mergeMentions, type GraphData } from "./graph-model";

function References({ node, graph }: { node: GraphNode; graph: GraphData }) {
  const mentions = graph.edges.filter(
    (edge) =>
      edge.mentionSnippet !== undefined && (edge.source === node.id || edge.target === node.id),
  );
  const titles = new Map(graph.nodes.map((n) => [n.id, n.title]));
  const [refs, setRefs] = useState<GraphReference[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    api
      .getGraphReferences(node.id, offset, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setRefs((old) => [...old, ...page.references]);
        setMore(page.more);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [node.id, offset, retry]);
  return (
    <>
      {mentions.map((edge) => {
        const incoming = edge.target === node.id;
        return (
          <article key={edge.source + ":" + edge.target}>
            <strong>
              {incoming ? "被提及于" : "提及"} ·{" "}
              {cleanDisplayTitle(titles.get(incoming ? edge.source : edge.target))}
              {edge.count > 1 && ` · ${edge.count} 次`}
            </strong>
            <p>{cleanSnippetForDisplay(edge.mentionSnippet!)}</p>
          </article>
        );
      })}
      {refs.map((ref, i) => {
        const incoming = ref.target === node.id;
        return (
          <article key={i}>
            <strong>
              {incoming ? "来自" : "引用"} ·{" "}
              {cleanDisplayTitle(incoming ? ref.sourceTitle : ref.targetTitle)}
              {ref.count > 1 && ` · ${ref.count} 次`}
            </strong>
            <p>{cleanSnippetForDisplay(ref.snippet, ref.target, ref.targetTitle)}</p>
          </article>
        );
      })}
      {loading ? (
        <p role="status">正在加载引用…</p>
      ) : error ? (
        <button
          className="secondary-button"
          onClick={() => {
            setLoading(true);
            setError(false);
            setRetry((v) => v + 1);
          }}
        >
          加载引用失败，重试
        </button>
      ) : more ? (
        <button
          className="secondary-button"
          onClick={() => {
            setLoading(true);
            setOffset(refs.length);
          }}
        >
          更多引用
        </button>
      ) : !refs.length && !mentions.length ? (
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
  onCount: (count: number) => void;
};
export default function NoteGraph({ noteId, selected, onSelect, onOpen, onCount }: Props) {
  const [center, setCenter] = useState(noteId);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [query, setQuery] = useState<{ id: string; offset: number; cursor?: string }>({
    id: noteId,
    offset: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"图谱布局失败" | "图谱加载失败" | "提及加载失败" | null>(null);
  const zoomLabel = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ReturnType<typeof attachGraph> | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const select = useEffectEvent(onSelect);
  const open = useEffectEvent(onOpen);
  const count = useEffectEvent(onCount);
  const current = useEffectEvent(() => graph);
  const ready = !!graph;
  const node = graph?.nodes.find((n) => n.id === selected);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function fetchGraph() {
      let next = current();
      let scanning = query.cursor !== undefined;
      try {
        if (!scanning) {
          const page = await api.getGraph(
            query.id,
            query.offset,
            next?.nodes.map((n) => n.id) ?? [],
            signal,
          );
          if (signal.aborted) return;
          next = mergeGraph(next, page);
          setGraph(next);
          count(next.nodes.length);
        }
        if (!next || next.limited || query.offset !== 0) return;
        scanning = true;
        const page = await api.getGraphMentions(query.id, signal, query.cursor);
        if (signal.aborted || (!page.unlinkedMentions.length && !page.nextCursor && !query.cursor))
          return;
        next = mergeMentions(next, query.id, page);
        setGraph(next);
        count(next.nodes.length);
      } catch {
        if (!signal.aborted) setError(scanning ? "提及加载失败" : "图谱加载失败");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void fetchGraph();
    return () => controller.abort();
  }, [query]);
  useLayoutEffect(() => {
    if (!ready) return;
    const canvas = canvasRef.current!;
    const instance = attachGraph(canvas, {
      select,
      open,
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
    if (scroll.current) scroll.current.scrollTop = 0;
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
    onCount(0);
    load(id);
  }
  function retry() {
    if (error === "图谱布局失败") reset(center);
    else if (error === "提及加载失败") load(query.id, 0, query.cursor ?? "");
    else load(query.id, query.offset);
  }
  const next = graph?.offsets.get(center);
  const expansion = node && graph?.offsets.get(node.id);
  function moreMentions(id: string) {
    const cursor = graph?.mentions.get(id);
    return (
      cursor &&
      !graph?.limited && (
        <button className="secondary-button" disabled={loading} onClick={() => load(id, 0, cursor)}>
          加载更多提及
        </button>
      )
    );
  }
  return (
    <section className="note-graph" aria-label="笔记关系" aria-busy={loading}>
      {graph && (
        <>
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
          <div className="graph-actions">
            {graph.edges.some((e) => e.mentionSnippet !== undefined) && (
              <span className="graph-mention-key">未链接提及</span>
            )}
            {center !== noteId && <button onClick={() => reset(noteId)}>返回当前笔记</button>}
            {graph.limited ? (
              <span role="status">已达显示上限，选中笔记可切换中心</span>
            ) : (
              next != null && (
                <button disabled={loading} onClick={() => load(center, next)}>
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
            <aside className="graph-detail" aria-label="笔记详情">
              <header>
                <div aria-live="polite">
                  <small>{node.notebookName}</small>
                  <h3>{cleanDisplayTitle(node.title)}</h3>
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
              </header>
              <div className="graph-buttons">
                <button onClick={() => onOpen(node.id)}>
                  <ExternalLink size={14} />
                  打开笔记
                </button>
                {!graph.limited && expansion !== null && (
                  <button disabled={loading} onClick={() => load(node.id, expansion ?? 0)}>
                    <Network size={14} />
                    {expansion ? "继续展开" : "展开关联"}
                  </button>
                )}
                {node.id !== center && (
                  <button
                    className="icon-button"
                    aria-label="以此笔记为中心"
                    onClick={() => reset(node.id)}
                  >
                    <Focus size={16} />
                  </button>
                )}
              </div>
              <div className="graph-scroll">
                <div ref={scroll} id="graph-references" className="floating-scrollbar-target">
                  {node.id !== center && moreMentions(node.id)}
                  <References key={node.id} node={node} graph={graph} />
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
      {(loading || error) && (
        <div className="graph-status" role="status">
          {error ? <button onClick={retry}>{error}，重试</button> : "正在加载图谱…"}
        </div>
      )}
    </section>
  );
}
