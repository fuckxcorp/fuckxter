import { escapeHtml } from "../../../shared/rich-text";

export interface CompiledCatalog {
  strings: Record<string, string>;
  templates: { key: string; pattern: RegExp }[];
  fragments: string[];
}

export function compileCatalog(
  strings: Record<string, string>,
): CompiledCatalog {
  const templates = Object.keys(strings)
    .filter((key) => /\{\d+\}/.test(key))
    .map((key) => ({
      key,
      pattern: new RegExp(
        "^" +
          key
            .split(/(\{\d+\})/)
            .map((part) =>
              /^\{\d+\}$/.test(part)
                ? "(.+?)"
                : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
            )
            .join("") +
          "$",
        "u",
      ),
    }))
    .sort(
      (a, b) =>
        b.key.replace(/\{\d+\}/g, "").length -
        a.key.replace(/\{\d+\}/g, "").length,
    );
  const fragments = Object.keys(strings)
    .filter((key) => !/\{\d+\}/.test(key))
    .sort((a, b) => b.length - a.length);
  return { strings, templates, fragments };
}

export function translateWithCatalog(
  compiled: CompiledCatalog | null | undefined,
  source: string,
): string {
  if (!compiled || !/\p{Script=Han}/u.test(source)) return source;
  const { strings, templates, fragments } = compiled;
  const text = source.replace(/\s+/g, " ").trim();
  if (!text) return source;

  const exact = (value: string) => {
    if (strings[value]) return strings[value];
    for (const { key, pattern } of templates) {
      const match = value.match(pattern);
      if (!match || !strings[key]) continue;
      return strings[key].replace(
        /\{(\d+)\}/g,
        (_, index) => match[Number(index) + 1],
      );
    }
    return "";
  };

  let result =
    text.startsWith("@") && text.includes(" · ")
      ? text
          .split(" · ")
          .map((part, index) => (index === 0 ? part : exact(part) || part))
          .join(" · ")
      : exact(text);

  if (!result) {
    result = text.replace(
      /\d+分钟前|\d+小时前|\d+天前|\d+(?:\.\d+)?万|\d+ 次浏览/g,
      (part) => exact(part) || part,
    );
    const handles: string[] = [];
    result = result.replace(/@[^\s·，:：)）…。?!？!]+/gu, (handle) => {
      handles.push(handle);
      return `\uE000${handles.length - 1}\uE001`;
    });
    for (const key of fragments) {
      if (strings[key] && result.includes(key)) {
        result = result.split(key).join(strings[key]);
      }
    }
    result = result.replace(
      /\uE000(\d+)\uE001/g,
      (_, index) => handles[Number(index)],
    );
  }

  return (
    (source.match(/^\s*/)?.[0] ?? "") +
    result +
    (source.match(/\s*$/)?.[0] ?? "")
  );
}

function unescapeHtmlAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const TRANSLATABLE_ATTR =
  /\b(placeholder|title|aria-label|aria-valuetext)="([^"]*)"/g;
const META_DESCRIPTION_TAG = /^<meta\b[^>]*\bname="description"[^>]*>$/i;
const META_CONTENT_ATTR = /\bcontent="([^"]*)"/;

function translateTagAttributes(
  tag: string,
  compiled: CompiledCatalog,
): string {
  if (
    tag.includes("data-no-translate") ||
    tag.includes("data-language-label")
  ) {
    return tag;
  }
  let updated = tag.replace(
    TRANSLATABLE_ATTR,
    (_full, name: string, rawValue: string) => {
      const decoded = unescapeHtmlAttr(rawValue);
      const translated = translateWithCatalog(compiled, decoded);
      return `${name}="${escapeHtml(translated)}"`;
    },
  );
  if (META_DESCRIPTION_TAG.test(updated)) {
    updated = updated.replace(META_CONTENT_ATTR, (_full, rawValue: string) => {
      const decoded = unescapeHtmlAttr(rawValue);
      const translated = translateWithCatalog(compiled, decoded);
      return `content="${escapeHtml(translated)}"`;
    });
  }
  return updated;
}

/**
 * 构建期静态 HTML 翻译器：在 Astro SSG 阶段将模板文案和无障碍属性直接预编译到
 * 对应语言的静态 HTML 中，彻底取代浏览器运行时的 MutationObserver 扫描。
 */
export function translateHtmlDocument(
  html: string,
  compiled: CompiledCatalog,
): string {
  const tokenPattern =
    /(<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<[^>]+>)/gi;

  let result = "";
  let lastIndex = 0;
  let skipDepth = 0;

  for (const match of html.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    const textChunk = html.slice(lastIndex, index);
    if (textChunk) {
      result +=
        skipDepth > 0 ? textChunk : translateWithCatalog(compiled, textChunk);
    }

    const token = match[0];
    if (
      token.startsWith("<!--") ||
      /^<script\b/i.test(token) ||
      /^<style\b/i.test(token)
    ) {
      result += token;
    } else if (token.startsWith("</")) {
      if (skipDepth > 0) skipDepth -= 1;
      result += token;
    } else {
      const selfClosing =
        token.endsWith("/>") ||
        /^<(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b/i.test(
          token,
        );
      const skipSubtree =
        token.includes("data-no-translate") ||
        token.includes("data-language-label");
      if (skipDepth > 0) {
        if (!selfClosing) skipDepth += 1;
        result += token;
      } else if (skipSubtree) {
        if (!selfClosing) skipDepth = 1;
        result += token;
      } else {
        result += translateTagAttributes(token, compiled);
      }
    }
    lastIndex = index + token.length;
  }

  const tail = html.slice(lastIndex);
  if (tail) {
    result += skipDepth > 0 ? tail : translateWithCatalog(compiled, tail);
  }
  return result;
}
