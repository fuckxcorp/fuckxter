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

/**
 * 基于 media_references 主键索引的 O(1) 媒体权限校验，不再全表扫描 posts/comments。
 */
export async function canViewMedia(
  env: Env,
  viewerId: string | null,
  mediaId: string,
): Promise<boolean> {
  const avatar = await env.DB.prepare(
    `SELECT 1 AS hit
     FROM media_references mr
     JOIN users u ON u.id = mr.entity_id AND u.deleted_at IS NULL
     WHERE mr.media_id = ? AND mr.entity_type = 'avatar'
     LIMIT 1`,
  )
    .bind(mediaId)
    .first<{ hit: number }>();
  if (avatar) return true;

  const filter = viewerFilter(viewerId);
  const postHit = await env.DB.prepare(
    `SELECT 1 AS hit
     FROM media_references mr
     JOIN posts p ON p.id = mr.entity_id
     JOIN users u ON u.id = p.author_id AND u.deleted_at IS NULL
     WHERE mr.media_id = ?
       AND mr.entity_type = 'post'
       AND p.deleted_at IS NULL
       AND (p.repost_kind IS NULL OR p.repost_kind != 'repost')
       AND ${filter.condition}
     LIMIT 1`,
  )
    .bind(mediaId, ...filter.params)
    .first<{ hit: number }>();
  if (postHit) return true;

  const commentHit = await env.DB.prepare(
    `SELECT 1 AS hit
     FROM media_references mr
     JOIN comments c ON c.id = mr.entity_id AND c.deleted_at IS NULL
     JOIN posts p ON p.id = c.post_id AND p.deleted_at IS NULL
     JOIN users u ON u.id = p.author_id AND u.deleted_at IS NULL
     WHERE mr.media_id = ?
       AND mr.entity_type = 'comment'
       AND ${filter.condition}
     LIMIT 1`,
  )
    .bind(mediaId, ...filter.params)
    .first<{ hit: number }>();
  return Boolean(commentHit);
}
