import { escapeHtml, renderRichTextHtml } from "../../shared/rich-text";
import { getUserProfile } from "../accounts/users";
import { getPostsByUserPage } from "../posts/posts";
import { resolveApiOrigin, type Env } from "../shared/platform";
import { ssrText } from "./ssr-i18n";

const PATH = /^\/user\/([^/]+)\/?$/i;

const ACTION_ICONS = {
  reply:
    '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3.5 3.5h16v11H10.5L5.5 20.5v-6h-2z"></path></svg>',
  repost:
    '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M16 2.5 21 7.5 16 12.5"></path><path d="M3.5 10.5V6.5h17.5"></path><path d="M8 21.5 3 16.5 8 11.5"></path><path d="M20.5 13.5v4H3"></path></svg>',
  like: '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 20.5 3.5 12 3.5 7.2 8 3.5 12 7.2 16 3.5 20.5 7.2 20.5 12Z"></path></svg>',
  share:
    '<svg class="action-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><path d="M16 6l-4-4-4 4"></path><path d="M12 2v13"></path></svg>',
};

function absolute(apiOrigin: string, value: string | null | undefined): string {
  if (!value) return "/user.avif";
  return value.startsWith("/") ? `${apiOrigin}${value}` : value;
}

function mediaUrls(apiOrigin: string, value: string, hdr?: boolean) {
  const full = absolute(apiOrigin, value);
  if (hdr || !value.startsWith("/media/")) return { full, preview: full };
  const preview = new URL(full);
  preview.searchParams.set("preview", "640");
  return { full, preview: preview.toString() };
}

function postPath(post: { author: { handle: string }; slug: string }): string {
  return `/post/${encodeURIComponent(post.author.handle)}/${encodeURIComponent(post.slug)}`;
}

function renderMedia(
  apiOrigin: string,
  media: Array<{ url: string; alt: string; hdr?: boolean }> | undefined,
): string {
  if (!media?.length) return "";
  return `<div class="media-list${media.length > 3 ? " is-scrollable" : ""}">${media
    .map((item) => {
      const urls = mediaUrls(apiOrigin, item.url, item.hdr);
      return `<div class="media${item.hdr ? " is-hdr" : ""}"><img class="media-image" src="${escapeHtml(urls.preview)}"${urls.preview === urls.full ? "" : ` data-full-src="${escapeHtml(urls.full)}"`} alt="${escapeHtml(item.alt)}" loading="lazy" decoding="async" fetchpriority="low" referrerpolicy="no-referrer">${item.hdr ? '<span class="media-hdr-badge">HDR</span>' : ""}</div>`;
    })
    .join("")}</div>`;
}

type Post = Awaited<ReturnType<typeof getPostsByUserPage>>["posts"][number];
type Profile = NonNullable<Awaited<ReturnType<typeof getUserProfile>>>;

function renderPost(apiOrigin: string, post: Post, locale: string): string {
  const href = postPath(post);
  const initial = [...post.author.name.trim()][0]?.toLocaleUpperCase() ?? "?";
  const t = (key: string) => escapeHtml(ssrText(locale, key));
  const views = post.stats.views ? ` · ${post.stats.views}${t("次浏览")}` : "";
  const timeLocale = locale === "vi-Hani" ? "vi-VN" : locale;
  return [
    `<article class="post user-post-link" data-post-id="${escapeHtml(post.id)}" data-handle="${escapeHtml(post.author.handle)}" tabindex="0" role="link" aria-label="${escapeHtml(post.author.name)}">`,
    `<a class="post-permalink" href="${escapeHtml(href)}" data-astro-prefetch aria-label="${escapeHtml(post.author.name)}"><span class="sr-only">${t("帖子")}</span></a>`,
    `<a class="avatar avatar-link" data-handle="${escapeHtml(post.author.handle)}" href="/user/${encodeURIComponent(post.author.handle)}"><span class="avatar-fallback">${escapeHtml(initial)}</span><img class="avatar-image" src="${escapeHtml(absolute(apiOrigin, post.author.avatarUrl))}" alt="${escapeHtml(post.author.name)}" loading="lazy" decoding="async" fetchpriority="low"></a>`,
    `<div class="post-body"><header class="post-head"><span class="post-name">${escapeHtml(post.author.name)}</span><span class="post-meta">@${escapeHtml(post.author.handle)} · ${escapeHtml(new Date(post.createdAt).toLocaleString(timeLocale))}${views}</span></header>`,
    post.repostKind === "repost"
      ? `<div class="post-source">${post.source ? renderRichTextHtml(post.source.text) : t("原帖已不可用。")}</div>`
      : `<p class="post-text">${renderRichTextHtml(post.text)}</p>${renderMedia(apiOrigin, post.media)}`,
    `<footer class="actions"><a class="action" href="${escapeHtml(href)}#reply" aria-label="${t("回帖")}">${ACTION_ICONS.reply}<span class="action-count">${post.stats.replies || ""}</span></a><span class="action" aria-label="${t("转发")}">${ACTION_ICONS.repost}<span class="action-count">${post.stats.reposts || ""}</span></span><span class="action" aria-label="${t("喜欢")}">${ACTION_ICONS.like}<span class="action-count">${post.stats.likes || ""}</span></span><a class="action" href="${escapeHtml(href)}" aria-label="${t("分享")}">${ACTION_ICONS.share}<span class="action-count"></span></a></footer></div>`,
    `</article>`,
  ].join("");
}

function chip(role: string, label: string, value: string): string {
  return `<span class="user-chip" data-role="user-chip-${role}"${value ? "" : " hidden"}><span class="user-chip-label">${label}</span><span class="user-chip-value" data-role="user-${role}">${escapeHtml(value)}</span></span>`;
}

function renderCard(
  apiOrigin: string,
  profile: Profile,
  locale: string,
): string {
  const initial = [...profile.name.trim()][0]?.toLocaleUpperCase() ?? "?";
  const timeLocale = locale === "vi-Hani" ? "vi-VN" : locale;
  const t = (key: string) => escapeHtml(ssrText(locale, key));
  const verified = profile.verified
    ? '<span data-role="user-verified"><svg class="verified" viewBox="0 0 24 24" aria-label="Verified" role="img"><path fill="currentColor" d="M12 1.5l2.6 2 3.2-.4 1.2 3 3 1.2-.4 3.2 2 2.5-2 2.5.4 3.2-3 1.2-1.2 3-3.2-.4-2.6 2-2.6-2-3.2.4-1.2-3-3-1.2.4-3.2-2-2.5 2-2.5-.4-3.2 3-1.2 1.2-3 3.2.4z"></path><path class="verified-check" d="M10.7 15.9l-3-3 1.3-1.3 1.7 1.7 4.3-4.3 1.3 1.3z"></path></svg></span>'
    : '<span data-role="user-verified" hidden></span>';
  return [
    `<div class="user-row"><button type="button" class="user-avatar" data-role="user-avatar" data-handle="${escapeHtml(profile.handle)}" aria-label="${escapeHtml(profile.name)}" aria-haspopup="dialog"><span class="avatar-fallback" data-role="user-avatar-fallback">${escapeHtml(initial)}</span><img class="avatar-image" src="${escapeHtml(absolute(apiOrigin, profile.avatarUrl))}" data-role="user-avatar-image" alt="${escapeHtml(profile.name)}" loading="eager" decoding="async"></button>`,
    `<div class="user-who"><div class="user-name-line"><strong data-role="user-name">${escapeHtml(profile.name)}</strong>${verified}</div><div class="user-handle" data-role="user-handle">@${escapeHtml(profile.handle)}</div><span class="user-deleted" data-role="user-deleted"${profile.deleted ? "" : " hidden"}>${t("已删除账号")}</span></div></div>`,
    `<p class="user-bio" data-role="user-bio">${escapeHtml(profile.bio || ssrText(locale, "这个人很懒，什么都没有写。"))}</p>`,
    `<div class="user-meta">${chip("gender", t("性别"), profile.gender)}${chip("region", t("地区"), profile.region)}${chip("birthday", t("生日"), profile.birthday)}${chip("created", t("加入时间"), new Date(profile.createdAt).toLocaleDateString(timeLocale))}${chip("posts-count", t("帖子"), String(profile.stats.posts))}<a class="user-chip user-chip-action" data-role="user-chip-followers" href="/user/${encodeURIComponent(profile.handle)}/followers"><span class="user-chip-label">${t("粉丝")}</span><span class="user-chip-value" data-role="user-followers">${profile.stats.followers}</span></a><a class="user-chip user-chip-action" data-role="user-chip-following" href="/user/${encodeURIComponent(profile.handle)}/following"><span class="user-chip-label">${t("关注")}</span><span class="user-chip-value" data-role="user-following">${profile.stats.following}</span></a></div>`,
    `<div class="user-actions"><button type="button" class="primary-btn" data-role="user-edit" hidden>${t("编辑资料")}</button><button type="button" class="primary-btn" data-role="user-follow" hidden>${t("关注")}</button><button type="button" class="ghost-btn" data-role="user-message" hidden>${t("私信")}</button><button type="button" class="ghost-btn block-btn" data-role="user-block" hidden>${t("拉黑")}</button></div>`,
  ].join("");
}

export async function withUserPageHtml(
  request: Request,
  env: Env,
  url: URL,
  response: Response,
  locale = "zh-CN",
): Promise<Response> {
  if (request.method !== "GET") return response;
  const match = PATH.exec(url.pathname);
  if (!match) return response;
  try {
    const handle = decodeURIComponent(match[1]);
    const [profile, page] = await Promise.all([
      getUserProfile(env, null, handle),
      getPostsByUserPage(env, null, handle),
    ]);
    if (!profile) return response;
    const apiOrigin = resolveApiOrigin(env, url);
    const title = `${profile.name}（@${profile.handle}）`;
    const description = profile.bio || `${profile.name} 的 FuckXter 个人主页`;
    const bootstrap = JSON.stringify({
      handle: profile.handle,
      profile,
      posts: page.posts,
      nextCursor: page.nextCursor,
    }).replace(/</g, "\\u003c");
    const rendered = new HTMLRewriter()
      .on("title", {
        element(element) {
          element.setInnerContent(`${title} | FuckXter`);
        },
      })
      .on('meta[name="description"]', {
        element(element) {
          element.setAttribute("content", description);
        },
      })
      .on("head", {
        element(element) {
          element.append(
            `<meta property="og:type" content="profile"><meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}"><script type="application/json" data-user-bootstrap>${bootstrap}</script>`,
            { html: true },
          );
        },
      })
      .on('[data-role="user-card"]', {
        element(element) {
          element.setAttribute("aria-busy", "false");
          element.setInnerContent(renderCard(apiOrigin, profile, locale), {
            html: true,
          });
        },
      })
      .on('[data-role="user-banner"]', {
        element(element) {
          if (!profile.headerUrl) return;
          element.removeAttribute("hidden");
          element.setInnerContent(
            `<div class="user-banner is-media-ready" data-role="user-banner-card"><img class="user-banner-image" data-role="user-banner-image" src="${escapeHtml(absolute(apiOrigin, profile.headerUrl))}" alt="${escapeHtml(profile.name)} 的主页头图" loading="eager" decoding="async"></div>`,
            { html: true },
          );
        },
      })
      .on('[data-role="user-posts"]', {
        element(element) {
          element.setInnerContent(
            page.posts.length
              ? page.posts
                  .map((post) => renderPost(apiOrigin, post, locale))
                  .join("")
              : `<div class="status" data-role="user-post-empty">${escapeHtml(ssrText(locale, "还没有发过帖子。"))}</div>`,
            { html: true },
          );
        },
      })
      .transform(response);
    const headers = new Headers(rendered.headers);
    headers.set("X-Fuckxter-SSR", "user");
    return new Response(rendered.body, {
      status: rendered.status,
      statusText: rendered.statusText,
      headers,
    });
  } catch (error) {
    console.error("User page render failed", error);
    return response;
  }
}
