import {
  DEFAULT_LANGUAGE,
  isLanguage,
  resolveRequestLanguage,
  type Language,
} from "../shared/locales";
import { purgeDeletedAccounts } from "./accounts/accounts";
import { handleQueue } from "./jobs";
import { DirectMessageHub } from "./messages/live";
import { withConnectionsPageHtml } from "./pages/connections-page";
import { withMessagesPageHtml } from "./pages/messages-page";
import { withPostPageHtml } from "./pages/post-page";
import { withUserPageHtml } from "./pages/user-page";
import { pruneSearchIndex } from "./posts/posts";
import { authRoutes } from "./routes/auth";
import { feedRoutes } from "./routes/feed";
import { meRoutes } from "./routes/me";
import { mediaRoutes } from "./routes/media";
import { messageRoutes } from "./routes/messages";
import { noticeRoutes } from "./routes/notice";
import { postRoutes } from "./routes/posts";
import { userRoutes } from "./routes/users";
import {
  assertTrustedOrigin,
  corsHeaders,
  errorResponse,
  HttpError,
  json,
} from "./shared/http";
import type { Job } from "./shared/jobs";
import type { Env } from "./shared/platform";
import { cleanSecurityState } from "./shared/rate-limit";
import { routeSegments } from "./shared/router";
import type { RouteHandler } from "./shared/router";

export { DirectMessageHub };

const POST_ASSET_PATH = /^\/post\/([^/]+)\/([^/]+)\/?$/i;
const USER_ASSET_PATH = /^\/user\/([^/]+)\/?$/i;
const MESSAGE_ASSET_PATH = /^\/messages\/([^/]+)\/?$/i;
const CONNECTIONS_ASSET_PATH = /^\/user\/([^/]+)\/(followers|following)\/?$/i;
const PRETTY_ASSET_PATHS = new Set([
  "/",
  "/connections",
  "/login",
  "/notice",
  "/saved",
  "/history",
  "/edit",
  "/settings",
  "/settings/profile",
  "/settings/personalization",
  "/settings/security",
  "/settings/storage",
]);

function normalizePagePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function assetPagePath(pathname: string): string | null {
  const normalized = normalizePagePath(pathname);
  if (normalized === "/") return "/";
  if (POST_ASSET_PATH.test(pathname) || normalized === "/post") return "/post/";
  if (MESSAGE_ASSET_PATH.test(pathname) || normalized === "/messages") {
    return "/messages/";
  }
  if (CONNECTIONS_ASSET_PATH.test(pathname)) return "/connections/";
  if (USER_ASSET_PATH.test(pathname) || normalized === "/user") return "/user/";
  if (PRETTY_ASSET_PATHS.has(normalized)) return `${normalized}/`;
  return null;
}

function localizedAssetPath(locale: Language, assetPath: string): string {
  return assetPath === "/" ? `/${locale}/` : `/${locale}${assetPath}`;
}

function isHashedAsset(pathname: string): boolean {
  return pathname.startsWith("/_astro/");
}

const HTML_CSP =
  "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

function setHtmlHeaders(
  headers: Headers,
  secure: boolean,
  locale?: Language,
): void {
  headers.set("Cache-Control", "no-store, max-age=0");
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("Content-Security-Policy", HTML_CSP);
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (locale) {
    headers.set("X-Fuckxter-Locale", locale);
    headers.set("Vary", "Cookie, Accept-Language");
  }
  if (secure) {
    headers.set("Strict-Transport-Security", "max-age=31536000");
  }
}

function cacheableAssetResponse(
  response: Response,
  immutable: boolean,
  secure: boolean,
  locale?: Language,
): Response {
  const headers = new Headers(response.headers);
  if ((headers.get("Content-Type") ?? "").includes("text/html")) {
    setHtmlHeaders(headers, secure, locale);
  } else if (immutable) {
    headers.set(
      "Cache-Control",
      "public, max-age=31536000, s-maxage=31536000, immutable",
    );
    headers.set("CDN-Cache-Control", "public, max-age=31536000, immutable");
  } else {
    headers.set("Cache-Control", "public, max-age=60, must-revalidate");
    headers.set("CDN-Cache-Control", "public, max-age=60, must-revalidate");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function fetchRawAsset(
  request: Request,
  env: Env,
  assetUrl: URL,
): Promise<Response> {
  const devOrigin = env.FUCKXTER_DEV_ASSET_ORIGIN;
  const target = devOrigin
    ? new URL(`${assetUrl.pathname}${assetUrl.search}`, devOrigin)
    : assetUrl;
  const fetchSource = () => {
    const assetRequest = new Request(target, request);
    return !devOrigin && env.ASSETS
      ? env.ASSETS.fetch(assetRequest)
      : fetch(assetRequest);
  };
  let response = await fetchSource();
  if (response.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    response = await fetchSource();
  }
  return response;
}

async function fetchAsset(
  request: Request,
  env: Env,
  assetUrl: URL,
  cacheUrl: URL,
  context: ExecutionContext,
  mode: "immutable" | "revalidate",
  locale?: Language,
  fallbackUrl?: URL,
): Promise<Response> {
  const useWorkerCache = mode === "immutable";
  const secure = new URL(request.url).protocol === "https:";
  const cache = caches.default;
  const cacheKey = new Request(cacheUrl, { method: request.method });
  const cached = useWorkerCache ? await cache.match(cacheKey) : undefined;
  if (cached) {
    const headers = new Headers(cached.headers);
    headers.set("X-Fuckxter-Cache", "HIT");
    return new Response(cached.body, {
      status: cached.status,
      statusText: cached.statusText,
      headers,
    });
  }

  let response = await fetchRawAsset(request, env, assetUrl);
  if (response.status === 404 && fallbackUrl) {
    response = await fetchRawAsset(request, env, fallbackUrl);
  }
  if (!response.ok || (request.method !== "GET" && request.method !== "HEAD")) {
    if ((response.headers.get("Content-Type") ?? "").includes("text/html")) {
      const headers = new Headers(response.headers);
      setHtmlHeaders(headers, secure, locale);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  }

  const stored = cacheableAssetResponse(
    response,
    useWorkerCache,
    secure,
    locale,
  );
  if (!useWorkerCache) return stored;

  const headers = new Headers(stored.headers);
  headers.set("X-Fuckxter-Cache", "MISS");
  const result = new Response(stored.body, {
    status: stored.status,
    statusText: stored.statusText,
    headers,
  });
  context.waitUntil(cache.put(cacheKey, result.clone()));
  return result;
}

function cachePage(response: Response, staticPage = false): Response {
  if (!staticPage && !response.headers.has("X-Fuckxter-SSR")) return response;
  const headers = new Headers(response.headers);
  headers.set(
    "Cache-Control",
    "public, max-age=60, stale-while-revalidate=300",
  );
  headers.set(
    "CDN-Cache-Control",
    "public, max-age=60, stale-while-revalidate=300",
  );
  headers.set("X-Fuckxter-Page-Cache", staticPage ? "STATIC" : "WORKERS");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const ROUTES: RouteHandler[] = [
  feedRoutes,
  authRoutes,
  noticeRoutes,
  messageRoutes,
  mediaRoutes,
  meRoutes,
  postRoutes,
  userRoutes,
];

async function route(
  request: Request,
  env: Env,
  url: URL,
  apiPath: string,
  context: ExecutionContext,
): Promise<Response> {
  const input = {
    request,
    env,
    url,
    context,
    parts: routeSegments(apiPath),
    method: request.method,
  };
  for (const handler of ROUTES) {
    const response = await handler(input);
    if (response) return response;
  }
  throw new HttpError(404, "NOT_FOUND", "接口不存在。");
}

function resolveApiRequestPath(url: URL, env: Env): string | null {
  const hostname = url.hostname.toLowerCase();
  const pathname = url.pathname;
  const lower = pathname.toLowerCase();

  let configuredApiHost = "api.fuckxter.site";
  if (env.FUCKXTER_API_ORIGIN) {
    try {
      configuredApiHost = new URL(
        env.FUCKXTER_API_ORIGIN,
      ).hostname.toLowerCase();
    } catch {}
  }

  if (hostname === configuredApiHost || hostname === "api.fuckxter.site") {
    return pathname;
  }
  if (lower === "/api" || lower.startsWith("/api/")) {
    return pathname.slice(4) || "/";
  }

  const isDedicatedApiPath =
    lower === "/health" ||
    lower === "/timeline" ||
    lower === "/search" ||
    lower === "/me" ||
    lower.startsWith("/me/") ||
    lower.startsWith("/auth/") ||
    lower === "/posts" ||
    lower.startsWith("/posts/") ||
    lower === "/notifications" ||
    lower.startsWith("/notifications/") ||
    lower === "/dm" ||
    lower.startsWith("/dm/") ||
    lower === "/media" ||
    lower.startsWith("/media/") ||
    lower.startsWith("/avatars/") ||
    lower.startsWith("/headers/") ||
    lower.startsWith("/users/");

  return isDedicatedApiPath ? pathname : null;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    context: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const apiPath = resolveApiRequestPath(url, env);

    if (apiPath !== null) {
      const headers = corsHeaders(request, env);
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers });
      }
      if (apiPath === "/") {
        return json(
          { ok: true, service: "fuckxter-api", version: "v2" },
          request,
          env,
        );
      }
      try {
        assertTrustedOrigin(request, env);
        return await route(request, env, url, apiPath, context);
      } catch (error) {
        return errorResponse(error, request, env);
      }
    }

    const segments = routeSegments(url.pathname);
    const explicitLocale = isLanguage(segments[1]) ? segments[1] : null;
    const logicalPath = explicitLocale
      ? `/${segments.slice(2).join("/")}`
      : url.pathname;
    const assetPath = assetPagePath(logicalPath);
    const mode = isHashedAsset(url.pathname) ? "immutable" : "revalidate";

    if (assetPath && (request.method === "GET" || request.method === "HEAD")) {
      const locale = explicitLocale ?? resolveRequestLanguage(request);
      const assetUrl = new URL(url);
      assetUrl.pathname = localizedAssetPath(locale, assetPath);
      const fallbackUrl = new URL(url);
      fallbackUrl.pathname = localizedAssetPath(DEFAULT_LANGUAGE, assetPath);
      const cacheUrl = new URL(assetUrl);
      cacheUrl.search = "";

      const response = await fetchAsset(
        request,
        env,
        assetUrl,
        cacheUrl,
        context,
        mode,
        locale,
        fallbackUrl,
      );

      if (assetPath === "/post/") {
        const rendered = await withPostPageHtml(
          request,
          env,
          url,
          response,
          locale,
        );
        return request.method === "GET" ? cachePage(rendered) : rendered;
      }
      if (assetPath === "/user/") {
        const rendered = await withUserPageHtml(
          request,
          env,
          url,
          response,
          locale,
        );
        return request.method === "GET" ? cachePage(rendered) : rendered;
      }
      if (assetPath === "/connections/") {
        return withConnectionsPageHtml(request, env, url, response, locale);
      }
      if (
        assetPath === "/messages/" &&
        normalizePagePath(logicalPath) === "/messages"
      ) {
        return withMessagesPageHtml(request, env, url, response, locale);
      }
      if (assetPath === "/" && request.method === "GET") {
        return cachePage(response, true);
      }
      return response;
    }

    return fetchAsset(request, env, url, url, context, mode);
  },

  async queue(batch: MessageBatch<Job>, env: Env): Promise<void> {
    await handleQueue(batch, env);
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    await cleanSecurityState(env);
    await pruneSearchIndex(env);
    const purged = await purgeDeletedAccounts(env);
    if (purged > 0) console.log("Purged deleted accounts", purged);
  },
};
