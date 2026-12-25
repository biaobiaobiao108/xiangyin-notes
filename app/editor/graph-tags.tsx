import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import type { GraphMatches, GraphNode } from "../../shared/note-graph";
import { cleanDisplayTitle } from "./backlink-display";

export function GraphMatchesList({
  node,
  center,
  onOpen,
}: {
  node: GraphNode;
  center: string;
  onOpen: (id: string) => void;
}) {
  const [page, setPage] = useState<GraphMatches>();
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState<{ offset: number; version?: string }>({ offset: 0 });
  const id = node.tagKey ? center : node.id;
  useEffect(() => {
    const controller = new AbortController();
    api.getGraphMatches(id, node.tagKey, request.offset, controller.signal, request.version).then(
      (result) => {
        if (controller.signal.aborted) return;
        setPage((prev) => ({ ...result, notes: [...(prev?.notes ?? []), ...result.notes] }));
      },
      (reason: unknown) => {
        if (controller.signal.aborted) return;
        if (request.offset && reason instanceof ApiError && reason.code === "GRAPH_TAG_CHANGED") {
          setPage(undefined);
          setRequest({ offset: 0 });
          return;
        }
        setFailed(true);
      },
    );
    return () => controller.abort();
  }, [id, node.tagKey, request]);
  function more() {
    if (page && page.nextOffset !== null)
      setRequest({ offset: page.nextOffset, version: page.version });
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
  return (
    <article>
      {!node.tagKey && <strong>相关笔记</strong>}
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
