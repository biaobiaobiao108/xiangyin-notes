import { useEffect, useState } from "react";
import { api } from "../api";
import type { GraphMatches, GraphNode } from "../../shared/note-graph";
import { cleanDisplayTitle } from "./backlink-display";

export function showGraphTags() {
  try {
    return localStorage.getItem("xiangying_graph_tags") !== "off";
  } catch (error) {
    console.warn(error);
    return true;
  }
}

export function GraphMatchesList({
  node,
  center,
  onOpen,
  expand,
  disabled,
  offset,
}: {
  node: GraphNode;
  center: string;
  onOpen: (id: string) => void;
  expand: (page: GraphMatches) => void;
  disabled: boolean;
  offset: number | null | undefined;
}) {
  const [page, setPage] = useState<GraphMatches>();
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState({ offset: 0 });
  const id = node.tagKey ? center : node.id;
  useEffect(() => {
    const controller = new AbortController();
    api.getGraphMatches(id, node.tagKey, request.offset, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setPage((prev) => ({ ...result, notes: [...(prev?.notes ?? []), ...result.notes] }));
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [id, node.tagKey, request]);
  function more() {
    if (page && page.nextOffset !== null) setRequest({ offset: page.nextOffset });
  }
  if (failed)
    return (
      <button
        className="graph-action-button"
        onClick={() => {
          setFailed(false);
          setRequest({ ...request });
        }}
      >
        关联加载失败，重试
      </button>
    );
  if (!page) return node.tagKey ? <p>正在加载…</p> : null;
  if (!page.notes.length) return node.tagKey ? <p>没有其他笔记使用此标签</p> : null;
  const start = offset ?? 0;
  const batch = page.notes.slice(start, start + 100);
  const next = start + batch.length;
  return (
    <article>
      {node.tagKey ? (
        offset !== null &&
        batch.length > 0 && (
          <button
            className="graph-action-button"
            disabled={disabled}
            onClick={() =>
              expand({
                notes: batch,
                nextOffset: next < page.notes.length ? next : page.nextOffset,
              })
            }
          >
            {start ? "继续展开关联" : "展开关联"}
          </button>
        )
      ) : (
        <strong>相关笔记</strong>
      )}
      {page.notes.map((n) => (
        <button className="graph-match" key={n.id} onClick={() => onOpen(n.id)}>
          {cleanDisplayTitle(n.title)}
          <small>{n.tags?.map((tag) => "#" + tag).join("  ") ?? n.notebookName}</small>
        </button>
      ))}
      {page.nextOffset !== null && (
        <button
          disabled={request.offset === page.nextOffset}
          className="graph-action-button"
          onClick={more}
        >
          加载更多
        </button>
      )}
    </article>
  );
}
