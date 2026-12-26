import type { Post, PostVisibility } from "../../shared/contracts";
import { MAX_POST_CHARS, MAX_POST_MEDIA } from "../../shared/rich-text";
import { HttpError } from "../shared/http";
import type { Env, PostRow } from "../shared/platform";
import { usernameKey } from "../accounts/usernames";
import {
  enqueueNotification as createNotification,
  enqueueNotificationDelete as deleteNotification,
} from "../shared/jobs";
import { clearMediaReferences, syncMediaReferences } from "./media-access";
import {
  postSelect,
  publicPost,
  serializePost,
  viewerFilter,
  viewerSelectParams,
} from "./queries";
import { getSavedPosts } from "./timeline";

async function createPostID(env: Env): Promise<string> {
  const result = await env.DB.prepare(
    "INSERT INTO post_sequence DEFAULT VALUES",
  ).run();
  const sequence = result.meta?.last_row_id;
  if (!sequence) {
    throw new HttpError(500, "POST_SEQUENCE_FAILED", "分配帖子序号失败。");
  }
  const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  return `${timestamp}-${sequence}`;
}

function isPostIdConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    /UNIQUE constraint failed: posts\.(id|slug)/.test(error.message)
  );
}

function isDisplayHdr(contentType: string | null, hdr: boolean): boolean {
  return Boolean(hdr) && (contentType ?? "").startsWith("image/");
}

async function viewerKey(
  request: Request,
  viewerId: string | null,
): Promise<string> {
  if (viewerId) return `user:${viewerId}`;
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  const agent = request.headers.get("User-Agent") ?? "";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${ip}\n${agent}`),
  );
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `anon:${hash.slice(0, 32)}`;
}

export async function recordPostViews(
  env: Env,
  request: Request,
  viewerId: string | null,
  ids: string[],
) {
  const unique = [...new Set(ids)].slice(0, 20);
  if (!unique.length) return { views: [] };
  const filter = viewerFilter(viewerId);
  const placeholders = unique.map(() => "?").join(",");
  const visible = await env.DB.prepare(
    `SELECT p.id FROM posts p JOIN users u ON u.id = p.author_id
    WHERE p.id IN (${placeholders}) AND p.deleted_at IS NULL AND u.deleted_at IS NULL AND ${filter.condition}`,
  )
    .bind(...unique, ...filter.params)
    .all<{ id: string }>();
  const allowed = (visible.results ?? []).map((row) => row.id);
  if (!allowed.length) return { views: [] };
  const key = await viewerKey(request, viewerId);
  const now = new Date().toISOString();
  const inserted = await env.DB.prepare(
    `INSERT INTO post_views (post_id, viewer_key, created_at)
    VALUES ${allowed.map(() => "(?, ?, ?)").join(",")}
    ON CONFLICT(post_id, viewer_key) DO NOTHING RETURNING post_id`,
  )
    .bind(...allowed.flatMap((id) => [id, key, now]))
    .all<{ post_id: string }>();
  const counted = new Set((inserted.results ?? []).map((row) => row.post_id));
  const counts = await env.DB.prepare(
    `SELECT id, view_count FROM posts WHERE id IN (${allowed.map(() => "?").join(",")})`,
  )
    .bind(...allowed)
    .all<{ id: string; view_count: number }>();
  return {
    views: (counts.results ?? []).map((row) => ({
      id: row.id,
      views: Number(row.view_count),
      counted: counted.has(row.id),
    })),
  };
}

export async function recordPostView(
  env: Env,
  request: Request,
  viewerId: string | null,
  postId: string,
): Promise<{ id: string; views: number; counted: boolean }> {
  const page = await recordPostViews(env, request, viewerId, [postId]);
  const result = page.views[0];
  if (!result) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  return result;
}

export async function getPostByID(
  env: Env,
  viewerId: string | null,
  id: string,
  includeSource = true,
): Promise<Post | null> {
  const filter = viewerFilter(viewerId);
  const row = await env.DB.prepare(
    `${postSelect(viewerId)}
     WHERE p.id = ? AND p.deleted_at IS NULL AND ${filter.condition}
     LIMIT 1`,
  )
    .bind(...viewerSelectParams(viewerId), id, ...filter.params)
    .first<PostRow>();
  return row
    ? includeSource
      ? serializePost(env, row, viewerId)
      : publicPost(row, viewerId)
    : null;
}

export async function getPostByPath(
  env: Env,
  viewerId: string | null,
  handle: string,
  slug: string,
): Promise<Post | null> {
  const filter = viewerFilter(viewerId);
  const row = await env.DB.prepare(
    `${postSelect(viewerId)}
     WHERE p.slug = ? AND u.handle_key = ?
       AND p.deleted_at IS NULL
       AND ${filter.condition}
     LIMIT 1`,
  )
    .bind(
      ...viewerSelectParams(viewerId),
      slug,
      usernameKey(handle),
      ...filter.params,
    )
    .first<PostRow>();
  return row ? serializePost(env, row, viewerId) : null;
}

export async function createPost(
  env: Env,
  authorId: string,
  text: string,
  mediaIDs: string[] = [],
  visibility: PostVisibility = "public",
  hdr = false,
  sourcePostId?: string,
) {
  const cleanText = text.trim();
  if (!cleanText && !sourcePostId) {
    throw new HttpError(400, "EMPTY_POST", "帖子内容不能为空。");
  }
  if ([...cleanText].length > MAX_POST_CHARS) {
    throw new HttpError(
      400,
      "POST_TOO_LONG",
      `帖子不能超过 ${MAX_POST_CHARS} 个字符。`,
    );
  }
  const now = new Date().toISOString();
  let mediaJson: string | null = null;
  if (mediaIDs.length > MAX_POST_MEDIA) {
    throw new HttpError(
      400,
      "TOO_MANY_MEDIA",
      `每条帖子最多上传 ${MAX_POST_MEDIA} 张图片。`,
    );
  }
  const resolvedMediaIds: string[] = [];
  if (mediaIDs.length) {
    const media = await Promise.all(
      mediaIDs.map((mediaID) =>
        env.DB.prepare(
          `SELECT id, original_name, content_type, byte_size
           FROM media_objects
           WHERE id = ? AND owner_id = ? AND status = 'ready'`,
        )
          .bind(mediaID, authorId)
          .first<{
            id: string;
            original_name: string;
            content_type: string;
            byte_size: number;
          }>(),
      ),
    );
    if (media.some((item) => !item)) {
      throw new HttpError(400, "INVALID_MEDIA", "媒体不存在或不属于该用户。");
    }
    mediaJson = JSON.stringify(
      media.map((item) => {
        resolvedMediaIds.push(item!.id);
        return {
          id: item!.id,
          url: `/media/${encodeURIComponent(item!.id)}`,
          alt: item!.original_name,
          contentType: item!.content_type,
          byteSize: Number(item!.byte_size),
          ...(isDisplayHdr(item!.content_type, hdr) ? { hdr: true } : {}),
        };
      }),
    );
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = await createPostID(env);
    try {
      await env.DB.prepare(
        `INSERT INTO posts (
           id, slug, author_id, text, media_json, visibility,
           created_at, updated_at, source_post_id, repost_kind
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          id,
          authorId,
          cleanText,
          mediaJson,
          visibility,
          now,
          now,
          sourcePostId ?? null,
          sourcePostId ? "quote" : null,
        )
        .run();
      if (resolvedMediaIds.length) {
        await syncMediaReferences(env, "post", id, resolvedMediaIds);
      }
      return getPostByID(env, authorId, id);
    } catch (error) {
      if (!isPostIdConflict(error) || attempt === 4) throw error;
    }
  }

  throw new HttpError(500, "POST_ID_FAILED", "生成帖子 ID 失败。");
}

export async function updatePost(
  env: Env,
  userId: string,
  postId: string,
  text: string,
  visibility?: PostVisibility,
  hdr?: boolean,
) {
  const cleanText = text.trim();
  if (!cleanText) throw new HttpError(400, "EMPTY_POST", "帖子内容不能为空。");
  if ([...cleanText].length > MAX_POST_CHARS) {
    throw new HttpError(
      400,
      "POST_TOO_LONG",
      `帖子不能超过 ${MAX_POST_CHARS} 个字符。`,
    );
  }
  const post = await env.DB.prepare(
    `SELECT author_id, media_json
     FROM posts WHERE id = ? AND deleted_at IS NULL`,
  )
    .bind(postId)
    .first<{ author_id: string; media_json: string | null }>();
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  if (post.author_id !== userId) {
    throw new HttpError(403, "FORBIDDEN", "无法编辑这条帖子。");
  }
  let mediaJson = post.media_json;
  if (hdr !== undefined && mediaJson) {
    try {
      const stored = JSON.parse(mediaJson) as
        | { contentType?: unknown; hdr?: unknown }
        | { contentType?: unknown; hdr?: unknown }[];
      const media = Array.isArray(stored) ? stored : [stored];
      for (const item of media) {
        const contentType =
          typeof item.contentType === "string" ? item.contentType : "";
        if (!contentType.startsWith("image/")) continue;
        if (isDisplayHdr(contentType, hdr)) item.hdr = true;
        else delete item.hdr;
      }
      mediaJson = JSON.stringify(Array.isArray(stored) ? media : media[0]);
    } catch {}
  }
  await env.DB.prepare(
    `UPDATE posts
     SET text = ?,
         visibility = COALESCE(?, visibility),
         media_json = COALESCE(?, media_json),
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      cleanText,
      visibility ?? null,
      mediaJson,
      new Date().toISOString(),
      postId,
    )
    .run();
  return getPostByID(env, userId, postId);
}

export async function deletePost(
  env: Env,
  userId: string,
  postId: string,
): Promise<void> {
  const post = await env.DB.prepare(
    "SELECT author_id FROM posts WHERE id = ? AND deleted_at IS NULL",
  )
    .bind(postId)
    .first<{ author_id: string }>();
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  if (post.author_id !== userId) {
    throw new HttpError(403, "FORBIDDEN", "无法删除这条帖子。");
  }
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE posts SET deleted_at = ?, updated_at = ? WHERE id = ?",
    ).bind(now, now, postId),
    env.DB.prepare("DELETE FROM reposts WHERE thread_post_id = ?").bind(postId),
    env.DB.prepare("DELETE FROM notifications WHERE post_id = ?").bind(postId),
  ]);
  await clearMediaReferences(env, "post", [postId]);
}

export async function setLike(
  env: Env,
  userId: string,
  postId: string,
  active: boolean,
) {
  const post = await env.DB.prepare(
    "SELECT id, author_id FROM posts WHERE id = ? AND deleted_at IS NULL",
  )
    .bind(postId)
    .first<{ id: string; author_id: string }>();
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  const eventKey = `like:${userId}:${postId}`;
  if (active) {
    await env.DB.prepare(
      `INSERT INTO likes (user_id, post_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, post_id) DO NOTHING`,
    )
      .bind(userId, postId, new Date().toISOString())
      .run();
    await createNotification(env, {
      recipientId: post.author_id,
      actorId: userId,
      type: "like",
      postId,
      eventKey,
    });
  } else {
    await env.DB.prepare("DELETE FROM likes WHERE user_id = ? AND post_id = ?")
      .bind(userId, postId)
      .run();
    await deleteNotification(env, eventKey);
  }
  const count = await env.DB.prepare(
    "SELECT like_count AS count FROM posts WHERE id = ?",
  )
    .bind(postId)
    .first<{ count: number }>();
  return { id: postId, liked: active, likes: Number(count?.count ?? 0) };
}

async function repostSource(
  env: Env,
  userId: string,
  postId: string,
): Promise<Post> {
  let post = await getPostByID(env, userId, postId);
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  if (post.repostKind === "repost") post = post.source ?? null;
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", "原帖已不可用。");
  if (post.visibility !== "public") {
    throw new HttpError(403, "REPOST_NOT_ALLOWED", "只有公开帖子可以转发。");
  }
  return post;
}

export async function quotePost(
  env: Env,
  userId: string,
  postId: string,
  text: string,
) {
  const source = await repostSource(env, userId, postId);
  return createPost(env, userId, text, [], "public", false, source.id);
}

export async function setRepost(
  env: Env,
  userId: string,
  postId: string,
  active: boolean,
) {
  const original = await getPostByID(env, userId, postId);
  if (!original) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  const eventKey = `repost:${userId}:${postId}`;
  const existing = await env.DB.prepare(
    "SELECT thread_post_id FROM reposts WHERE user_id = ? AND post_id = ?",
  )
    .bind(userId, postId)
    .first<{ thread_post_id: string | null }>();
  let threadId = existing?.thread_post_id ?? null;
  const now = new Date().toISOString();
  if (active) {
    const source = await repostSource(env, userId, postId);
    if (!threadId) {
      const id = await createPostID(env);
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO posts (id, slug, author_id, text, media_json, visibility, created_at, updated_at, source_post_id, repost_kind)
          SELECT ?, ?, ?, ?, ?, 'public', ?, ?, ?, 'repost'
          WHERE NOT EXISTS (SELECT 1 FROM reposts WHERE user_id = ? AND post_id = ? AND thread_post_id IS NOT NULL)`,
        ).bind(
          id,
          id,
          userId,
          source.text,
          source.media ? JSON.stringify(source.media) : null,
          now,
          now,
          source.id,
          userId,
          postId,
        ),
        env.DB.prepare(
          `INSERT INTO reposts (user_id, post_id, created_at, thread_post_id)
          SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?)
          ON CONFLICT(user_id, post_id) DO UPDATE SET thread_post_id = excluded.thread_post_id WHERE reposts.thread_post_id IS NULL`,
        ).bind(userId, postId, now, id, id),
      ]);
      const saved = await env.DB.prepare(
        "SELECT thread_post_id FROM reposts WHERE user_id = ? AND post_id = ?",
      )
        .bind(userId, postId)
        .first<{ thread_post_id: string }>();
      threadId = saved?.thread_post_id ?? null;
    }
    await createNotification(env, {
      recipientId: original.author.id,
      actorId: userId,
      type: "repost",
      postId,
      eventKey,
    });
  } else {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE posts SET deleted_at = ?, updated_at = ? WHERE id = ? AND author_id = ?",
      ).bind(now, now, threadId, userId),
      env.DB.prepare(
        "DELETE FROM reposts WHERE user_id = ? AND post_id = ?",
      ).bind(userId, postId),
    ]);
    await deleteNotification(env, eventKey);
  }
  const count = await env.DB.prepare(
    "SELECT repost_count AS count FROM posts WHERE id = ?",
  )
    .bind(postId)
    .first<{ count: number }>();
  return {
    id: postId,
    reposted: active,
    reposts: Number(count?.count ?? 0),
    threadId,
    post:
      active && threadId ? await getPostByID(env, userId, threadId) : undefined,
  };
}

export async function setSaved(
  env: Env,
  userId: string,
  postId: string,
  active: boolean,
) {
  const post = await env.DB.prepare(
    "SELECT id FROM posts WHERE id = ? AND deleted_at IS NULL",
  )
    .bind(postId)
    .first<{ id: string }>();
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  if (active) {
    await env.DB.prepare(
      `INSERT INTO bookmarks (user_id, post_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, post_id) DO NOTHING`,
    )
      .bind(userId, postId, new Date().toISOString())
      .run();
  } else {
    await env.DB.prepare(
      "DELETE FROM bookmarks WHERE user_id = ? AND post_id = ?",
    )
      .bind(userId, postId)
      .run();
  }
  return getSavedPosts(env, userId);
}
