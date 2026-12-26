import type {
  FeedPage,
  FeedTab,
  Post,
  UserPostPage,
} from "../../shared/contracts";
import { decodeCursor, encodeCursor } from "../shared/cursor";
import type { Env, PostRow } from "../shared/platform";
import { usernameKey } from "../accounts/usernames";
import {
  allPosts,
  postSelect,
  serializePosts,
  viewerFilter,
  viewerSelectParams,
} from "./queries";

export type TimelineTab = FeedTab;

export function timelineTab(value: string | null): TimelineTab {
  if (value === "latest" || value === "following") return value;
  return "foryou";
}

const FORYOU_WINDOW_DAYS = 7;

function foryouCutoff(now = Date.now()): string {
  const hour = 3600_000;
  return new Date(
    Math.floor(now / hour) * hour - FORYOU_WINDOW_DAYS * 24 * hour,
  ).toISOString();
}

export async function getTimeline(
  env: Env,
  viewerId: string | null,
  tab: string,
  cursor: string | null,
  limitValue: string | null,
  now = Date.now(),
): Promise<FeedPage> {
  const filter = viewerFilter(viewerId);
  const limit = Math.min(Math.max(Number(limitValue ?? 10) || 10, 1), 30);
  const resolved = timelineTab(tab);
  const baseConditions = ["p.deleted_at IS NULL", filter.condition];
  const baseParams: unknown[] = [
    ...viewerSelectParams(viewerId),
    ...filter.params,
  ];

  if (resolved === "following") {
    if (!viewerId) {
      return { tab: "following", posts: [], nextCursor: null };
    }
    baseConditions.push(
      "EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.followee_id = p.author_id)",
    );
    baseParams.push(viewerId);
  }

  const page = (
    conditions: string[],
    params: unknown[],
    order: string,
    count: number,
  ) =>
    allPosts<PostRow>(
      env.DB.prepare(
        `${postSelect(viewerId)}
         WHERE ${[...baseConditions, ...conditions].join(" AND ")}
         ORDER BY ${order}
         LIMIT ?`,
      ).bind(...baseParams, ...params, count),
    );
  const BY_TIME = "p.created_at DESC, p.id DESC";
  const BY_LIKES = `p.like_count DESC, ${BY_TIME}`;
  const olderThan = (createdAt: string, id: string) => ({
    conditions: ["(p.created_at < ? OR (p.created_at = ? AND p.id < ?))"],
    params: [createdAt, createdAt, id],
  });

  const parts = cursor ? decodeCursor(cursor, 2, 4) : null;
  let rows: PostRow[];
  let cutoff: string | null = null;

  if (resolved !== "foryou" || (parts && parts.length !== 4)) {
    const after = parts
      ? olderThan(parts[parts.length - 2], parts[parts.length - 1])
      : { conditions: [], params: [] };
    rows = await page(after.conditions, after.params, BY_TIME, limit + 1);
  } else {
    cutoff = parts ? parts[0] : foryouCutoff(now);
    const conditions = ["p.created_at >= ?"];
    const params: unknown[] = [cutoff];
    if (parts) {
      const [, likes, createdAt, id] = parts;
      conditions.push(
        `(p.like_count < ?
          OR (p.like_count = ?
            AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))))`,
      );
      params.push(Number(likes), Number(likes), createdAt, createdAt, id);
    }
    rows = await page(conditions, params, BY_LIKES, limit + 1);
    if (rows.length <= limit) {
      const older = await page(
        ["p.created_at < ?"],
        [cutoff],
        BY_TIME,
        limit + 1 - rows.length,
      );
      rows = [...rows, ...older];
    }
  }

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.at(-1);
  const lastIsRecent = Boolean(cutoff && last && last.created_at >= cutoff);

  return {
    tab: resolved,
    posts: await serializePosts(env, pageRows, viewerId),
    nextCursor:
      hasMore && last
        ? lastIsRecent
          ? encodeCursor(
              cutoff!,
              String(last.like_count ?? 0),
              last.created_at,
              last.id,
            )
          : encodeCursor(last.created_at, last.id)
        : null,
  };
}

export async function getPostsByUserPage(
  env: Env,
  viewerId: string | null,
  handle: string,
  cursorValue: string | null = null,
  limitValue: string | null = null,
): Promise<UserPostPage> {
  const filter = viewerFilter(viewerId);
  const limit = Math.min(Math.max(Number(limitValue ?? 12) || 12, 1), 30);
  const params: unknown[] = [
    ...viewerSelectParams(viewerId),
    usernameKey(handle),
    ...filter.params,
  ];
  const cursor = cursorValue ? decodeCursor(cursorValue, 2, 2) : null;
  const pageCondition = cursor
    ? "AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))"
    : "";
  if (cursor) params.push(cursor[0], cursor[0], cursor[1]);
  params.push(limit + 1);
  const rows = await allPosts<PostRow>(
    env.DB.prepare(
      `${postSelect(viewerId)}
       WHERE u.handle_key = ? AND p.deleted_at IS NULL
         AND ${filter.condition}
         ${pageCondition}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT ?`,
    ).bind(...params),
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.at(-1);
  return {
    posts: await serializePosts(env, pageRows, viewerId),
    nextCursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
  };
}

export async function getSavedPosts(env: Env, userId: string): Promise<Post[]> {
  const filter = viewerFilter(userId);
  const rows = await allPosts<PostRow>(
    env.DB.prepare(
      `${postSelect(userId)}
       JOIN bookmarks saved ON saved.post_id = p.id
       WHERE saved.user_id = ? AND p.deleted_at IS NULL
         AND ${filter.condition}
       ORDER BY saved.created_at DESC
       LIMIT 200`,
    ).bind(...viewerSelectParams(userId), userId, ...filter.params),
  );
  return serializePosts(env, rows, userId);
}
