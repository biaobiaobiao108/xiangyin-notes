import { databasePathFromEnv, openDatabase } from "./db";

export async function rebuildSemanticIndex(path = databasePathFromEnv()) {
  const database = await openDatabase(path);
  try {
    const count =
      database
        .query<{ count: number }, []>("SELECT count(*) AS count FROM semantic_note_index")
        .get()?.count ?? 0;
    database
      .transaction(() => {
        database.exec("DELETE FROM semantic_pending_chunks; DELETE FROM semantic_note_index;");
      })
      .immediate();
    console.info(`[semantic] 已清除 ${count} 篇笔记的语义索引；启动服务后将重新索引`);
  } finally {
    database.close();
  }
}

if (import.meta.main) await rebuildSemanticIndex(process.argv[2]?.trim() || undefined);
