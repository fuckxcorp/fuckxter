import { ApiError, apiRequest } from "../core/http";
import type {
  Comment,
  CommentPage,
  FeedPage,
  FeedTab,
  LikeResult,
  Post,
  RepostResult,
  SearchResult,
  UserPostPage,
} from "../core/types";
import { buildQuery } from "./upload";

export function getTimeline(
  tab: FeedTab,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<FeedPage> {
  return apiRequest<FeedPage>(
    `/timeline?${buildQuery({ tab, cursor, limit: "10" })}`,
    { signal },
  );
}

export function createPost(
  text: string,
  mediaIDs?: string[],
  visibility: Post["visibility"] = "public",
  hdr = false,
): Promise<Post> {
  return apiRequest<Post>("/posts", {
    method: "POST",
    body: JSON.stringify({ text, mediaIDs, visibility, hdr }),
  });
}

export function updatePost(
  id: string,
  text: string,
  visibility?: Post["visibility"],
  hdr?: boolean,
): Promise<Post> {
  return apiRequest<Post>(`/posts/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ text, visibility, hdr }),
  });
}

export async function deletePost(id: string): Promise<void> {
  await apiRequest(`/posts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function toggleLike(id: string, liked: boolean): Promise<LikeResult> {
  return apiRequest<LikeResult>(`/posts/${encodeURIComponent(id)}/like`, {
    method: liked ? "PUT" : "DELETE",
  });
}

export function quotePost(id: string, text: string): Promise<Post> {
  return apiRequest<Post>(`/posts/${encodeURIComponent(id)}/quote`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
}

export function toggleRepost(
  id: string,
  reposted: boolean,
): Promise<RepostResult> {
  return apiRequest<RepostResult>(`/posts/${encodeURIComponent(id)}/repost`, {
    method: reposted ? "PUT" : "DELETE",
  });
}

export function recordPostView(id: string): Promise<{ views: number }> {
  return apiRequest<{ views: number }>(
    `/posts/${encodeURIComponent(id)}/view`,
    { method: "POST" },
  );
}

export function recordPostViews(
  ids: string[],
): Promise<{ views: { id: string; views: number; counted: boolean }[] }> {
  return apiRequest("/posts/views", {
    method: "POST",
    body: JSON.stringify({ ids }),
  });
}

export async function getSavedPosts(): Promise<Post[]> {
  const response = await apiRequest<{ posts: Post[] }>("/me/saved");
  return response.posts;
}

export async function toggleSave(post: Post, saved: boolean): Promise<Post[]> {
  const response = await apiRequest<{ posts: Post[] }>(
    `/posts/${encodeURIComponent(post.id)}/save`,
    { method: saved ? "PUT" : "DELETE" },
  );
  return response.posts;
}

export async function getPostByPath(
  handle: string,
  slug: string,
): Promise<Post | null> {
  try {
    return await apiRequest<Post>(
      `/posts/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function getUserPostPage(
  handle: string,
  cursor: string | null = null,
): Promise<UserPostPage> {
  return apiRequest<UserPostPage>(
    `/users/${encodeURIComponent(handle)}/posts?${buildQuery({ cursor, limit: "12" })}`,
  );
}

export function search(queryText: string): Promise<SearchResult> {
  return apiRequest<SearchResult>(`/search?${buildQuery({ q: queryText })}`);
}

export function getComments(
  postId: string,
  cursor: string | null = null,
  focus: string | null = null,
): Promise<CommentPage> {
  return apiRequest<CommentPage>(
    `/posts/${encodeURIComponent(postId)}/comments?${buildQuery({ cursor, focus })}`,
  );
}

export async function createComment(
  postId: string,
  text: string,
  parentId?: string,
  mediaIDs?: string[],
): Promise<Comment> {
  const response = await apiRequest<{ comment: Comment }>(
    `/posts/${encodeURIComponent(postId)}/comments`,
    {
      method: "POST",
      body: JSON.stringify({ text, parentId, mediaIDs }),
    },
  );
  return response.comment;
}

export async function deleteComment(
  postId: string,
  commentId: string,
): Promise<void> {
  await apiRequest(
    `/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    { method: "DELETE" },
  );
}

export function toggleCommentLike(
  postId: string,
  commentId: string,
  liked: boolean,
): Promise<LikeResult> {
  return apiRequest<LikeResult>(
    `/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/like`,
    { method: liked ? "PUT" : "DELETE" },
  );
}

export function toggleCommentRepost(
  postId: string,
  commentId: string,
  reposted: boolean,
): Promise<RepostResult> {
  return apiRequest<RepostResult>(
    `/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/repost`,
    { method: reposted ? "PUT" : "DELETE" },
  );
}
