import {
  getComments,
  getPostByPath,
  getUserPostPage,
  getUserProfile,
} from "../accounts/api";
import { getAccount } from "../accounts/auth";
import type {
  CommentPage,
  Post,
  UserPostPage,
  UserProfile,
} from "../core/types";
import { usernameKey } from "../core/validation";

const PRELOAD_TTL = 15_000;

interface TimedEntry<T> {
  account: string;
  at: number;
  promise: Promise<T>;
}

const currentAccountKey = () => getAccount()?.profile.handle ?? "";

let pendingPost: {
  key: string;
  account: string;
  at: number;
  post: Post;
  request: Promise<Post | null>;
} | null = null;

const pendingComments = new Map<string, TimedEntry<CommentPage>>();
const pendingUserPosts = new Map<string, TimedEntry<UserPostPage>>();
const pendingUserProfiles = new Map<string, TimedEntry<UserProfile>>();

function takeFresh<T>(
  cache: Map<string, TimedEntry<T>>,
  key: string,
  consume = false,
): Promise<T> | null {
  const entry = cache.get(key);
  if (!entry) return null;
  const fresh =
    entry.account === currentAccountKey() &&
    Date.now() - entry.at < PRELOAD_TTL;
  if (!fresh || consume) cache.delete(key);
  return fresh ? entry.promise : null;
}

function storeEntry<T>(
  cache: Map<string, TimedEntry<T>>,
  key: string,
  factory: () => Promise<T>,
): Promise<T> {
  const existing = takeFresh(cache, key, false);
  if (existing) return existing;
  const promise = factory();
  const entry: TimedEntry<T> = {
    account: currentAccountKey(),
    at: Date.now(),
    promise,
  };
  cache.set(key, entry);
  void promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return promise;
}

/**
 * 指针按下或即将跳转帖子页时并行预热帖子详情、回帖与作者近期帖子，消除页面切换后的串行等待。
 */
export function preloadPost(post: Post): void {
  const handle = usernameKey(post.author.handle);
  const slug = post.slug.toLowerCase();
  const key = `${handle}/${slug}`;
  const account = currentAccountKey();
  if (
    pendingPost?.key !== key ||
    pendingPost.account !== account ||
    Date.now() - pendingPost.at >= PRELOAD_TTL
  ) {
    const request = getPostByPath(handle, slug);
    pendingPost = { key, account, at: Date.now(), post, request };
    void request.catch(() => {});
  }
  void storeEntry(pendingComments, post.id, () => getComments(post.id));
  void storeEntry(pendingUserPosts, handle, () => getUserPostPage(handle));
}

/** 指针按下头像或作者链接时并行预热个人资料与帖子列表。 */
export function preloadUser(handle: string): void {
  const key = usernameKey(handle);
  if (!key) return;
  void storeEntry(pendingUserProfiles, key, () => getUserProfile(handle));
  void storeEntry(pendingUserPosts, key, () => getUserPostPage(handle));
}

/** 同步取出点击前已有的帖子快照，实现帖子页 0ms 首帧直出。 */
export function peekPreloadedPost(handle: string, slug: string): Post | null {
  if (
    pendingPost?.key === `${handle}/${slug}` &&
    pendingPost.account === currentAccountKey() &&
    Date.now() - pendingPost.at < PRELOAD_TTL
  ) {
    return pendingPost.post;
  }
  return null;
}

export function loadPost(handle: string, slug: string): Promise<Post | null> {
  const next = pendingPost;
  pendingPost = null;
  if (
    next?.key === `${handle}/${slug}` &&
    next.account === currentAccountKey() &&
    Date.now() - next.at < PRELOAD_TTL
  ) {
    return next.request;
  }
  return getPostByPath(handle, slug);
}

export function loadInitialComments(
  postId: string,
  cursor: string | null = null,
  focus: string | null = null,
): Promise<CommentPage> {
  if (cursor === null && focus === null) {
    const cached = takeFresh(pendingComments, postId, true);
    if (cached) return cached;
  }
  return getComments(postId, cursor, focus);
}

export function loadAuthorPosts(handle: string): Promise<UserPostPage> {
  const key = usernameKey(handle);
  const cached = takeFresh(pendingUserPosts, key, false);
  if (cached) return cached;
  return storeEntry(pendingUserPosts, key, () => getUserPostPage(handle));
}

export function loadUserProfile(handle: string): Promise<UserProfile> {
  const key = usernameKey(handle);
  const cached = takeFresh(pendingUserProfiles, key, true);
  if (cached) return cached;
  return getUserProfile(handle);
}
