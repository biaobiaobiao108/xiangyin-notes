/** Preserve source offsets while hiding annotation metadata from body scanners. */
export function maskHtmlAttributeValues(markdown: string) {
  if (!markdown.includes("data-") && !markdown.includes("aria-")) return markdown;
  return markdown.replace(
    /\b(?:data-[\w-]+|aria-[\w-]+)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/g,
    (match) => {
      const equals = match.indexOf("=");
      let valueStart = equals + 1;
      while (valueStart < match.length && /\s/u.test(match[valueStart]!)) valueStart += 1;
      const quote = match[valueStart];
      const quoted = quote === '"' || quote === "'";
      const contentStart = quoted ? valueStart + 1 : valueStart;
      const contentEnd = quoted ? match.length - 1 : match.length;
      if (contentEnd <= contentStart) return match;
      return (
        match.slice(0, contentStart) +
        " ".repeat(contentEnd - contentStart) +
        match.slice(contentEnd)
      );
    },
  );
}
