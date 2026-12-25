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
  let candidates =
    room && notes.length > 1
      ? all<{ id: string; parent: string; label: string | null; reverse: number; turn: number }>(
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
          SELECT id, parent, label, reverse, turn FROM unique_nodes WHERE pick = 1 ORDER BY turn, parent LIMIT ?5
        `,
          JSON.stringify(notes),
          center.id,
          JSON.stringify(keys),
          user,
          room,
        )
      : [];
  // 标签分支只需前 room 篇。每个分支内 ID 唯一，读到第 room 篇时必已凑齐。
  if (room && keys.length) {
    const byTag = db.query<{ id: string }, [string, string, string, number]>(
      `SELECT n.id FROM note_tags t CROSS JOIN notes n ON n.id=t.note_id AND n.user_id=t.user_id
       WHERE t.user_id=? AND t.tag_normalized=? AND n.deleted_at IS NULL
       AND t.note_id NOT IN (SELECT value FROM json_each(?))
       ORDER BY n.updated_at DESC, n.id LIMIT ?`,
    );
    const first = JSON.stringify(notes);
    // ID 相同的节点保留最早轮次。按父节点顺序合并时，同轮已有节点优先。
    for (const key of [...keys].sort()) {
      const limit = candidates.length === room ? candidates[room - 1].turn : room;
      const items = byTag.all(user, key, first, limit);
      if (!items.length) continue;
      const merged = new Map(candidates.map((c) => [c.id, c]));
      for (const [index, { id }] of items.entries()) {
        const turn = index + 1;
        const existing = merged.get(id);
        if (!existing || turn < existing.turn)
          merged.set(id, { id, parent: "tag:" + key, label: null, reverse: 0, turn });
      }
      candidates = [...merged.values()]
        .sort((a, b) => a.turn - b.turn || (a.parent < b.parent ? -1 : a.parent > b.parent ? 1 : 0))
        .slice(0, room);
    }
  }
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
  // target 总是 UUID。用单列键避免 SQLite 在未命中时逐行检查二元组的 NULL 语义。
  const edges = all<GraphEdge>(
    db,
    `
      WITH visible(id) AS MATERIALIZED (SELECT value FROM json_each(?1)),
      paths(id) AS MATERIALIZED (SELECT value FROM json_each(?2)),
      relations(source, target, count) AS (
        SELECT source_note_id, target_note_id, reference_count FROM note_links
        WHERE user_id = ?3 AND source_note_id IN visible AND target_note_id IN visible
          AND source_note_id <> target_note_id
        UNION ALL
        SELECT 'tag:' || tag_normalized, note_id, 1 FROM note_tags
        WHERE user_id = ?3 AND note_id IN visible AND tag_normalized IN (SELECT value FROM json_each(?4))
      )
      SELECT source, target, count FROM relations
      ORDER BY (source = ?5 OR target = ?5) DESC, (source || ':' || target) IN paths DESC, count DESC, source, target
      LIMIT ?6
    `,
    JSON.stringify(notes),
    JSON.stringify(paths.map((path) => path.join(":"))),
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
