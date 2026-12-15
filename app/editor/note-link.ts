import Link from "@tiptap/extension-link";

// 与服务端 validNoteLinkDestination 保持一致：只允许 http/https/mailto/tel 与无协议相对地址。
const SAFE_LINK_PROTOCOL = /^(?:https?:|mailto:|tel:)/iu;
const EXPLICIT_PROTOCOL = /^[a-z][a-z0-9+.-]*:/iu;

export function isAllowedNoteUri(url: string) {
  if (!url) return true;
  // 浏览器会忽略 URL 协议内的控制字符，含控制字符的地址一律拒绝，与随记渲染层一致。
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(url)) return false;
  const href = url.trim();
  if (!href) return true;
  if (SAFE_LINK_PROTOCOL.test(href)) return true;
  return !EXPLICIT_PROTOCOL.test(href);
}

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
