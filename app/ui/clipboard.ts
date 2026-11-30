export async function copyPlainText(
  text: string,
  clipboard: Pick<Clipboard, "writeText"> | null = typeof navigator === "undefined"
    ? null
    : (navigator.clipboard ?? null),
) {
  if (clipboard) {
    try {
      await clipboard.writeText(text);
      return;
    } catch {
      // Fall back to the legacy copy command when clipboard permissions are unavailable.
    }
  }

  if (typeof document === "undefined" || !document.execCommand)
    throw new Error("Clipboard API is unavailable");

  const activeElement =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index).cloneRange(),
      )
    : [];
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.fontSize = "16px";
  textarea.style.insetInlineStart = "-9999px";
  document.body.append(textarea);
  textarea.focus({ preventScroll: true });
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);

  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    textarea.remove();
    activeElement?.focus({ preventScroll: true });
    if (selection) {
      selection.removeAllRanges();
      ranges.forEach((range) => selection.addRange(range));
    }
  }

  if (!copied) throw new Error("Clipboard copy failed");
}
