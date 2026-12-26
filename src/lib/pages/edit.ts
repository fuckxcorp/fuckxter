import { navigate } from "astro:transitions/client";
import { getPostByPath, updatePost } from "../accounts/api";
import { hydrateSession, requestAuthentication } from "../accounts/auth";
import { onPageReady } from "../core/page";
import { parsePostPath, postPath } from "../core/urls";
import { apiEndpoint } from "../core/http";
import { isHdrImage } from "../core/hdr";
import { el } from "../ui/dom";
import type { Post } from "../core/types";

onPageReady(() => {
  const root = document.querySelector<HTMLElement>("[data-edit]");
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = "true";
  const status = root.querySelector<HTMLElement>("[data-edit-status]")!;
  const form = root.querySelector<HTMLFormElement>("form")!;
  const input = root.querySelector<HTMLTextAreaElement>("#edit-text")!;
  const count = root.querySelector<HTMLElement>("#edit-count")!;
  const visibility = root.querySelector<HTMLSelectElement>("select")!;
  const hdrWrap = root.querySelector<HTMLElement>("[data-edit-hdr]")!;
  const hdrInput = hdrWrap.querySelector<HTMLInputElement>("input")!;
  const save = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  let post: Post | null = null;
  let busy = false;
  let hdrChanged = false;
  const sync = () => {
    const length = [...input.value].length;
    count.textContent = `${length} / 1000`;
    save.disabled = busy || !input.value.trim() || length > 1000;
  };
  root
    .querySelector("[data-role=back]")!
    .addEventListener("click", () =>
      history.length > 1 ? history.back() : location.assign("/"),
    );
  input.addEventListener("input", sync);
  hdrInput.addEventListener("change", () => {
    hdrChanged = true;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!post || save.disabled) return;
    busy = true;
    save.textContent = "保存中…";
    status.textContent = "";
    sync();
    try {
      const updated = await updatePost(
        post.id,
        input.value.trim(),
        visibility.value as Post["visibility"],
        hdrChanged ? hdrInput.checked : undefined,
      );
      await navigate(postPath(updated));
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : "保存失败，请重试。";
    } finally {
      busy = false;
      save.textContent = "保存修改";
      sync();
    }
  });
  void (async () => {
    try {
      const parsed = parsePostPath(
        new URL(location.href).searchParams.get("post") ?? "",
      );
      if (!parsed) throw new Error("帖子链接无效，请从帖子上的编辑按钮进入。");
      const account = await hydrateSession();
      if (!account) {
        status.textContent = "请登录后编辑帖子。";
        const login = el("button", "primary-btn");
        login.textContent = "登录";
        login.addEventListener("click", requestAuthentication);
        status.append(login);
        return;
      }
      post = await getPostByPath(parsed.handle, parsed.slug);
      if (!post?.viewer?.isAuthor) throw new Error("只能编辑自己发布的帖子。");
      input.value = post.text;
      visibility.value = post.visibility ?? "public";
      root.querySelector<HTMLAnchorElement>("[data-edit-cancel]")!.href =
        postPath(post);
      const media = post.media ?? [];
      const host = root.querySelector<HTMLElement>("[data-edit-media]")!;
      for (const item of media) {
        const image = el("img", "media-image");
        image.src = item.url.startsWith("/") ? apiEndpoint(item.url) : item.url;
        image.alt = item.alt;
        host.append(image);
      }
      hdrInput.checked = media.some((item) => item.hdr);
      status.textContent = "";
      form.hidden = false;
      sync();
      const detected = await Promise.all(
        media.map(async (item) => {
          try {
            const response = await fetch(
              item.url.startsWith("/") ? apiEndpoint(item.url) : item.url,
              { credentials: "include" },
            );
            return response.ok && (await isHdrImage(await response.blob()));
          } catch {
            return false;
          }
        }),
      );
      hdrWrap.hidden = !detected.some(Boolean);
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : "帖子加载失败。";
    }
  })();
});
