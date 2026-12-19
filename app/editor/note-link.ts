import Link from "@tiptap/extension-link";
import { isAllowedLinkDestination } from "../../shared/link-destination";

export const isAllowedNoteUri = isAllowedLinkDestination;

export const NoteLink = Link.extend({
  addOptions() {
    return {
      ...this.parent!(),
      isAllowedUri: (url: string) => isAllowedNoteUri(url),
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      title: { default: null, rendered: false },
    };
  },
  parseMarkdown(token, helpers) {
    const href = (token as { href?: unknown }).href;
    if (typeof href === "string" && !isAllowedNoteUri(href))
      return helpers.parseInline(token.tokens ?? []);
    return this.parent!(token, helpers);
  },
});
