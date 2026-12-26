import { defineMiddleware } from "astro:middleware";
import {
  isLanguage,
  resolveRequestLanguage,
  type Language,
} from "../shared/locales";
import { translateHtmlForLocale } from "./lib/i18n/server";

const POST_PATH = /^\/post\/([^/]+)\/[^/]+\/?$/i;
const USER_PATH = /^\/user\/([^/]+)\/?$/i;
const MESSAGE_PATH = /^\/messages\/([^/]+)\/?$/i;
const CONNECTIONS_PATH = /^\/user\/([^/]+)\/(followers|following)\/?$/i;

function rewriteDynamicPath(pathname: string): string {
  if (POST_PATH.test(pathname)) return "/post/";
  if (MESSAGE_PATH.test(pathname)) return "/messages/";
  if (CONNECTIONS_PATH.test(pathname)) return "/connections/";
  if (USER_PATH.test(pathname)) return "/user/";
  return pathname;
}

async function translateResponse(
  response: Response,
  locale: Language,
): Promise<Response> {
  const contentType = response.headers.get("Content-Type") ?? "";
  if (
    locale === "zh-CN" ||
    !contentType.includes("text/html") ||
    response.headers.has("X-Fuckxter-Translated")
  ) {
    return response;
  }
  const html = await response.text();
  const translated = translateHtmlForLocale(html, locale);
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.set("X-Fuckxter-Translated", locale);
  return new Response(translated, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const parts = pathname.split("/").filter(Boolean);
  const firstSegment = parts[0];

  // 构建期预渲染路由（/<locale>/...）：在 SSG 阶段直接将静态 HTML 预翻译为目标语言
  if (isLanguage(firstSegment)) {
    const locale = firstSegment as Language;
    return translateResponse(await next(), locale);
  }

  // 本地开发访问无语言前缀路径时，与生产 Worker 保持一致：按 Cookie / Accept-Language 重写到对应语言页
  if (
    pathname.startsWith("/_astro/") ||
    pathname.startsWith("/nom-glyphs/") ||
    /\.[a-z0-9]+$/i.test(pathname)
  ) {
    return next();
  }

  const locale = resolveRequestLanguage(context.request);
  const target = rewriteDynamicPath(pathname);
  const localized = target === "/" ? `/${locale}/` : `/${locale}${target}`;
  return translateResponse(await next(localized), locale);
});
