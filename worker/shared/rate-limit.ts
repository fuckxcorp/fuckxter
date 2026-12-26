import { sha256 } from "./crypto";
import { HttpError } from "./http";
import type { Env, UserRow } from "./platform";

type Limit = [key: string, count: number, seconds: number];
type Action = "publish" | "interact" | "message";
type ReadKind = "search" | "read";

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

async function applyBindingLimit(
  limiter: RateLimit | undefined,
  key: string,
  retryAfter = 60,
): Promise<boolean> {
  if (!limiter) return false;
  let success = true;
  try {
    ({ success } = await limiter.limit({ key }));
  } catch (error) {
    console.error("Rate limiter failed", error);
  }
  if (!success) {
    throw new HttpError(
      429,
      "RATE_LIMITED",
      "操作太频繁，请稍后重试。",
      retryAfter,
    );
  }
  return true;
}

/** 强一致 D1 计数限流：仅用于登录防爆破、注册与账户安全等关键防线。 */
async function checkDbLimits(env: Env, limits: Limit[]): Promise<void> {
  const now = Date.now();
  const keys = await Promise.all(limits.map(([key]) => sha256(key)));
  const rows = await env.DB.prepare(
    `INSERT INTO rate_limits (key, hits, expires_at)
    VALUES ${limits.map(() => "(?, 1, ?)").join(", ")}
    ON CONFLICT(key) DO UPDATE SET
      hits = CASE WHEN expires_at <= ? THEN 1 ELSE hits + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING key, hits, expires_at`,
  )
    .bind(
      ...limits.flatMap(([, , seconds], index) => [
        keys[index],
        now + seconds * 1000,
      ]),
      now,
      now,
    )
    .all<{ key: string; hits: number; expires_at: number }>();
  const counts = new Map(
    limits.map(([, count], index) => [keys[index], count]),
  );
  const denied = (rows.results ?? []).filter(
    (row) => row.hits > (counts.get(row.key) ?? 0),
  );
  if ((rows.results?.length ?? 0) !== limits.length || denied.length) {
    throw new HttpError(
      429,
      "RATE_LIMITED",
      "操作太频繁，请稍后重试。",
      Math.max(
        1,
        ...denied.map((row) => Math.ceil((row.expires_at - now) / 1000)),
      ),
    );
  }
}

export async function rateLimit(
  env: Env,
  key: string,
  limit: number,
  seconds: number,
): Promise<void> {
  await checkDbLimits(env, [[key, limit, seconds]]);
}

export async function limitAction(
  env: Env,
  request: Request,
  user: Pick<UserRow, "id">,
  action: Action,
): Promise<void> {
  const ip = clientIp(request);
  await applyBindingLimit(env.WRITE_LIMITER, `write:${action}:${user.id}`);
  await applyBindingLimit(env.WRITE_LIMITER, `write:ip:${ip}`);
}

export async function limitViews(
  env: Env,
  request: Request,
  user: Pick<UserRow, "id"> | null,
): Promise<void> {
  const ip = clientIp(request);
  await applyBindingLimit(
    env.VIEW_LIMITER,
    user ? `views:user:${user.id}` : `views:ip:${ip}`,
  );
}

export async function limitUpload(
  env: Env,
  request: Request,
  user: Pick<UserRow, "id">,
): Promise<void> {
  if (await applyBindingLimit(env.UPLOAD_LIMITER, `upload:${user.id}`)) return;
  await applyBindingLimit(env.WRITE_LIMITER, `upload:${clientIp(request)}`);
}

export async function limitLogin(
  env: Env,
  request: Request,
  identifier: string,
): Promise<void> {
  const ip = clientIp(request);
  const account = identifier
    .trim()
    .replace(/^@/, "")
    .normalize("NFKC")
    .toLowerCase();
  await checkDbLimits(env, [
    [`auth:source:${ip}`, 60, 600],
    [`auth:account:${account}:${ip}`, 12, 600],
    // 跨 IP 账号级上限，防分布式撞库
    [`auth:account-all:${account}`, 60, 600],
  ]);
}

export async function limitRead(
  env: Env,
  request: Request,
  kind: ReadKind,
): Promise<void> {
  const limiter = kind === "search" ? env.SEARCH_LIMITER : env.READ_LIMITER;
  await applyBindingLimit(limiter, `${kind}:${clientIp(request)}`);
}

export async function cleanSecurityState(env: Env): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM upload_tickets WHERE expires_at <= ?").bind(
      now,
    ),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare(
      "DELETE FROM email_codes WHERE expires_at <= ? OR used_at IS NOT NULL",
    ).bind(now),
    env.DB.prepare(
      "UPDATE users SET pending_totp_secret = NULL, pending_totp_session = NULL, pending_totp_expires = NULL WHERE pending_totp_expires <= ?",
    ).bind(now),
  ]);
}
