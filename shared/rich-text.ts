export const MAX_POST_CHARS = 1000;
export const MAX_COMMENT_CHARS = 1000;
export const MAX_DM_CHARS = 1000;
export const MAX_POST_MEDIA = 10;

export type RichTextToken =
  | { kind: "text"; value: string }
  | { kind: "link"; href: string; label: string };

const LINK_PATTERN = /(fk:\/\/https?:\/\/[^\s<>"']+|https?:\/\/[^\s<>"']+)/giu;
const TRAILING_PUNCTUATION = /[.,!?;:，。！？；：)}\]》”’"']+$/u;

export function tokenizeRichText(value: string): RichTextToken[] {
  const tokens: RichTextToken[] = [];
  let lastIndex = 0;

  for (const match of value.matchAll(LINK_PATTERN)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      tokens.push({ kind: "text", value: value.slice(lastIndex, index) });
    }
    let token = match[0];
    const trailing = token.match(TRAILING_PUNCTUATION)?.[0] ?? "";
    if (trailing) token = token.slice(0, -trailing.length);

    if (token.startsWith("fk://")) {
      tokens.push({ kind: "text", value: token.slice("fk://".length) });
    } else if (token) {
      tokens.push({ kind: "link", href: token, label: token });
    }
    if (trailing) {
      tokens.push({ kind: "text", value: trailing });
    }
    lastIndex = index + match[0].length;
  }

  if (lastIndex < value.length) {
    tokens.push({ kind: "text", value: value.slice(lastIndex) });
  }
  return tokens;
}

/** 稳定的 FNV-1a 8 分片哈希，边缘渲染与客户端水合共享同一实现。 */
export function postShard(id: string): string {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return String(Math.abs(hash) % 8);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderRichTextHtml(value: string): string {
  return tokenizeRichText(value)
    .map((token) =>
      token.kind === "link"
        ? `<a class="inline-link" href="${escapeHtml(token.href)}">${escapeHtml(token.label)}</a>`
        : escapeHtml(token.value),
    )
    .join("");
}
