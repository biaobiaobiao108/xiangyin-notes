import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Expand, Minus, Plus, X, ExternalLink, Network, Focus } from "lucide-react";
import type { GraphNode, GraphReference } from "../../shared/note-graph";
import { api } from "../api";
import { FloatingScrollbar } from "../floating-scrollbar";
import { cleanDisplayTitle, cleanSnippetForDisplay } from "./backlink-display";
import { attachGraph } from "./graph-canvas";
import { mergeGraph, type GraphData } from "./graph-model";

function References({ node }: { node: GraphNode }) {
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
  onCount: (count: number) => void;
};
export default function NoteGraph({ noteId, selected, onSelect, onOpen, onCount }: Props) {
  const [center, setCenter] = useState(noteId);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [query, setQuery] = useState({ id: noteId, offset: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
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
    const previous = current();
    api
      .getGraph(query.id, query.offset, previous?.nodes.map((n) => n.id) ?? [], controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        const next = mergeGraph(previous, page);
        setGraph(next);
        count(next.nodes.length);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("图谱加载失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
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
  function load(id: string, offset = 0) {
    setError("");
    setLoading(true);
    setQuery({ id, offset });
  }
  function reset(id: string) {
    onSelect(null);
    setCenter(id);
    setGraph(null);
    onCount(0);
    load(id);
  }
  const next = graph?.offsets.get(center);
  const expansion = node && graph?.offsets.get(node.id);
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
          </div>
          {graph.nodes.length === 1 && (
            <p className="graph-empty">暂无链接，可在列表中查看未链接提及</p>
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
                  <References key={node.id} node={node} />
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
          {error ? (
            <button
              onClick={() =>
                error === "图谱布局失败" ? reset(center) : load(query.id, query.offset)
              }
            >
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
