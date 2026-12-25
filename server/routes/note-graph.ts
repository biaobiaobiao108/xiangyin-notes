import { neighborhood } from "../graph-neighborhood";
import { NOTE_SEARCH_REVISION_KEY } from "../db";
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
  if (url.searchParams.has("tags")) {
    const nodes = all<GraphNode>(
      database,
      `SELECT 'tag:' || tag_normalized AS id, '#' || tag AS title, '标签' AS notebookName, tag_normalized AS tagKey FROM note_tags WHERE user_id=? AND note_id=? ORDER BY position LIMIT ?`,
      userId,
      id,
      GRAPH_NODE_LIMIT,
    );
    return json({
      nodes: [center, ...nodes],
      edges: nodes.map((n) => ({ source: n.id, target: id, count: 1 })),
      nextOffset: null,
      truncated: nodes.length === GRAPH_NODE_LIMIT,
    });
  }
  const graphVersion = () =>
    first<{ value: string }>(
      database,
      "SELECT value FROM app_metadata WHERE key = ?",
      NOTE_SEARCH_REVISION_KEY,
    )!.value;
  const tag = url.searchParams.get("tag");
  if (tag !== null) {
    return database.transaction(() => {
      const version = graphVersion();
      const expected = url.searchParams.get("version");
      if (offset > 0 && expected !== null && expected !== version)
        return jsonError(409, "GRAPH_TAG_CHANGED", "标签关联已变化，请重新加载");
      const notes = all<GraphNode>(
        database,
        `SELECT ${nodeFields} FROM note_tags t JOIN notes n ON n.id=t.note_id AND n.user_id=t.user_id ${notebookJoin}
      WHERE t.user_id=? AND t.tag_normalized=? AND n.deleted_at IS NULL AND n.id<>?
      ORDER BY n.updated_at DESC,n.id LIMIT 101 OFFSET ?`,
        userId,
        tag,
        id,
        offset,
      );
      return json({
        version,
        notes: notes.slice(0, 100),
        nextOffset: notes.length > 100 ? offset + 100 : null,
      });
    })();
  }
  if (url.searchParams.has("related")) {
    const notes = all<GraphNode & { labels: string }>(
      database,
      `WITH matches AS MATERIALIZED (
        SELECT t.note_id, count(*) AS hits
        FROM note_tags a JOIN note_tags t ON t.user_id=a.user_id AND t.tag_normalized=a.tag_normalized
        WHERE a.user_id=?1 AND a.note_id=?2 AND t.note_id<>?2
        GROUP BY t.note_id
      ), best AS MATERIALIZED (
        SELECT n.id,n.title,n.notebook_id,n.user_id,n.updated_at,m.hits
        FROM matches m JOIN notes n ON n.id=m.note_id
        WHERE n.user_id=?1 AND n.deleted_at IS NULL
        AND n.id NOT IN (SELECT target_note_id FROM note_links WHERE user_id=?1 AND source_note_id=?2 AND target_note_id IS NOT NULL UNION SELECT source_note_id FROM note_links WHERE user_id=?1 AND target_note_id=?2)
        ORDER BY m.hits DESC,n.updated_at DESC,n.id LIMIT 5
      )
      SELECT ${nodeFields}, (SELECT json_group_array(a.tag ORDER BY a.position)
        FROM note_tags a JOIN note_tags t ON t.note_id=n.id AND t.tag_normalized=a.tag_normalized
        WHERE a.note_id=?2 AND a.user_id=?1 AND t.user_id=?1) AS labels
      FROM best n ${notebookJoin} ORDER BY n.hits DESC,n.updated_at DESC,n.id`,
      userId,
      id,
    );
    return json({
      notes: notes.map(({ labels, ...note }) => ({ ...note, tags: JSON.parse(labels) })),
      nextOffset: null,
    });
  }
  if (url.searchParams.has("references")) {
    return database.transaction(() => {
      // 笔记及其链接在同一事务中写入，分页版本和引用也必须取自同一快照。
      const version = graphVersion();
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
    })();
  }
  const deep = url.searchParams.get("depth") === "2";
  const limit = deep ? Math.min(offset + 100, GRAPH_NODE_LIMIT - 1) : 100;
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
      LIMIT ? OFFSET ?
    `,
    userId,
    id,
    userId,
    id,
    userId,
    id,
    limit + 1,
    deep ? 0 : offset,
  );
  if (deep)
    return json(
      neighborhood(
        database,
        userId,
        center,
        neighbors.slice(0, limit),
        neighbors.length > limit && limit < GRAPH_NODE_LIMIT - 1,
      ),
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
