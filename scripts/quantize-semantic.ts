import { databasePathFromEnv, openDatabase } from "../server/db";
import { quantizeVector, toFloat32 } from "../server/semantic-vector";

export async function quantizeSemanticIndex(path = databasePathFromEnv()) {
  const database = await openDatabase(path);
  try {
    const read = database.query<{ id: number; embedding: Uint8Array }, [number]>(
      `SELECT id, embedding FROM semantic_structured_chunks
       WHERE embedding_q8 IS NULL AND length(embedding) > 0 AND id > ?
       ORDER BY id LIMIT 256`,
    );
    const update = database.query(
      "UPDATE semantic_structured_chunks SET embedding_q8 = ?, embedding_inv_norm = ? WHERE id = ?",
    );
    let lastId = 0;
    let total = 0;
    while (true) {
      const rows = read.all(lastId);
      if (!rows.length) break;
      database
        .transaction(() => {
          for (const row of rows) {
            const quantized = quantizeVector(toFloat32(row.embedding));
            update.run(quantized.data, quantized.invNorm, row.id);
          }
        })
        .immediate();
      lastId = rows.at(-1)!.id;
      total += rows.length;
      console.info(`[semantic] 已量化 ${total} 个片段`);
    }
    const cleared = database
      .query(
        "UPDATE semantic_structured_chunks SET embedding = X'' WHERE embedding_q8 IS NOT NULL AND length(embedding) > 0",
      )
      .run().changes;
    console.info(`[semantic] 量化完成：${total} 个片段，释放 ${cleared} 个片段的 Float32 存储`);
  } finally {
    database.close();
  }
}

if (import.meta.main) {
  const paths = process.argv.slice(2).filter((argument) => !argument.startsWith("-"));
  if (paths.length > 1) throw new Error("用法：bun run semantic:quantize [数据库路径]");
  await quantizeSemanticIndex(paths[0]?.trim() || undefined);
}
