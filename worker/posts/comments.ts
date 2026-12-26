import type { Comment, CommentPage } from "../../shared/contracts";
import { MAX_COMMENT_CHARS } from "../../shared/rich-text";
import { buildAvatarUrl } from "../accounts/avatar";
import { randomID } from "../shared/crypto";
import { decodePairCursor, encodeCursor } from "../shared/cursor";
import { HttpError } from "../shared/http";
import {
  enqueueNotification as createNotification,
  enqueueNotificationDelete as deleteNotification,
} from "../shared/jobs";
import type { Env } from "../shared/platform";
import { clearMediaReferences, syncMediaReferences } from "./media-access";
import { parseMedia } from "./queries";
import { getPostByID } from "./service";

export async function getComments(
  env: Env,
  viewerId: string | null,
  postId: string,
  cursor: string | null = null,
  focus: string | null = null,
): Promise<CommentPage> {
  const post = await getPostByID(env, viewerId, postId);
  if (!post) {
    throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  }
  const [time, id] = cursor ? decodePairCursor(cursor) : ["", ""];
  const page = await env.DB.prepare(
    `SELECT id, created_at FROM comments
    WHERE post_id = ? AND deleted_at IS NULL ${cursor ? "AND (created_at, id) > (?, ?)" : ""}
    ORDER BY created_at ASC, id ASC LIMIT 51`,
  )
    .bind(postId, ...(cursor ? [time, id] : []))
    .all<{ id: string; created_at: string }>();
  const selected = (page.results ?? []).slice(0, 50);
  const last = selected.at(-1);
  const total = post.stats.replies;
  const ids = [
    ...new Set([...selected.map((row) => row.id), ...(focus ? [focus] : [])]),
  ];
  if (!ids.length) return { total, comments: [], nextCursor: null };
  const result = await env.DB.prepare(
    `WITH RECURSIVE ancestors(id, parent_id) AS (
       SELECT id, parent_id FROM comments WHERE post_id = ? AND id IN (${ids.map(() => "?").join(",")})
       UNION
       SELECT c.id, c.parent_id FROM comments c JOIN ancestors a ON c.id = a.parent_id WHERE c.post_id = ?
     ) SELECT
       c.id,
       c.text,
       c.media_json,
       c.created_at,
       u.id AS author_id,
       u.name AS author_name,
       u.handle AS author_handle,
       u.verified AS author_verified,
       u.avatar_media_id AS author_avatar_media_id,
       u.avatar_key AS author_avatar_key,
       u.updated_at AS author_updated_at,
       (SELECT COUNT(*) FROM comment_likes cl
         WHERE cl.comment_id = c.id) AS like_count,
       (SELECT COUNT(*) FROM comment_reposts cr
         WHERE cr.comment_id = c.id) AS repost_count,
       EXISTS(
         SELECT 1 FROM comment_likes cv
         WHERE cv.comment_id = c.id AND cv.user_id = ?
       ) AS liked,
       EXISTS(
         SELECT 1 FROM comment_reposts cv
         WHERE cv.comment_id = c.id AND cv.user_id = ?
       ) AS reposted,
       parent.id AS parent_id,
       parent.text AS parent_text,
       pu.handle AS parent_handle,
       pu.name AS parent_name
     FROM comments c
     JOIN users u ON u.id = c.author_id
     LEFT JOIN comments parent ON parent.id = c.parent_id
     LEFT JOIN users pu ON pu.id = parent.author_id
     WHERE c.id IN (SELECT id FROM ancestors) AND c.deleted_at IS NULL
     ORDER BY c.created_at ASC, c.id ASC`,
  )
    .bind(postId, ...ids, postId, viewerId ?? "", viewerId ?? "")
    .all<{
      id: string;
      text: string;
      created_at: string;
      media_json: string | null;
      author_id: string;
      author_name: string;
      author_handle: string;
      author_verified: number;
      author_avatar_media_id: string | null;
      author_avatar_key: string | null;
      author_updated_at: string;
      like_count: number;
      repost_count: number;
      liked: number;
      reposted: number;
      parent_id: string | null;
      parent_text: string | null;
      parent_handle: string | null;
      parent_name: string | null;
    }>();

  const rows = result.results ?? [];
  return {
    total,
    nextCursor:
      (page.results?.length ?? 0) > 50 && last
        ? encodeCursor(last.created_at, last.id)
        : null,
    comments: rows.map((row) => ({
      id: row.id,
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
      media: parseMedia(row.media_json),
      createdAt: row.created_at,
      parent:
        row.parent_id && row.parent_handle
          ? {
              id: row.parent_id,
              handle: row.parent_handle,
              name: row.parent_name ?? row.parent_handle,
              text: row.parent_text ?? "",
            }
          : null,
      stats: {
        likes: Number(row.like_count),
        reposts: Number(row.repost_count),
      },
      viewer: {
        liked: Boolean(row.liked),
        reposted: Boolean(row.reposted),
      },
    })),
  };
}

export async function setCommentInteraction(
  env: Env,
  userId: string,
  postId: string,
  commentId: string,
  kind: "like" | "repost",
  active: boolean,
) {
  if (!(await getPostByID(env, userId, postId))) {
    throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  }
  const comment = await env.DB.prepare(
    `SELECT id FROM comments
     WHERE id = ? AND post_id = ? AND deleted_at IS NULL`,
  )
    .bind(commentId, postId)
    .first<{ id: string }>();
  if (!comment) {
    throw new HttpError(404, "COMMENT_NOT_FOUND", "回覆不存在。");
  }
  const table = kind === "like" ? "comment_likes" : "comment_reposts";
  if (active) {
    await env.DB.prepare(
      `INSERT INTO ${table} (user_id, comment_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, comment_id) DO NOTHING`,
    )
      .bind(userId, commentId, new Date().toISOString())
      .run();
  } else {
    await env.DB.prepare(
      `DELETE FROM ${table} WHERE user_id = ? AND comment_id = ?`,
    )
      .bind(userId, commentId)
      .run();
  }
  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM ${table} WHERE comment_id = ?`,
  )
    .bind(commentId)
    .first<{ count: number }>();
  return {
    id: commentId,
    [kind === "like" ? "liked" : "reposted"]: active,
    [kind === "like" ? "likes" : "reposts"]: Number(count?.count ?? 0),
  };
}

export async function createComment(
  env: Env,
  userId: string,
  postId: string,
  text: string,
  parentId?: string,
  mediaIDs: string[] = [],
): Promise<Comment> {
  const cleanText = text.trim();
  if (!cleanText && !mediaIDs.length) {
    throw new HttpError(400, "EMPTY_COMMENT", "回覆内容不能为空。");
  }
  if ([...cleanText].length > MAX_COMMENT_CHARS) {
    throw new HttpError(
      400,
      "COMMENT_TOO_LONG",
      `回覆不能超过 ${MAX_COMMENT_CHARS} 个字符。`,
    );
  }
  const visible = await getPostByID(env, userId, postId);
  if (!visible) throw new HttpError(404, "POST_NOT_FOUND", "帖子不存在。");
  const post = { id: visible.id, author_id: visible.author.id };

  let parent: { id: string; author_id: string } | null = null;
  if (parentId) {
    parent = await env.DB.prepare(
      `SELECT id, author_id FROM comments
       WHERE id = ? AND post_id = ? AND deleted_at IS NULL`,
    )
      .bind(parentId, postId)
      .first<{ id: string; author_id: string }>();
    if (!parent) {
      throw new HttpError(404, "COMMENT_NOT_FOUND", "回覆的目标不存在。");
    }
  }

  if (mediaIDs.length > 4 || new Set(mediaIDs).size !== mediaIDs.length) {
    throw new HttpError(
      400,
      "TOO_MANY_MEDIA",
      "每条回帖最多附带 4 张不同的图片。",
    );
  }
  const media = await Promise.all(
    mediaIDs.map(async (mediaID) => {
      const item = await env.DB.prepare(
        "SELECT id, original_name, content_type, byte_size FROM media_objects WHERE id = ? AND owner_id = ? AND status = 'ready'",
      )
        .bind(mediaID, userId)
        .first<{
          id: string;
          original_name: string;
          content_type: string;
          byte_size: number;
        }>();
      if (!item || !item.content_type.startsWith("image/")) {
        throw new HttpError(
          400,
          "INVALID_MEDIA",
          "图片不存在或不属于当前用户。",
        );
      }
      return {
        id: item.id,
        url: `/media/${encodeURIComponent(item.id)}`,
        alt: item.original_name,
        contentType: item.content_type,
        byteSize: Number(item.byte_size),
      };
    }),
  );

  const id = randomID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO comments (id, post_id, author_id, text, parent_id, created_at, media_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      postId,
      userId,
      cleanText,
      parent?.id ?? null,
      now,
      media.length ? JSON.stringify(media) : null,
    )
    .run();

  if (media.length) {
    await syncMediaReferences(
      env,
      "comment",
      id,
      media.map((item) => item.id),
    );
  }

  const user = await env.DB.prepare(
    `SELECT id, name, handle, verified, avatar_media_id, avatar_key, updated_at
     FROM users WHERE id = ?`,
  )
    .bind(userId)
    .first<{
      id: string;
      name: string;
      handle: string;
      verified: number;
      avatar_media_id: string | null;
      avatar_key: string | null;
      updated_at: string;
    }>();
  if (!user) throw new HttpError(401, "UNAUTHORIZED", "请先登录。");

  await createNotification(env, {
    recipientId: post.author_id,
    actorId: userId,
    type: "reply",
    postId,
    commentId: id,
    eventKey: `reply:${id}`,
    data: { excerpt: cleanText.slice(0, 120) },
  });
  if (parent && parent.author_id !== post.author_id) {
    await createNotification(env, {
      recipientId: parent.author_id,
      actorId: userId,
      type: "reply",
      postId,
      commentId: id,
      eventKey: `reply-to-comment:${id}`,
      data: { excerpt: cleanText.slice(0, 120) },
    });
  }

  return {
    id,
    author: {
      id: user.id,
      name: user.name,
      handle: user.handle,
      verified: Boolean(user.verified),
      avatarUrl: buildAvatarUrl({
        handle: user.handle,
        avatarKey: user.avatar_key,
        avatarMediaId: user.avatar_media_id,
        updatedAt: user.updated_at,
      }),
    },
    text: cleanText,
    media,
    createdAt: now,
    stats: { likes: 0, reposts: 0 },
    viewer: { liked: false, reposted: false },
  };
}

export async function deleteComment(
  env: Env,
  userId: string,
  postId: string,
  commentId: string,
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT c.author_id, p.author_id AS post_author_id
     FROM comments c
     JOIN posts p ON p.id = c.post_id
     WHERE c.id = ? AND c.post_id = ? AND c.deleted_at IS NULL`,
  )
    .bind(commentId, postId)
    .first<{ author_id: string; post_author_id: string }>();
  if (!row) throw new HttpError(404, "COMMENT_NOT_FOUND", "回覆不存在。");
  if (row.author_id !== userId && row.post_author_id !== userId) {
    throw new HttpError(403, "FORBIDDEN", "无法删除这条回覆。");
  }
  const descendants = await env.DB.prepare(
    `WITH RECURSIVE tree(id) AS (
       SELECT id FROM comments
       WHERE id = ? AND post_id = ? AND deleted_at IS NULL
       UNION ALL
       SELECT child.id FROM comments child
       JOIN tree ON child.parent_id = tree.id
       WHERE child.post_id = ? AND child.deleted_at IS NULL
     )
     SELECT id FROM tree`,
  )
    .bind(commentId, postId, postId)
    .all<{ id: string }>();
  const ids = (descendants.results ?? []).map((item) => item.id);
  if (!ids.length) {
    throw new HttpError(404, "COMMENT_NOT_FOUND", "回覆不存在。");
  }
  await env.DB.prepare(
    `UPDATE comments SET deleted_at = ?
     WHERE id IN (${ids.map(() => "?").join(", ")})`,
  )
    .bind(new Date().toISOString(), ...ids)
    .run();
  await clearMediaReferences(env, "comment", ids);
  await Promise.all(ids.map((id) => deleteNotification(env, `reply:${id}`)));
  return ids.length;
}
