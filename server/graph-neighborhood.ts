import {
  GRAPH_NODE_LIMIT,
  GRAPH_EDGE_LIMIT,
  type GraphEdge,
  type GraphNode,
  type GraphPage,
} from "../shared/note-graph";
import { all } from "./core";
import type { SqliteDatabase } from "./db";

export function neighborhood(
  db: SqliteDatabase,
  user: string,
  center: GraphNode,
  direct: GraphNode[],
  more: boolean,
): GraphPage {
  const tags = all<GraphNode>(
    db,
    `SELECT 'tag:'||tag_normalized AS id,'#'||tag AS title,'标签' AS notebookName,tag_normalized AS tagKey
 FROM note_tags WHERE user_id=? AND note_id=? ORDER BY position LIMIT ?`,
    user,
    center.id,
    GRAPH_NODE_LIMIT,
  );
  const capacity = GRAPH_NODE_LIMIT - 1;
  const directCount = Math.min(
    direct.length,
    Math.max(Math.min(100, direct.length), capacity - tags.length),
  );
  const nodes = [center, ...direct.slice(0, directCount), ...tags.slice(0, capacity - directCount)];
  const notes = nodes.filter((n) => !n.tagKey).map((n) => n.id);
  const keys = nodes.filter((n) => n.tagKey).map((n) => n.tagKey!);
  const room = GRAPH_NODE_LIMIT - nodes.length;
  // 每个分支先取一个候选，再按轮次补齐。共享节点只占一个名额。
  const candidates = room
    ? all<{ id: string; parent: string; label: string | null; reverse: number }>(
        db,
        `
          WITH first(id) AS MATERIALIZED (SELECT value FROM json_each(?1)),
          branches(id) AS MATERIALIZED (SELECT id FROM first WHERE id <> ?2),
          labels(key) AS MATERIALIZED (SELECT value FROM json_each(?3)),
          links(parent, id, reverse) AS (
            SELECT source_note_id, target_note_id, 0 FROM note_links
            WHERE user_id = ?4 AND source_note_id IN branches
            UNION ALL
            SELECT target_note_id, source_note_id, 1 FROM note_links
            WHERE user_id = ?4 AND target_note_id IN branches
            UNION ALL
            SELECT 'tag:' || tag_normalized, note_id, 0 FROM note_tags
            WHERE user_id = ?4 AND tag_normalized IN labels
          ), choices AS (
            SELECT l.parent, l.id, min(l.reverse) AS reverse, NULL AS label, n.updated_at AS stamp
            FROM links l JOIN notes n ON n.id = l.id AND n.user_id = ?4 AND n.deleted_at IS NULL
            WHERE l.id NOT IN first GROUP BY l.parent, l.id
            UNION ALL
            SELECT note_id, 'tag:' || tag_normalized, 1, tag, -position FROM note_tags
            WHERE user_id = ?4 AND note_id IN branches AND tag_normalized NOT IN labels
          ), ranked AS (
            SELECT *, row_number() OVER (PARTITION BY parent, label IS NULL ORDER BY stamp DESC, id) AS turn
            FROM choices
          ), unique_nodes AS (
            SELECT *, row_number() OVER (PARTITION BY id ORDER BY turn, parent) AS pick FROM ranked
          )
          SELECT id, parent, label, reverse FROM unique_nodes WHERE pick = 1 ORDER BY turn, parent LIMIT ?5
        `,
        JSON.stringify(notes),
        center.id,
        JSON.stringify(keys),
        user,
        room,
      )
    : [];
  const extra = candidates.filter((c) => c.label === null).map((c) => c.id);
  const details = new Map(
    all<GraphNode>(
      db,
      `SELECT n.id,n.title,b.name AS notebookName FROM notes n JOIN notebooks b ON b.id=n.notebook_id AND b.user_id=n.user_id WHERE n.user_id=? AND n.deleted_at IS NULL AND n.id IN (SELECT value FROM json_each(?))`,
      user,
      JSON.stringify(extra),
    ).map((n) => [n.id, n]),
  );
  for (const { id, label } of candidates) {
    if (label === null) {
      nodes.push(details.get(id)!);
      notes.push(id);
    } else {
      nodes.push({ id, title: "#" + label, notebookName: "标签", tagKey: id.slice(4) });
      keys.push(id.slice(4));
    }
  }
  // 优先保留中心连线和每个二层节点的来路，避免密集图截断后产生孤点。
  const paths = candidates.map((c) => (c.reverse ? [c.id, c.parent] : [c.parent, c.id]));
  const edges = all<GraphEdge>(
    db,
    `
      WITH visible(id) AS MATERIALIZED (SELECT value FROM json_each(?1)),
      paths(a,b) AS MATERIALIZED (SELECT value->>0, value->>1 FROM json_each(?2)),
      relations(source, target, count) AS (
        SELECT source_note_id, target_note_id, reference_count FROM note_links
        WHERE user_id = ?3 AND source_note_id IN visible AND target_note_id IN visible
          AND source_note_id <> target_note_id
        UNION ALL
        SELECT 'tag:' || tag_normalized, note_id, 1 FROM note_tags
        WHERE user_id = ?3 AND note_id IN visible AND tag_normalized IN (SELECT value FROM json_each(?4))
      )
      SELECT source, target, count FROM relations
      ORDER BY (source = ?5 OR target = ?5) DESC, (source,target) IN paths DESC, count DESC, source, target
      LIMIT ?6
    `,
    JSON.stringify(notes),
    JSON.stringify(paths),
    user,
    JSON.stringify(keys),
    center.id,
    GRAPH_EDGE_LIMIT + 1,
  );
  return {
    nodes,
    edges: edges.slice(0, GRAPH_EDGE_LIMIT),
    nextOffset: more && directCount + tags.length < capacity ? directCount : null,
    truncated: edges.length > GRAPH_EDGE_LIMIT,
  };
}
