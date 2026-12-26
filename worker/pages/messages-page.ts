import { escapeHtml } from "../../shared/rich-text";
import { getOptionalUser } from "../accounts/security";
import { countUnreadMessages, listConversations } from "../messages/messages";
import { resolveApiOrigin, type Env } from "../shared/platform";
import { ssrText } from "./ssr-i18n";

function apiUrl(apiOrigin: string, value: string | null | undefined): string {
  if (!value) return "/user.avif";
  return value.startsWith("/") ? `${apiOrigin}${value}` : value;
}

export async function withMessagesPageHtml(
  request: Request,
  env: Env,
  url: URL,
  response: Response,
  locale = "zh-CN",
): Promise<Response> {
  if (request.method !== "GET") return response;
  try {
    const user = await getOptionalUser(request, env);
    if (!user) return response;
    const [threads, unread] = await Promise.all([
      listConversations(env, user.id),
      countUnreadMessages(env, user.id),
    ]);
    const apiOrigin = resolveApiOrigin(env, url);
    const summary =
      unread > 0
        ? `${threads.length}${ssrText(locale, "个会话")} · ${unread}${ssrText(locale, "条未读")}`
        : `${threads.length}${ssrText(locale, "个会话")}`;
    const rows = threads
      .map((thread) => {
        const other = thread.other;
        const preview = thread.lastMessage
          ? `${thread.lastMessage.mine ? ssrText(locale, "我：") : ""}${thread.lastMessage.body}`
          : ssrText(locale, "还没有消息");
        return `<a class="thread${thread.unread > 0 ? " is-unread" : ""}" href="/messages/${encodeURIComponent(other.handle)}" data-handle="${escapeHtml(other.handle)}"><span class="avatar thread-avatar"><img class="avatar-image" src="${escapeHtml(apiUrl(apiOrigin, other.avatarUrl))}" alt="${escapeHtml(other.name)}" loading="lazy" decoding="async"></span><span class="thread-body"><span class="thread-top"><strong>${escapeHtml(other.name)}</strong><small>@${escapeHtml(other.handle)}</small><time datetime="${escapeHtml(thread.lastMessage?.createdAt ?? thread.lastMessageAt)}"></time></span><span class="thread-preview">${escapeHtml(preview)}</span></span>${thread.unread > 0 ? `<span class="thread-unread">${thread.unread}</span>` : ""}</a>`;
      })
      .join("");
    return new HTMLRewriter()
      .on('[data-role="threads-summary"]', {
        element(element) {
          element.setInnerContent(summary);
        },
      })
      .on('[data-role="thread-list"]', {
        element(element) {
          element.setAttribute("data-ssr", "true");
          element.setInnerContent(rows, { html: true });
        },
      })
      .on('[data-role="threads-empty"]', {
        element(element) {
          if (threads.length === 0) element.removeAttribute("hidden");
        },
      })
      .transform(response);
  } catch (error) {
    console.error("Messages page render failed", error);
    return response;
  }
}
