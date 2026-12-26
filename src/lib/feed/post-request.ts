import { getPostByPath } from "../accounts/api";
import { getAccount } from "../accounts/auth";
import type { Post } from "../core/types";
import { usernameKey } from "../core/validation";

let pending: {
  key: string;
  account: ReturnType<typeof getAccount>;
  at: number;
  post: Post;
  request: Promise<Post | null>;
} | null = null;

export function preloadPost(post: Post): void {
  const handle = usernameKey(post.author.handle);
  const slug = post.slug.toLowerCase();
  const request = getPostByPath(handle, slug);
  pending = {
    key: `${handle}/${slug}`,
    account: getAccount(),
    at: Date.now(),
    post,
    request,
  };
  void request.catch(() => {});
}

/** 同步取出点击前已有的帖子快照，实现帖子页 0ms 首帧直出。 */
export function peekPreloadedPost(handle: string, slug: string): Post | null {
  if (
    pending?.key === `${handle}/${slug}` &&
    pending.account === getAccount() &&
    Date.now() - pending.at < 10_000
  ) {
    return pending.post;
  }
  return null;
}

export function loadPost(handle: string, slug: string): Promise<Post | null> {
  const next = pending;
  pending = null;
  if (
    next?.key === `${handle}/${slug}` &&
    next.account === getAccount() &&
    Date.now() - next.at < 10_000
  ) {
    return next.request;
  }
  return getPostByPath(handle, slug);
}
