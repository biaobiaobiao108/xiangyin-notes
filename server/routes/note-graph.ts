import { NOTE_ID_PATTERN } from "../../shared/note-id";
import {
  GRAPH_NODE_LIMIT,
  GRAPH_EDGE_LIMIT,
  type GraphEdge,
  type GraphNode,
  type GraphPage,
  type GraphReference,
} from "../../shared/note-graph";
import { all, first, json, jsonError, readOptionalJson, type RouteContext } from "../core";

const nodeFields = "n.id, n.title, b.name AS notebookName";
const notebookJoin = "JOIN notebooks b ON b.id=n.notebook_id AND b.user_id=n.user_id";

export async function noteGraph(
  { options: { database }, url, method, request }: RouteContext,
  userId: string,
  id: string,
) {
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const invalid = () => jsonError(400, "INVALID_ARGUMENT", "图谱参数无效");
  if (!Number.isSafeInteger(offset) || offset < 0) return invalid();
  // 展开时用请求体传递已有节点，避免数百个 UUID 超出代理的 URL 限制。
  let visible: string[] = [];
  if (method === "POST") {
    // One UUID occupies 39 bytes in a compact JSON array, plus the envelope and whitespace.
    const input = await readOptionalJson<{ visible?: unknown }>(request, GRAPH_NODE_LIMIT * 48);
    if (!input.ok) return input.response;
    const ids = input.value?.visible;
    if (
      !Array.isArray(ids) ||
      ids.length > GRAPH_NODE_LIMIT ||
      !ids.every((v) => typeof v === "string" && NOTE_ID_PATTERN.test(v))
    )
      return invalid();
    visible = ids;
  }
  const center = first<GraphNode>(
    database,
    `
      SELECT ${nodeFields} FROM notes n ${notebookJoin}
      WHERE n.user_id = ? AND n.id = ? AND n.deleted_at IS NULL
    `,
    userId,
    id,
  );
  if (!center) return jsonError(404, "NOTE_NOT_FOUND", "笔记不存在");
  if (url.searchParams.has("references")) {
    // OFFSET 分页依赖 s.updated_at 排序；跨页期间集合变化时用版本让客户端重取首页。
    const versionRow = first<{
      total: number;
      refs: number;
      newest: number;
      snippetBytes: number;
    }>(
      database,
      `
        SELECT count(*) AS total, coalesce(sum(l.reference_count), 0) AS refs,
          coalesce(max(s.updated_at), 0) AS newest, coalesce(sum(length(l.snippet)), 0) AS snippetBytes
        FROM note_links l
        JOIN notes s ON s.id = l.source_note_id AND s.user_id = l.user_id AND s.deleted_at IS NULL
        JOIN notes t ON t.id = l.target_note_id AND t.user_id = l.user_id AND t.deleted_at IS NULL
        WHERE ((l.user_id = ? AND l.source_note_id = ?) OR (l.user_id = ? AND l.target_note_id = ?))
        AND s.id != t.id
      `,
      userId,
      id,
      userId,
      id,
    );
    const version = `${versionRow?.total ?? 0}:${versionRow?.refs ?? 0}:${versionRow?.newest ?? 0}:${versionRow?.snippetBytes ?? 0}`;
    const expectedVersion = url.searchParams.get("version");
    if (offset > 0 && expectedVersion !== null && expectedVersion !== version) {
      return jsonError(409, "GRAPH_REFERENCES_CHANGED", "引用列表已变化，请重新加载");
    }
    const references = all<GraphReference>(
      database,
      `
        SELECT l.source_note_id AS source, l.target_note_id AS target, l.snippet, l.reference_count AS count,
          s.title AS sourceTitle, t.title AS targetTitle FROM note_links l
        JOIN notes s ON s.id = l.source_note_id AND s.user_id = l.user_id AND s.deleted_at IS NULL
        JOIN notes t ON t.id = l.target_note_id AND t.user_id = l.user_id AND t.deleted_at IS NULL
        WHERE ((l.user_id = ? AND l.source_note_id = ?) OR (l.user_id = ? AND l.target_note_id = ?))
        AND s.id != t.id ORDER BY s.updated_at DESC, l.id LIMIT 21 OFFSET ?
      `,
      userId,
      id,
      userId,
      id,
      offset,
    );
    return json({
      references: references.slice(0, 20),
      more: references.length > 20,
      version,
    });
  }
  const neighbors = all<GraphNode>(
    database,
    `
      WITH related(other, dir, refs) AS (
        SELECT source_note_id, 0, reference_count FROM note_links WHERE user_id = ? AND target_note_id = ?
        UNION ALL
        SELECT target_note_id, 1, reference_count FROM note_links WHERE user_id = ? AND source_note_id = ?
      )
      SELECT ${nodeFields} FROM related r JOIN notes n ON n.id = r.other ${notebookJoin}
      WHERE n.user_id = ? AND n.deleted_at IS NULL AND n.id != ?
      GROUP BY n.id ORDER BY (MIN(dir) != MAX(dir)) DESC, SUM(refs) DESC, n.updated_at DESC, n.id
      LIMIT 101 OFFSET ?
    `,
    userId,
    id,
    userId,
    id,
    userId,
    id,
    offset,
  );
  const nodes = [center, ...neighbors.slice(0, 100)];
  const ids = JSON.stringify([...new Set([...nodes.map((n) => n.id), ...visible])]);
  const edges = all<GraphEdge>(
    database,
    `
      WITH valid AS MATERIALIZED (
        SELECT id FROM notes WHERE user_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))
      )
      SELECT source_note_id AS source, target_note_id AS target, reference_count AS count
      FROM note_links WHERE user_id = ? AND source_note_id IN valid AND target_note_id IN valid
      AND source_note_id != target_note_id
      ORDER BY (source_note_id = ? OR target_note_id = ?) DESC, reference_count DESC, source_note_id, target_note_id LIMIT ?
    `,
    userId,
    ids,
    userId,
    id,
    id,
    GRAPH_EDGE_LIMIT + 1,
  );
  return json({
    nodes,
    edges: edges.slice(0, GRAPH_EDGE_LIMIT),
    nextOffset: neighbors.length > 100 ? offset + 100 : null,
    truncated: edges.length > GRAPH_EDGE_LIMIT,
  } satisfies GraphPage);
}
