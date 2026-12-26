import { confirmTranslated, getLocale, t } from "../i18n";
import { getPostByPath } from "../accounts/api";
import { navigate } from "astro:transitions/client";
import { parsePostPath } from "../core/urls";
import type { Post } from "../core/types";
import { hydrateSession } from "../accounts/auth";
import { onPageReady } from "../core/page";
import { clearHistory, readHistory } from "../feed/history";
import {
  disposePostMedia,
  el,
  renderPost,
  statusRow,
  showToast,
} from "../ui/dom";

onPageReady(() => {
  const root = document.querySelector<HTMLElement>("[data-history]");
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = "true";
  const list = root.querySelector<HTMLElement>("[data-history-list]")!;
  const clear = root.querySelector<HTMLButtonElement>("[data-clear-history]")!;
  let seq = 0;
  let observer: IntersectionObserver | null = null;
  const render = () => {
    const current = ++seq;
    observer?.disconnect();
    disposePostMedia(list);
    const visits = readHistory();
    clear.disabled = !visits.length;
    const card = (visit: (typeof visits)[number], post: Post | null) => {
      const path = parsePostPath(visit.path);
      const node = renderPost(
        post ?? {
          id: visit.id,
          slug: path?.slug ?? "",
          author: { id: "", handle: path?.handle ?? "", name: visit.name },
          text: t("正在加载帖子…"),
          createdAt: visit.at,
          stats: { replies: 0, reposts: 0, likes: 0, views: 0 },
        },
        false,
        true,
      );
      if (!post) {
        node.querySelector(".post-meta")?.remove();
        node.querySelector<HTMLElement>(".post-text")!.dataset.i18nUi = "";
      }
      node.querySelector(".actions")?.remove();
      node.dataset.path = visit.path;
      const foot = el("footer", "history-foot");
      const time = el("time");
      time.dateTime = visit.at;
      time.textContent = t(
        `浏览于 ${new Date(visit.at).toLocaleString(getLocale())}`,
      );
      const open = el("a", "history-open");
      open.href = visit.path;
      open.textContent = t("查看帖子 →");
      foot.append(time, open);
      node.querySelector(".post-body")!.append(foot);
      return node;
    };
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer?.unobserve(entry.target);
          const node = entry.target as HTMLElement;
          const visit = visits.find((item) => item.id === node.dataset.postId);
          const path = visit && parsePostPath(visit.path);
          if (!visit || !path) continue;
          void getPostByPath(path.handle, path.slug)
            .then((post) => {
              if (seq !== current || !node.isConnected) return;
              if (post) node.replaceWith(card(visit, post));
              else
                node.querySelector(".post-text")!.textContent =
                  "原帖已删除或不可查看";
            })
            .catch(() => {
              if (seq === current && node.isConnected)
                node.querySelector(".post-text")!.textContent =
                  "帖子加载失败，点击查看帖子重试";
            });
        }
      },
      { rootMargin: "200px" },
    );
    list.replaceChildren(...visits.map((visit) => card(visit, null)));
    for (const node of list.children) observer.observe(node);
    if (!visits.length)
      list.append(statusRow("还没有浏览记录，打开帖子后会显示在这里。"));
  };
  list.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("a, button, .media-list")) return;
    if (window.getSelection()?.toString()) return;
    const path = target.closest<HTMLElement>(".post")?.dataset.path;
    if (path) void navigate(path);
  });

  root
    .querySelector("[data-role=back]")!
    .addEventListener("click", () =>
      history.length > 1 ? history.back() : location.assign("/"),
    );
  clear.addEventListener("click", () => {
    if (!confirmTranslated("清空此账号在本浏览器中的浏览历史？")) return;
    try {
      clearHistory();
      render();
    } catch {
      showToast("清空失败，请重试");
    }
  });
  document.addEventListener("fuckxter:account-change", render);
  document.addEventListener(
    "astro:before-swap",
    () => {
      seq++;
      observer?.disconnect();
      disposePostMedia(list);
      document.removeEventListener("fuckxter:account-change", render);
    },
    { once: true },
  );
  void hydrateSession().then(() => {
    if (root.isConnected) render();
  });
});
