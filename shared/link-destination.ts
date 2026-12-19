const SAFE_LINK_PROTOCOL = /^(?:https?:|mailto:|tel:)/iu;
const EXPLICIT_PROTOCOL = /^[a-z][a-z0-9+.-]*:/iu;
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

// 浏览器会忽略 URL 协议内的 C0/C1 控制字符，含控制字符的地址一律拒绝。
// 只允许 http/https/mailto/tel 与无协议相对地址，前后端与随记渲染共用同一规则。
export function isAllowedLinkDestination(destination: string) {
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(destination)) return false;
  const href = destination.trim();
  if (!href || href.startsWith("#")) return true;
  if (SAFE_LINK_PROTOCOL.test(href)) return true;
  if (!EXPLICIT_PROTOCOL.test(href)) return true;
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
}
