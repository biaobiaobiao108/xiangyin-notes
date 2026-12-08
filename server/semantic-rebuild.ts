import { databasePathFromEnv, openDatabase } from "./db";
import { clearStructuredSemanticIndex } from "./semantic-index-store";
import {
  SEMANTIC_INDEX_CONFIG_KEY,
  SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
  SEMANTIC_INDEX_VECTOR_SIZE_KEY,
} from "./semantic-config";

export async function rebuildSemanticIndex(path = databasePathFromEnv(), structured = false) {
  const database = await openDatabase(path);
  try {
    if (structured) {
      clearStructuredSemanticIndex(database);
      console.info("[semantic] 已清除结构化索引，启动服务后按模式重新生成");
      return;
    }
    const count =
      database
        .query<{ count: number }, []>("SELECT count(*) AS count FROM semantic_note_index")
        .get()?.count ?? 0;
    database
      .transaction(() => {
        database.exec("DELETE FROM semantic_pending_chunks; DELETE FROM semantic_note_index;");
        database
          .query("DELETE FROM app_metadata WHERE key IN (?, ?, ?)")
          .run(
            SEMANTIC_INDEX_CONFIG_KEY,
            SEMANTIC_INDEX_VECTOR_SIZE_KEY,
            SEMANTIC_INDEX_VECTOR_SIZE_CANDIDATE_KEY,
          );
      })
      .immediate();
    console.info(`[semantic] 已清除 ${count} 篇笔记的语义索引；启动服务后将重新索引`);
  } finally {
    database.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const structured = args.includes("--structured");
  const paths = args.filter((argument) => argument !== "--structured");
  if (paths.length > 1 || paths[0]?.startsWith("-"))
    throw new Error("用法：semantic:rebuild [--structured] [数据库路径]");
  await rebuildSemanticIndex(paths[0]?.trim() || undefined, structured);
}
