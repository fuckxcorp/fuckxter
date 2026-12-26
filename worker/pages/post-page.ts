import {
  escapeHtml,
  postShard,
  renderRichTextHtml,
} from "../../shared/rich-text";
import { getPostByPath } from "../posts/posts";
import { resolveApiOrigin, type Env } from "../shared/platform";
import { ssrText } from "./ssr-i18n";

const POST_PATH = /^\/post\/([^/]+)\/([^/]+)\/?$/i;
const TITLE_EXCERPT = 48;
const DESCRIPTION_EXCERPT = 180;
const FALLBACK_IMAGE = "/fuckxter_bk.avif";
const AVATAR_FALLBACK = "/user.avif";

function excerpt(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return [...flat].slice(0, max).join("");
}

function absolute(origin: string, value: string | null | undefined) {
  if (!value) return null;
  return value.startsWith("/") ? `${origin}${value}` : value;
}

function mediaUrls(origin: string, value: string, hdr?: boolean) {
  const full = absolute(origin, value) ?? value;
  if (hdr || !value.startsWith("/media/")) return { full, preview: full };
  const preview = new URL(full);
  preview.searchParams.set("preview", "640");
  return { full, preview: preview.toString() };
}

function formatTime(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleString(
      locale === "vi-Hani" ? "vi-VN" : locale,
      {
        dateStyle: "long",
        timeStyle: "short",
      },
    );
  } catch {
    return iso;
  }
}

type Post = NonNullable<Awaited<ReturnType<typeof getPostByPath>>>;

function renderOriginPost(post: Post, origin: string, locale: string): string {
  const avatar = absolute(origin, post.author.avatarUrl) ?? AVATAR_FALLBACK;
  const initial = [...post.author.name.trim()][0]?.toLocaleUpperCase() ?? "?";
  const handle = escapeHtml(post.author.handle);

  const media = post.media?.length
    ? `<div class="media-list is-detail${post.media.length > 3 ? " is-scrollable" : ""}">${post.media
        .map((item, index) => {
          const urls = mediaUrls(origin, item.url, item.hdr);
          return `<div class="media${item.hdr ? " is-hdr" : ""}"><img class="media-image" src="${escapeHtml(urls.preview)}"${urls.preview === urls.full ? "" : ` data-full-src="${escapeHtml(urls.full)}"`} alt="${escapeHtml(item.alt)}" loading="eager" decoding="async"${index === 0 ? ' fetchpriority="high"' : ""} referrerpolicy="no-referrer">${item.hdr ? '<span class="media-hdr-badge">HDR</span>' : ""}</div>`;
        })
        .join("")}</div>`
    : "";

  return [
    `<article class="thread-post thread-origin shard" data-shard="${postShard(post.id)}">`,
    `<span class="thread-kind">${escapeHtml(ssrText(locale, "发起"))}</span>`,
    `<a class="avatar avatar-link" data-handle="${handle}" href="/user/${encodeURIComponent(post.author.handle)}" title="@${handle}" aria-label="${escapeHtml(post.author.name)} (@${handle})">`,
    `<span class="avatar-fallback">${escapeHtml(initial)}</span>`,
    `<img class="avatar-image" src="${escapeHtml(avatar)}" alt="${escapeHtml(post.author.name)}" loading="lazy" decoding="async">`,
    `</a>`,
    `<div class="thread-body">`,
    `<header class="thread-meta">`,
    `<div class="thread-who">`,
    `<strong>${escapeHtml(post.author.name)}</strong>`,
    `<span class="thread-handle">@${handle}</span>`,
    `</div>`,
    `<time datetime="${escapeHtml(post.createdAt)}">${escapeHtml(formatTime(post.createdAt, locale))}</time>`,
    `</header>`,
    `<p class="thread-text">${renderRichTextHtml(post.text)}</p>`,
    media,
    `</div>`,
    `</article>`,
  ].join("");
}

function renderReplyComposer(post: Post, locale: string): string {
  const inputId = `reply-${encodeURIComponent(post.id)}`;
  const t = (key: string) => escapeHtml(ssrText(locale, key));
  return [
    `<section class="thread-composer shard" data-shard="${postShard(`${post.id}:composer`)}" aria-busy="true">`,
    `<span class="avatar" aria-hidden="true"></span>`,
    `<div class="composer-body">`,
    `<textarea id="${escapeHtml(inputId)}" name="reply" class="comment-input side-comment-input reply-composer-input" rows="2" maxlength="1000" placeholder="${t("正在加载")}" aria-label="${t("回复")}" autocomplete="off" disabled></textarea>`,
    `<p class="thread-status" aria-live="polite"></p>`,
    `<div class="thread-composer-actions reply-composer-actions"><span class="comment-count">0 / 1000</span><button type="button" class="primary-btn comment-submit reply-submit" disabled>${t("回复")}</button></div>`,
    `</div>`,
    `</section>`,
  ].join("");
}

const SIDE_ICONS = {
  reply:
    '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3.5 3.5h16v11H10.5L5.5 20.5v-6h-2z"></path></svg>',
  repost:
    '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M16 2.5 21 7.5 16 12.5"></path><path d="M3.5 10.5V6.5h17.5"></path><path d="M8 21.5 3 16.5 8 11.5"></path><path d="M20.5 13.5v4H3"></path></svg>',
  like: '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 20.5 3.5 12 3.5 7.2 8 3.5 12 7.2 16 3.5 20.5 7.2 20.5 12Z"></path></svg>',
  share:
    '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><path d="M16 6l-4-4-4 4"></path><path d="M12 2v13"></path></svg>',
};

function renderSide(post: Post, origin: string, locale: string): string {
  const avatar = absolute(origin, post.author.avatarUrl) ?? AVATAR_FALLBACK;
  const initial = [...post.author.name.trim()][0]?.toLocaleUpperCase() ?? "?";
  const t = (key: string) => escapeHtml(ssrText(locale, key));
  const count = (value: number) =>
    value > 0
      ? `<span class="action-count">${value}</span>`
      : '<span class="action-count"></span>';
  const action = (name: keyof typeof SIDE_ICONS, label: string, value = 0) =>
    `<button type="button" class="action" data-action="${name}" data-count="${value}" aria-label="${t(label)}" title="${t(label)}"${name === "repost" ? ' aria-haspopup="menu"' : ""}>${SIDE_ICONS[name]}${count(value)}</button>`;

  return [
    `<section class="post-info shard" data-shard="${postShard(`${post.id}:info`)}">`,
    `<h4 class="post-info-title">${t("详情")}</h4>`,
    `<div class="post-info-author"><a class="avatar avatar-link" data-handle="${escapeHtml(post.author.handle)}" href="/user/${encodeURIComponent(post.author.handle)}"><span class="avatar-fallback">${escapeHtml(initial)}</span><img class="avatar-image" src="${escapeHtml(avatar)}" alt="${escapeHtml(post.author.name)}" loading="lazy" decoding="async"></a><div><strong>${escapeHtml(post.author.name)}</strong><small>@${escapeHtml(post.author.handle)}</small></div><button type="button" class="follow-btn" data-handle="${escapeHtml(post.author.handle)}" data-following="false">${t("关注")}</button></div>`,
    `<dl class="post-info-rows"><dt>${t("发布时间")}</dt><dd>${escapeHtml(formatTime(post.createdAt, locale))}</dd><dt>${t("帖子 ID")}</dt><dd>${escapeHtml(post.id)}</dd><dt>${t("正文字数")}</dt><dd>${[...post.text].length}${t("字")}</dd><dt>${t("互动数据")}</dt><dd>${post.stats.replies} ${t("回帖")} · ${post.stats.reposts} ${t("转发")} · ${post.stats.likes} ${t("喜欢")} · ${post.stats.views}${t("次浏览")}</dd></dl>`,
    `</section>`,
    `<section class="post-controls shard" data-shard="${postShard(`${post.id}:controls`)}"><h4 class="post-controls-title">${t("互动")}</h4><div class="post-control-actions">${action("reply", "回帖", post.stats.replies)}${action("repost", "转发", post.stats.reposts)}${action("like", "喜欢", post.stats.likes)}${action("share", "分享")}</div></section>`,
    `<section class="author-posts shard" data-shard="${postShard(`${post.id}:author-posts`)}"><div class="author-posts-head"><div class="author-posts-heading"><h4 class="author-posts-title">${t("作者近期帖子")}</h4><p class="author-posts-hint">@${escapeHtml(post.author.handle)}</p></div><a class="author-posts-more" href="/user/${encodeURIComponent(post.author.handle)}">${t("查看主页")}</a></div><div class="author-posts-list"><div class="status">${t("正在加载…")}</div></div></section>`,
  ].join("");
}

export async function withPostPageHtml(
  request: Request,
  env: Env,
  url: URL,
  response: Response,
  locale = "zh-CN",
): Promise<Response> {
  if (request.method !== "GET") return response;
  const match = POST_PATH.exec(url.pathname);
  if (!match) return response;

  let handle: string;
  let slug: string;
  try {
    handle = decodeURIComponent(match[1]);
    slug = decodeURIComponent(match[2]).toLowerCase();
  } catch {
    return response;
  }

  try {
    const post = await getPostByPath(env, null, handle, slug);
    if (!post) return response;

    const origin = url.origin;
    const mediaOrigin = resolveApiOrigin(env, url);
    const title = `${post.author.name}：${excerpt(post.text, TITLE_EXCERPT) || "查看这条帖子"}`;
    const description =
      excerpt(post.text, DESCRIPTION_EXCERPT) || "查看这条帖子";
    const image =
      absolute(mediaOrigin, post.media?.[0]?.url) ??
      absolute(mediaOrigin, post.author.avatarUrl) ??
      `${origin}${FALLBACK_IMAGE}`;
    const canonical = `${origin}${url.pathname}`;
    const card = post.media?.length ? "summary_large_image" : "summary";

    const tags = [
      ...(post.media?.[0]
        ? [
            `<link rel="preload" as="image" href="${escapeHtml(mediaUrls(mediaOrigin, post.media[0].url, post.media[0].hdr).preview)}" fetchpriority="high" referrerpolicy="no-referrer">`,
          ]
        : []),
      `<meta property="og:type" content="article">`,
      `<meta property="og:title" content="${escapeHtml(title)}">`,
      `<meta property="og:description" content="${escapeHtml(description)}">`,
      `<meta property="og:url" content="${escapeHtml(canonical)}">`,
      `<meta property="og:image" content="${escapeHtml(image)}">`,
      `<meta name="twitter:card" content="${card}">`,
      `<meta name="twitter:title" content="${escapeHtml(title)}">`,
      `<meta name="twitter:description" content="${escapeHtml(description)}">`,
      `<meta name="twitter:image" content="${escapeHtml(image)}">`,
      `<script type="application/json" data-post-bootstrap>${JSON.stringify(post).replace(/</g, "\\u003c")}</script>`,
    ].join("");

    const rendered = new HTMLRewriter()
      .on("title", {
        element(element) {
          element.setInnerContent(title);
        },
      })
      .on('meta[name="description"]', {
        element(element) {
          element.setAttribute("content", description);
        },
      })
      .on("head", {
        element(element) {
          element.append(tags, { html: true });
        },
      })
      .on('[data-role="post-empty"]', {
        element(element) {
          element.replace(renderOriginPost(post, mediaOrigin, locale), {
            html: true,
          });
        },
      })
      .on(".thread-composer", {
        element(element) {
          element.replace(renderReplyComposer(post, locale), { html: true });
        },
      })
      .on(".post-side", {
        element(element) {
          element.setInnerContent(renderSide(post, mediaOrigin, locale), {
            html: true,
          });
        },
      })
      .transform(response);
    const headers = new Headers(rendered.headers);
    headers.set("X-Fuckxter-SSR", "post");
    return new Response(rendered.body, {
      status: rendered.status,
      statusText: rendered.statusText,
      headers,
    });
  } catch (error) {
    console.error("Post page render failed", error);
    return response;
  }
}
