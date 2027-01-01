const EXPORT_NAME_MAX_BYTES = 180;

export function truncateExportName(characters: string[]) {
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const character of characters) {
    const size = encoder.encode(character).length;
    if (bytes + size > EXPORT_NAME_MAX_BYTES) break;
    result += character;
    bytes += size;
  }
  return result;
}

export function safeExportName(name: string) {
  const characters = Array.from(name.trim().replace(/[\\/:*?"<>|\x00-\x1f]/gu, "_")).slice(0, 80);
  let result = truncateExportName(characters);
  result = result.replace(/[. ]+$/u, "");
  return result || "未命名笔记";
}

export function notebookExportFolders(notebooks: Array<{ id: string; name: string }>) {
  const used = new Set<string>();
  return new Map(
    notebooks.map(({ id, name }) => {
      let base = safeExportName(name).replace(/[. ]+$/u, "") || "未命名笔记本";
      if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(base)) base = `_${base}`;
      let folder = base;
      let suffix = 2;
      while (used.has(folder.normalize("NFC").toLowerCase())) folder = `${base} (${suffix++})`;
      used.add(folder.normalize("NFC").toLowerCase());
      return [id, `笔记/${folder}`] as const;
    }),
  );
}
