import type { Env } from "../shared/platform";
import { viewerFilter } from "./queries";

export type MediaEntityType = "post" | "comment" | "avatar";

export async function syncMediaReferences(
  env: Env,
  entityType: MediaEntityType,
  entityId: string,
  mediaIds: string[],
): Promise<void> {
  const unique = [...new Set(mediaIds.filter(Boolean))];
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      "DELETE FROM media_references WHERE entity_type = ? AND entity_id = ?",
    ).bind(entityType, entityId),
    ...unique.map((mediaId) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO media_references (media_id, entity_type, entity_id)
         VALUES (?, ?, ?)`,
      ).bind(mediaId, entityType, entityId),
    ),
  ];
  await env.DB.batch(statements);
}

export async function clearMediaReferences(
  env: Env,
  entityType: MediaEntityType,
  entityIds: string[],
): Promise<void> {
  const unique = [...new Set(entityIds.filter(Boolean))];
  if (!unique.length) return;
  await env.DB.prepare(
    `DELETE FROM media_references
     WHERE entity_type = ?
       AND entity_id IN (${unique.map(() => "?").join(", ")})`,
  )
    .bind(entityType, ...unique)
    .run();
}

function mediaAccessSql(viewerId: string | null): {
  sql: string;
  params: (mediaId: string) => string[];
} {
  const filter = viewerFilter(viewerId);
  return {
    sql: `(
      EXISTS (
        SELECT 1
        FROM media_references mr
        JOIN users u ON u.id = mr.entity_id AND u.deleted_at IS NULL
        WHERE mr.media_id = ? AND mr.entity_type = 'avatar'
      )
      OR EXISTS (
        SELECT 1
        FROM media_references mr
        JOIN posts p ON p.id = mr.entity_id
        JOIN users u ON u.id = p.author_id AND u.deleted_at IS NULL
        WHERE mr.media_id = ?
          AND mr.entity_type = 'post'
          AND p.deleted_at IS NULL
          AND (p.repost_kind IS NULL OR p.repost_kind != 'repost')
          AND ${filter.condition}
      )
      OR EXISTS (
        SELECT 1
        FROM media_references mr
        JOIN comments c ON c.id = mr.entity_id AND c.deleted_at IS NULL
        JOIN posts p ON p.id = c.post_id AND p.deleted_at IS NULL
        JOIN users u ON u.id = p.author_id AND u.deleted_at IS NULL
        WHERE mr.media_id = ?
          AND mr.entity_type = 'comment'
          AND ${filter.condition}
      )
    )`,
    params: (mediaId: string) => [
      mediaId,
      mediaId,
      ...filter.params,
      mediaId,
      ...filter.params,
    ],
  };
}

/**
 * 基于 media_references 主键索引的 O(1) 媒体权限校验，单次 SQL 完成 avatar/post/comment 三路校验。
 */
export async function canViewMedia(
  env: Env,
  viewerId: string | null,
  mediaId: string,
): Promise<boolean> {
  const check = mediaAccessSql(viewerId);
  const row = await env.DB.prepare(`SELECT ${check.sql} AS allowed`)
    .bind(...check.params(mediaId))
    .first<{ allowed: number }>();
  return Boolean(row?.allowed);
}

/**
 * 单次 SQL 同时评估公开可见性与当前登录态可见性，避免每张图重复发 5~7 次 D1 查询。
 */
export function buildMediaAccessStatement(
  env: Env,
  viewerId: string | null,
  mediaId: string,
): D1PreparedStatement {
  const publicCheck = mediaAccessSql(null);
  if (viewerId === null) {
    return env.DB.prepare(
      `SELECT ${publicCheck.sql} AS is_public, 0 AS viewer_allowed`,
    ).bind(...publicCheck.params(mediaId));
  }
  const viewerCheck = mediaAccessSql(viewerId);
  return env.DB.prepare(
    `SELECT ${publicCheck.sql} AS is_public, ${viewerCheck.sql} AS viewer_allowed`,
  ).bind(...publicCheck.params(mediaId), ...viewerCheck.params(mediaId));
}
