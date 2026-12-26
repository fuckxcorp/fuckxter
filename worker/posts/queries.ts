import type { Post, PostMedia, PostVisibility } from "../../shared/contracts";
import type { Env, PostRow } from "../shared/platform";
import { buildAvatarUrl } from "../accounts/avatar";

export function normalizeVisibility(value: unknown): PostVisibility {
  if (value === "mutual" || value === "private") return value;
  return "public";
}

export const postSelect = (viewerID: string | null) => `
  SELECT
    p.id,
    p.slug,
    p.text,
    p.media_json,
    p.created_at,
    p.view_count,
    p.visibility,
    p.source_post_id,
    p.repost_kind,
    u.id AS author_id,
    u.handle AS author_handle,
    u.name AS author_name,
    u.verified AS author_verified,
    u.avatar_media_id AS author_avatar_media_id,
    u.avatar_key AS author_avatar_key,
    u.updated_at AS author_updated_at,
    p.reply_count,
    p.repost_count,
    p.like_count,
    ${
      viewerID
        ? `EXISTS(
      SELECT 1 FROM likes vl
      WHERE vl.post_id = p.id AND vl.user_id = ?
    )`
        : "0"
    } AS liked,
    ${
      viewerID
        ? `EXISTS(
      SELECT 1 FROM reposts vr
      WHERE vr.post_id = p.id AND vr.user_id = ?
    )`
        : "0"
    } AS reposted,
    ${
      viewerID
        ? `EXISTS(
      SELECT 1 FROM bookmarks vb
      WHERE vb.post_id = p.id AND vb.user_id = ?
    )`
        : "0"
    } AS saved,
    ${
      viewerID
        ? `EXISTS(
      SELECT 1 FROM follows vf
      WHERE vf.follower_id = ? AND vf.followee_id = p.author_id
    )`
        : "0"
    } AS author_following
  FROM posts p
  JOIN users u ON u.id = p.author_id AND u.deleted_at IS NULL
`;

export const viewerSelectParams = (viewerID: string | null): string[] =>
  viewerID ? [viewerID, viewerID, viewerID, viewerID] : [];

const VIEWER_FILTER = `
  (
    p.visibility = 'public'
    OR p.author_id = ?
    OR (
      p.visibility = 'mutual'
      AND EXISTS (
        SELECT 1 FROM follows vf1
        WHERE vf1.follower_id = ? AND vf1.followee_id = p.author_id
      )
      AND EXISTS (
        SELECT 1 FROM follows vf2
        WHERE vf2.follower_id = p.author_id AND vf2.followee_id = ?
      )
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM blocks vb
    WHERE (vb.blocker_id = ? AND vb.blocked_id = p.author_id)
       OR (vb.blocker_id = p.author_id AND vb.blocked_id = ?)
  )
`;

export function viewerFilter(viewerId: string | null): {
  condition: string;
  params: string[];
} {
  if (!viewerId) {
    return { condition: "p.visibility = 'public'", params: [] };
  }
  return {
    condition: VIEWER_FILTER,
    params: [viewerId, viewerId, viewerId, viewerId, viewerId],
  };
}

export function parseMedia(value: string | null): PostMedia[] | undefined {
  if (!value) return undefined;
  try {
    const media = JSON.parse(value) as PostMedia | PostMedia[] | null;
    if (!media) return undefined;
    const items = Array.isArray(media) ? media : [media];
    const valid = items.filter(
      (item): item is PostMedia =>
        Boolean(item) &&
        typeof item.id === "string" &&
        typeof item.url === "string" &&
        typeof item.alt === "string" &&
        typeof item.contentType === "string" &&
        typeof item.byteSize === "number",
    );
    return valid.length
      ? valid.slice(0, 10).map((item) => ({
          ...item,
          url: `/media/${encodeURIComponent(item.id)}?v=081`,
        }))
      : undefined;
  } catch {
    return undefined;
  }
}

export function publicPost(row: PostRow, viewerId: string | null): Post {
  return {
    id: row.id,
    slug: row.slug,
    sourcePostId: row.source_post_id ?? undefined,
    repostKind: row.repost_kind ?? undefined,
    author: {
      id: row.author_id,
      name: row.author_name,
      handle: row.author_handle,
      verified: Boolean(row.author_verified),
      avatarUrl: buildAvatarUrl({
        handle: row.author_handle,
        avatarKey: row.author_avatar_key,
        avatarMediaId: row.author_avatar_media_id,
        updatedAt: row.author_updated_at,
      }),
    },
    text: row.text,
    createdAt: row.created_at,
    visibility: normalizeVisibility(row.visibility),
    stats: {
      replies: Number(row.reply_count),
      reposts: Number(row.repost_count),
      likes: Number(row.like_count),
      views: Number(row.view_count ?? 0),
    },
    media: parseMedia(row.media_json),
    viewer: {
      liked: Boolean(row.liked),
      reposted: Boolean(row.reposted),
      saved: Boolean(row.saved),
      followingAuthor: Boolean(row.author_following),
      isAuthor: viewerId === row.author_id,
    },
  };
}

export async function allPosts<T extends PostRow>(
  statement: D1PreparedStatement,
): Promise<T[]> {
  const result = await statement.all<T>();
  return result.results ?? [];
}

/**
 * 批量序列化帖子列表：将所有转发/引用的原帖合并为一次 IN 查询，彻底消除 N+1。
 */
export async function serializePosts(
  env: Env,
  rows: PostRow[],
  viewerId: string | null,
): Promise<Post[]> {
  if (rows.length === 0) return [];

  const sourceIds = [
    ...new Set(
      rows
        .filter((row) => row.repost_kind && row.source_post_id)
        .map((row) => row.source_post_id!),
    ),
  ];

  const sourceMap = new Map<string, Post>();
  if (sourceIds.length > 0) {
    const filter = viewerFilter(viewerId);
    const placeholders = sourceIds.map(() => "?").join(", ");
    const sourceRows = await allPosts<PostRow>(
      env.DB.prepare(
        `${postSelect(viewerId)}
         WHERE p.id IN (${placeholders})
           AND p.deleted_at IS NULL
           AND ${filter.condition}`,
      ).bind(...viewerSelectParams(viewerId), ...sourceIds, ...filter.params),
    );
    for (const sourceRow of sourceRows) {
      const serialized = publicPost(sourceRow, viewerId);
      if (serialized.visibility === "public") {
        sourceMap.set(sourceRow.id, serialized);
      }
    }
  }

  return rows.map((row) => {
    const post = publicPost(row, viewerId);
    if (row.repost_kind) {
      post.source = row.source_post_id
        ? (sourceMap.get(row.source_post_id) ?? null)
        : null;
      if (row.repost_kind === "repost" && !post.source) {
        post.text = "原帖已不可用。";
        post.media = undefined;
      }
    }
    return post;
  });
}

export async function serializePost(
  env: Env,
  row: PostRow,
  viewerId: string | null,
): Promise<Post> {
  const [post] = await serializePosts(env, [row], viewerId);
  return post;
}
