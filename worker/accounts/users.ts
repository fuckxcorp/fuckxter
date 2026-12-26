import type { UserProfile, UserSummary } from "../../shared/contracts";
import { HttpError } from "../shared/http";
import type { Env } from "../shared/platform";
import { usernameKey } from "./usernames";
import { likePattern, normalizeSearch } from "../shared/search";
import {
  buildAvatarUrl,
  buildHeaderUrl,
  headerExists,
  headerObjectKey,
} from "./avatar";
import {
  enqueueNotification as createNotification,
  enqueueNotificationDelete as deleteNotification,
} from "../shared/jobs";
import {
  cacheProfile,
  clearProfileCache,
  getCachedProfile,
} from "./profile-cache";

interface ProfileRow {
  id: string;
  handle: string;
  name: string;
  verified: number;
  bio: string;
  region: string;
  gender: string;
  birthday: string;
  created_at: string;
  updated_at: string;
  avatar_media_id: string | null;
  avatar_key: string | null;
  deleted_at: string | null;
  post_count: number;
  follower_count: number;
  following_count: number;
  following: number;
  blocked: number;
  dm_policy: string;
  is_self: number;
  follows_viewer: number;
}

interface UserSummaryRow {
  id: string;
  handle: string;
  name: string;
  verified: number;
  bio: string;
  avatar_media_id: string | null;
  avatar_key: string | null;
  updated_at: string;
  created_at: string;
  post_count: number;
  follower_count: number;
  following_count: number;
}

function publicUserSummary(row: UserSummaryRow): UserSummary {
  return {
    id: row.id,
    handle: row.handle,
    name: row.name,
    verified: Boolean(row.verified),
    bio: row.bio,
    createdAt: row.created_at,
    stats: {
      posts: Number(row.post_count),
      followers: Number(row.follower_count),
      following: Number(row.following_count),
    },
    avatarUrl: buildAvatarUrl({
      handle: row.handle,
      avatarKey: row.avatar_key,
      avatarMediaId: row.avatar_media_id,
      updatedAt: row.updated_at,
    }),
  };
}

function canMessageFrom(row: ProfileRow): boolean {
  if (row.is_self || row.blocked || row.deleted_at) return false;
  if (row.dm_policy === "nobody") return false;
  if (row.dm_policy === "mutual") {
    return Boolean(row.following && row.follows_viewer);
  }
  return true;
}

function publicProfile(row: ProfileRow, headerUrl: string | null): UserProfile {
  return {
    id: row.id,
    handle: row.handle,
    name: row.name,
    verified: Boolean(row.verified),
    bio: row.bio,
    region: row.region,
    gender: row.gender,
    birthday: row.birthday,
    createdAt: row.created_at,
    avatarUrl: buildAvatarUrl({
      handle: row.handle,
      avatarKey: row.avatar_key,
      avatarMediaId: row.avatar_media_id,
      updatedAt: row.updated_at,
    }),
    headerUrl,
    stats: {
      posts: Number(row.post_count),
      followers: Number(row.follower_count),
      following: Number(row.following_count),
    },
    viewer: {
      following: Boolean(row.following),
      blocked: Boolean(row.blocked),
      canMessage: canMessageFrom(row),
    },
    deleted: Boolean(row.deleted_at),
  };
}

export async function getUserProfile(
  env: Env,
  viewerId: string | null,
  handle: string,
): Promise<UserProfile | null> {
  if (!viewerId) {
    const cached = await getCachedProfile<UserProfile>(env, handle);
    if (cached) return cached;
  }
  const row = await env.DB.prepare(
    `SELECT
       u.id,
       u.handle,
       u.name,
       u.verified,
       u.bio,
       u.region,
       u.gender,
       u.birthday,
       u.created_at,
       u.avatar_media_id,
       u.avatar_key,
       u.deleted_at,
       u.updated_at,
       (SELECT COUNT(*) FROM posts p
         WHERE p.author_id = u.id AND p.deleted_at IS NULL) AS post_count,
       (SELECT COUNT(*) FROM follows f
         WHERE f.followee_id = u.id) AS follower_count,
       (SELECT COUNT(*) FROM follows f
         WHERE f.follower_id = u.id) AS following_count,
       EXISTS(
         SELECT 1 FROM follows vf
         WHERE vf.follower_id = ? AND vf.followee_id = u.id
       ) AS following,
       EXISTS(
         SELECT 1 FROM blocks vb
         WHERE vb.blocker_id = ? AND vb.blocked_id = u.id
       ) AS blocked,
       u.dm_policy,
       (u.id = ?) AS is_self,
       EXISTS(
         SELECT 1 FROM follows back
         WHERE back.follower_id = u.id AND back.followee_id = ?
       ) AS follows_viewer
     FROM users u
     WHERE u.handle_key = ?
     LIMIT 1`,
  )
    .bind(
      viewerId ?? "",
      viewerId ?? "",
      viewerId ?? "",
      viewerId ?? "",
      usernameKey(handle),
    )
    .first<ProfileRow>();
  if (!row) return null;
  const profile = publicProfile(
    row,
    buildHeaderUrl({
      handle: row.handle,
      updatedAt: row.updated_at,
      exists: await headerExists(env, row.handle),
    }),
  );
  if (!viewerId) await cacheProfile(env, row.handle, profile);
  return profile;
}

export async function searchUsers(
  env: Env,
  query: string,
  limit = 10,
): Promise<UserSummary[]> {
  const value = normalizeSearch(query);
  if (!value) return [];
  const pattern = likePattern(value);
  const result = await env.DB.prepare(
    `SELECT u.id, u.handle, u.name, u.verified, u.bio, u.avatar_media_id,
            u.avatar_key, u.updated_at, u.created_at,
            (SELECT COUNT(*) FROM posts p
              WHERE p.author_id = u.id AND p.deleted_at IS NULL) AS post_count,
            (SELECT COUNT(*) FROM follows f
              WHERE f.followee_id = u.id) AS follower_count,
            (SELECT COUNT(*) FROM follows f
              WHERE f.follower_id = u.id) AS following_count
     FROM users u
     WHERE (u.handle LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')
       AND u.deleted_at IS NULL
     ORDER BY CASE WHEN u.handle_key = ? THEN 0 ELSE 1 END, u.handle_key ASC
     LIMIT ?`,
  )
    .bind(
      pattern,
      pattern,
      usernameKey(value),
      Math.min(Math.max(limit, 1), 20),
    )
    .all<UserSummaryRow>();
  return (result.results ?? []).map(publicUserSummary);
}

export async function getFollowUsers(
  env: Env,
  handle: string,
  kind: "followers" | "following",
): Promise<UserSummary[]> {
  const target = await env.DB.prepare(
    "SELECT id FROM users WHERE handle_key = ? LIMIT 1",
  )
    .bind(usernameKey(handle))
    .first<{ id: string }>();
  if (!target) return [];

  const relation =
    kind === "followers" ? "u.id = f.follower_id" : "u.id = f.followee_id";
  const result = await env.DB.prepare(
    `SELECT u.id, u.handle, u.name, u.verified, u.bio,
            u.avatar_media_id, u.avatar_key, u.updated_at, u.created_at,
            (SELECT COUNT(*) FROM posts p
              WHERE p.author_id = u.id AND p.deleted_at IS NULL) AS post_count,
            (SELECT COUNT(*) FROM follows sf
              WHERE sf.followee_id = u.id) AS follower_count,
            (SELECT COUNT(*) FROM follows sf
              WHERE sf.follower_id = u.id) AS following_count
     FROM follows f
     JOIN users u ON ${relation}
     WHERE ${kind === "followers" ? "f.followee_id" : "f.follower_id"} = ?
       AND u.deleted_at IS NULL
     ORDER BY f.created_at DESC
     LIMIT 100`,
  )
    .bind(target.id)
    .all<UserSummaryRow>();
  return (result.results ?? []).map(publicUserSummary);
}

export async function setFollow(
  env: Env,
  follower: { id: string; handle: string },
  handle: string,
  active: boolean,
) {
  const target = await env.DB.prepare(
    "SELECT id, handle FROM users WHERE handle_key = ? AND deleted_at IS NULL",
  )
    .bind(usernameKey(handle))
    .first<{ id: string; handle: string }>();
  if (!target) throw new HttpError(404, "USER_NOT_FOUND", "用户不存在。");
  if (target.id === follower.id) {
    throw new HttpError(400, "CANNOT_FOLLOW_SELF", "不能关注自己。");
  }
  if (await isBlockedBetween(env, follower.id, target.id)) {
    throw new HttpError(403, "BLOCKED", "你们之间存在拉黑关系。");
  }

  const eventKey = `follow:${follower.id}:${target.id}`;
  if (active) {
    await env.DB.prepare(
      `INSERT INTO follows (follower_id, followee_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(follower_id, followee_id) DO NOTHING`,
    )
      .bind(follower.id, target.id, new Date().toISOString())
      .run();
    await createNotification(env, {
      recipientId: target.id,
      actorId: follower.id,
      type: "follow",
      eventKey,
    });
  } else {
    await env.DB.prepare(
      "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?",
    )
      .bind(follower.id, target.id)
      .run();
    await deleteNotification(env, eventKey);
  }

  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM follows WHERE followee_id = ?",
  )
    .bind(target.id)
    .first<{ count: number }>();
  await clearProfileCache(env, follower.handle, target.handle);
  return {
    handle: target.handle,
    following: active,
    followers: Number(count?.count ?? 0),
  };
}

export async function isBlockedBetween(
  env: Env,
  a: string,
  b: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS hit FROM blocks
     WHERE (blocker_id = ? AND blocked_id = ?)
        OR (blocker_id = ? AND blocked_id = ?)
     LIMIT 1`,
  )
    .bind(a, b, b, a)
    .first<{ hit: number }>();
  return Boolean(row);
}

export async function setBlock(
  env: Env,
  blocker: { id: string; handle: string },
  handle: string,
  active: boolean,
) {
  const target = await env.DB.prepare(
    "SELECT id, handle FROM users WHERE handle_key = ?",
  )
    .bind(usernameKey(handle))
    .first<{ id: string; handle: string }>();
  if (!target) throw new HttpError(404, "USER_NOT_FOUND", "用户不存在。");
  if (target.id === blocker.id) {
    throw new HttpError(400, "CANNOT_BLOCK_SELF", "不能拉黑自己。");
  }

  if (active) {
    await env.DB.prepare(
      `INSERT INTO blocks (blocker_id, blocked_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(blocker_id, blocked_id) DO NOTHING`,
    )
      .bind(blocker.id, target.id, new Date().toISOString())
      .run();
    await env.DB.prepare(
      `DELETE FROM follows
       WHERE (follower_id = ? AND followee_id = ?)
          OR (follower_id = ? AND followee_id = ?)`,
    )
      .bind(blocker.id, target.id, target.id, blocker.id)
      .run();
    await deleteNotification(env, `follow:${blocker.id}:${target.id}`);
    await deleteNotification(env, `follow:${target.id}:${blocker.id}`);
  } else {
    await env.DB.prepare(
      "DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?",
    )
      .bind(blocker.id, target.id)
      .run();
  }

  await clearProfileCache(env, blocker.handle, target.handle);
  return { handle: target.handle, blocked: active };
}

export async function clearAvatar(
  env: Env,
  user: { id: string; handle: string },
) {
  const current = await env.DB.prepare(
    "SELECT avatar_key FROM users WHERE id = ?",
  )
    .bind(user.id)
    .first<{ avatar_key: string | null }>();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE users
       SET avatar_media_id = NULL, avatar_key = NULL, updated_at = ?
       WHERE id = ?`,
    ).bind(new Date().toISOString(), user.id),
    env.DB.prepare(
      "DELETE FROM media_references WHERE entity_type = 'avatar' AND entity_id = ?",
    ).bind(user.id),
  ]);
  if (current?.avatar_key) await env.MEDIA_CACHE.delete(current.avatar_key);
  await clearProfileCache(env, user.handle);
}

export async function clearHeader(
  env: Env,
  user: { id: string; handle: string },
) {
  await env.MEDIA_CACHE.delete(headerObjectKey(user.handle));
  await env.DB.prepare("UPDATE users SET updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), user.id)
    .run();
  await clearProfileCache(env, user.handle);
}
