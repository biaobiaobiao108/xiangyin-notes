export function normalizeSemanticText(text: string) {
  return text.replace(/\s+/gu, " ").trim();
}

export function semanticDiagramFingerprint(source: string) {
  const text = normalizeSemanticText(source);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return text.length + ":" + (hash >>> 0).toString(36);
}
