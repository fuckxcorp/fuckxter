import type { DmPolicy } from "../../shared/contracts";
import { isValidBirthday, isValidEmail } from "../../shared/validation";
import { rateLimit } from "../shared/rate-limit";
import { HttpError } from "../shared/http";
import {
  createPasswordHash,
  decryptSecret,
  encryptSecret,
  randomBytes,
  randomID,
  verifyPassword,
} from "../shared/crypto";
import type { Env, UserRow } from "../shared/platform";
import { moveAvatar, moveHeader } from "../media/upload";
import { headerObjectKey } from "./avatar";
import { accountFromRow } from "./security";
import {
  consumeRecoveryCode,
  generateTotpSecret,
  randomRecoveryCode,
  recoveryCodeHash,
  verifyTotp,
} from "./two-factor";
import { usernameKey, validateUsername } from "./usernames";
import { clearProfileCache } from "./profile-cache";

const RESERVED_HANDLES = new Set([
  "user",
  "post",
  "settings",
  "api",
  "assets",
  "dm",
  "notifications",
]);
const DELETION_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

function validateNewPassword(password: string): void {
  if (typeof password !== "string") {
    throw new HttpError(400, "INVALID_PASSWORD", "密码格式无效。");
  }
  if (password.length > 256 || [...password].length > 128) {
    throw new HttpError(400, "PASSWORD_TOO_LONG", "密码不能超过 128 个字符。");
  }
  if ([...password].length < 8) {
    throw new HttpError(400, "PASSWORD_TOO_SHORT", "新密码至少需要 8 个字符。");
  }
}

function validateBirthday(value: string): string {
  const birthday = value.trim();
  if (!isValidBirthday(birthday)) {
    throw new HttpError(
      400,
      "INVALID_BIRTHDAY",
      "生日必须在 1700-01-01 到今天之间。",
    );
  }
  return birthday;
}

const HANDLE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const HANDLE_LENGTH = 10;

function randomHandle(): string {
  return [...randomBytes(HANDLE_LENGTH)]
    .map((byte) => HANDLE_ALPHABET[byte % HANDLE_ALPHABET.length])
    .join("");
}

async function uniqueHandle(env: Env): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const handle = randomHandle();
    if (RESERVED_HANDLES.has(handle)) continue;
    const taken = await env.DB.prepare(
      "SELECT id FROM users WHERE handle_key = ? LIMIT 1",
    )
      .bind(handle)
      .first<{ id: string }>();
    if (!taken) return handle;
  }
  return randomHandle();
}

async function findUserByIdentifier(
  env: Env,
  identifier: string,
): Promise<UserRow | null> {
  const handleKey = identifier.includes("@") ? "" : usernameKey(identifier);
  return env.DB.prepare(
    "SELECT * FROM users WHERE email = ? COLLATE NOCASE OR handle_key = ? LIMIT 1",
  )
    .bind(identifier, handleKey)
    .first<UserRow>();
}

async function getAccount(env: Env, userId: string) {
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
  if (!row) throw new HttpError(404, "USER_NOT_FOUND", "用户不存在。");
  return accountFromRow(env, row);
}

export async function loginOrRegister(
  env: Env,
  identifierValue: string,
  password: string,
  code?: string,
  recoveryCode?: string,
  source = "unknown",
) {
  if (typeof password !== "string") {
    throw new HttpError(400, "INVALID_PASSWORD", "密码格式无效。");
  }
  const identifier = identifierValue.trim().replace(/^@/, "").normalize("NFKC");
  if (!identifier) throw new HttpError(400, "EMAIL_REQUIRED", "请填写邮箱。");
  const recovery = recoveryCode?.trim() ?? "";
  if (!password && !recovery) {
    throw new HttpError(400, "PASSWORD_REQUIRED", "请填写密码。");
  }
  const isEmail = identifier.includes("@");
  if (isEmail && !isValidEmail(identifier)) {
    throw new HttpError(400, "INVALID_EMAIL", "邮箱地址无效。");
  }

  let user = await findUserByIdentifier(env, identifier);
  if (user) {
    if (recovery) {
      if (!(await consumeRecoveryCode(env, user.id, recovery))) {
        throw new HttpError(
          401,
          "INVALID_RECOVERY_CODE",
          "恢复码无效或已被使用。",
        );
      }
    } else if (!(await verifyPassword(password, user))) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "邮箱或密码错误。");
    }
    let restored = false;
    if (user.deleted_at) {
      if (Date.now() - Date.parse(user.deleted_at) > DELETION_GRACE_MS) {
        await purgeUser(env, user);
        user = null;
      } else {
        await env.DB.prepare(
          "UPDATE users SET deleted_at = NULL, updated_at = ? WHERE id = ?",
        )
          .bind(new Date().toISOString(), user.id)
          .run();
        user = { ...user, deleted_at: null };
        restored = true;
      }
    }
    if (user) {
      if (!recovery && user.two_factor_enabled) {
        if (!code?.trim()) {
          throw new HttpError(428, "TWO_FACTOR_REQUIRED", "请输入动态验证码。");
        }
        const secret = await decryptSecret(
          user.totp_secret ?? "",
          env,
          `user:${user.id}:totp`,
        );
        if (!(await verifyTotp(secret, code.trim()))) {
          throw new HttpError(401, "INVALID_TOTP", "动态验证码不正确。");
        }
      }
      return {
        userId: user.id,
        account: await getAccount(env, user.id),
        restored,
      };
    }
  }

  if (recovery) {
    throw new HttpError(401, "INVALID_RECOVERY_CODE", "恢复码无效或已被使用。");
  }
  if (!isEmail) {
    throw new HttpError(400, "INVALID_EMAIL", "注册需要填写有效的邮箱地址。");
  }

  validateNewPassword(password);
  await rateLimit(env, `register:${source}`, 10, 3600);
  const email = identifier;
  const now = new Date().toISOString();
  const passwordValue = await createPasswordHash(password);
  let createdId: string | null = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = randomID();
    const handle = await uniqueHandle(env);
    const handleKey = usernameKey(handle);
    const name = `user-${handle}`;
    try {
      await env.DB.prepare(
        `INSERT INTO users (
           id, handle, handle_key, email, password_hash, password_salt, name, verified,
           bio, region, gender, birthday, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', '', '', '', ?, ?)`,
      )
        .bind(
          id,
          handle,
          handleKey,
          email,
          passwordValue.hash,
          passwordValue.salt,
          name,
          now,
          now,
        )
        .run();
      createdId = id;
      break;
    } catch {
      const existing = await findUserByIdentifier(env, email);
      if (existing) {
        if (!(await verifyPassword(password, existing))) {
          throw new HttpError(
            409,
            "IDENTIFIER_EXISTS",
            "邮箱或用户名已被使用。",
          );
        }
        return loginOrRegister(
          env,
          identifier,
          password,
          code,
          recoveryCode,
          source,
        );
      }
    }
  }
  if (!createdId) {
    throw new HttpError(409, "IDENTIFIER_EXISTS", "邮箱或用户名已被使用。");
  }
  return {
    userId: createdId,
    account: await getAccount(env, createdId),
    created: true,
  };
}

export const DM_POLICIES = ["everyone", "mutual", "nobody"] as const;

export function normalizeDmPolicy(value: unknown): DmPolicy | null {
  return typeof value === "string" &&
    (DM_POLICIES as readonly string[]).includes(value)
    ? (value as DmPolicy)
    : null;
}

export async function updateDmPolicy(
  env: Env,
  userId: string,
  value: unknown,
): Promise<void> {
  const policy = normalizeDmPolicy(value);
  if (!policy) {
    throw new HttpError(400, "INVALID_DM_POLICY", "私信权限取值无效。");
  }
  await env.DB.prepare(
    "UPDATE users SET dm_policy = ?, updated_at = ? WHERE id = ?",
  )
    .bind(policy, new Date().toISOString(), userId)
    .run();
}

/**
 * 局部更新个人资料：未传入的字段保持原值，改 handle 仅更新 users 单行。
 */
export async function updateProfile(
  env: Env,
  userId: string,
  input: {
    name?: string;
    bio?: string;
    region?: string;
    gender?: string;
    birthday?: string;
    handle?: string;
  },
) {
  const current = await env.DB.prepare(
    "SELECT handle, handle_key, name, bio, region, gender, birthday FROM users WHERE id = ?",
  )
    .bind(userId)
    .first<{
      handle: string;
      handle_key: string;
      name: string;
      bio: string;
      region: string;
      gender: string;
      birthday: string;
    }>();
  if (!current) {
    throw new HttpError(401, "UNAUTHORIZED", "请先登录。");
  }

  const username =
    input.handle !== undefined
      ? validateUsername(input.handle)
      : { handle: current.handle, handleKey: current.handle_key };

  if (RESERVED_HANDLES.has(username.handleKey)) {
    throw new HttpError(409, "USERNAME_TAKEN", "用户名已被使用。");
  }

  const birthday =
    input.birthday !== undefined
      ? validateBirthday(input.birthday)
      : current.birthday;

  if (username.handleKey !== current.handle_key) {
    const existing = await env.DB.prepare(
      "SELECT id FROM users WHERE handle_key = ? LIMIT 1",
    )
      .bind(username.handleKey)
      .first<{ id: string }>();
    if (existing && existing.id !== userId) {
      throw new HttpError(409, "USERNAME_TAKEN", "用户名已被使用。");
    }
  }

  const nextName =
    input.name !== undefined ? input.name.trim() || "User" : current.name;
  const nextBio = input.bio !== undefined ? input.bio : current.bio;
  const nextRegion =
    input.region !== undefined ? input.region.trim() : current.region;
  const nextGender =
    input.gender !== undefined ? input.gender.trim() : current.gender;

  const now = new Date().toISOString();
  try {
    await env.DB.prepare(
      `UPDATE users
       SET handle = ?, handle_key = ?, name = ?, bio = ?, region = ?, gender = ?,
           birthday = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        username.handle,
        username.handleKey,
        nextName,
        nextBio,
        nextRegion,
        nextGender,
        birthday,
        now,
        userId,
      )
      .run();
  } catch {
    throw new HttpError(409, "USERNAME_TAKEN", "用户名已被使用。");
  }

  if (username.handle !== current.handle) {
    await Promise.all([
      moveAvatar(env, userId, username.handle),
      moveHeader(env, current.handle, username.handle),
    ]);
  }
  await clearProfileCache(env, current.handle, username.handle);
  return getAccount(env, userId);
}

export async function changeEmail(
  env: Env,
  userId: string,
  emailValue: string,
  password: string,
) {
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
  if (!user) throw new HttpError(401, "UNAUTHORIZED", "请先登录。");
  if (!(await verifyPassword(password, user))) {
    throw new HttpError(403, "INVALID_PASSWORD", "当前密码不正确。");
  }
  const email = emailValue.trim().toLowerCase();
  if (!isValidEmail(email)) {
    throw new HttpError(400, "INVALID_EMAIL", "邮箱地址无效。");
  }
  try {
    await env.DB.prepare(
      "UPDATE users SET email = ?, updated_at = ? WHERE id = ?",
    )
      .bind(email, new Date().toISOString(), userId)
      .run();
  } catch {
    throw new HttpError(409, "EMAIL_EXISTS", "该邮箱已被使用。");
  }
  return getAccount(env, userId);
}

export async function changePassword(
  env: Env,
  userId: string,
  current: string,
  next: string,
): Promise<void> {
  validateNewPassword(next);
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
  if (!user) throw new HttpError(401, "UNAUTHORIZED", "请先登录。");
  if (!(await verifyPassword(current, user))) {
    throw new HttpError(403, "INVALID_PASSWORD", "当前密码不正确。");
  }
  const passwordValue = await createPasswordHash(next);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE users SET password_hash = ?, password_salt = ?,
      pending_totp_secret = NULL, pending_totp_session = NULL, pending_totp_expires = NULL,
      updated_at = ? WHERE id = ?`,
    ).bind(
      passwordValue.hash,
      passwordValue.salt,
      new Date().toISOString(),
      userId,
    ),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
  ]);
}

export interface SecurityProof {
  password?: string;
  code?: string;
  recoveryCode?: string;
}

async function verifySecurityProof(
  env: Env,
  user: UserRow,
  proof: SecurityProof,
): Promise<void> {
  if (!(await verifyPassword(proof.password ?? "", user))) {
    throw new HttpError(403, "INVALID_PASSWORD", "当前密码不正确。");
  }
  if (!user.two_factor_enabled) return;
  if (proof.recoveryCode) {
    if (await consumeRecoveryCode(env, user.id, proof.recoveryCode)) return;
  } else if (user.totp_secret) {
    const secret = await decryptSecret(
      user.totp_secret,
      env,
      `user:${user.id}:totp`,
    );
    if (await verifyTotp(secret, proof.code?.trim() ?? "")) return;
  }
  throw new HttpError(403, "INVALID_TOTP", "动态验证码不正确。");
}

export async function beginTwoFactor(
  env: Env,
  userId: string,
  sessionId: string,
  proof: SecurityProof,
) {
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
  if (!user) throw new HttpError(401, "UNAUTHORIZED", "请先登录。");
  await verifySecurityProof(env, user, proof);
  const secret = generateTotpSecret();
  await env.DB.prepare(
    `UPDATE users
    SET pending_totp_secret = ?, pending_totp_session = ?, pending_totp_expires = ?
    WHERE id = ?`,
  )
    .bind(
      await encryptSecret(secret, env, `user:${user.id}:totp`),
      sessionId,
      Date.now() + 600_000,
      userId,
    )
    .run();
  return { secret };
}

export async function confirmTwoFactor(
  env: Env,
  userId: string,
  sessionId: string,
  code: string,
) {
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
  if (
    !user?.pending_totp_secret ||
    user.pending_totp_session !== sessionId ||
    (user.pending_totp_expires ?? 0) <= Date.now()
  ) {
    throw new HttpError(400, "TOTP_NOT_STARTED", "请先开始动态验证码设置。");
  }
  const secret = await decryptSecret(
    user.pending_totp_secret,
    env,
    `user:${user.id}:totp`,
  );
  if (!(await verifyTotp(secret, code.trim()))) {
    throw new HttpError(400, "INVALID_TOTP", "动态验证码不正确。");
  }
  const updated = await env.DB.prepare(
    `UPDATE users SET totp_secret = pending_totp_secret,
    two_factor_enabled = 1, pending_totp_secret = NULL, pending_totp_session = NULL,
    pending_totp_expires = NULL, updated_at = ?
    WHERE id = ? AND pending_totp_secret = ? AND pending_totp_session = ? AND pending_totp_expires > ?`,
  )
    .bind(
      new Date().toISOString(),
      userId,
      user.pending_totp_secret,
      sessionId,
      Date.now(),
    )
    .run();
  if (!updated.meta?.changes) {
    throw new HttpError(409, "TOTP_NOT_STARTED", "请先开始动态验证码设置。");
  }
  return { account: await getAccount(env, userId) };
}

export async function replaceRecoveryCodes(
  env: Env,
  userId: string,
  proof: SecurityProof,
) {
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
  if (!user?.two_factor_enabled) {
    throw new HttpError(400, "TOTP_REQUIRED", "请先启用双重验证。");
  }
  await verifySecurityProof(env, user, proof);
  const codes = Array.from({ length: 8 }, randomRecoveryCode);
  const now = new Date().toISOString();
  const hashes = await Promise.all(
    codes.map((code) => recoveryCodeHash(env, userId, code)),
  );
  await env.DB.batch([
    env.DB.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
    ...codes.map((_, index) =>
      env.DB.prepare(
        `INSERT INTO recovery_codes (id, user_id, code_hash, created_at)
           VALUES (?, ?, ?, ?)`,
      ).bind(randomID(), userId, hashes[index], now),
    ),
  ]);
  return { codes, recoveryCodeCount: codes.length };
}

export async function requestAccountDeletion(
  env: Env,
  userId: string,
): Promise<void> {
  const now = new Date().toISOString();
  const user = await env.DB.prepare("SELECT handle FROM users WHERE id = ?")
    .bind(userId)
    .first<{ handle: string }>();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET deleted_at = ?, updated_at = ? WHERE id = ?",
    ).bind(now, now, userId),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
  ]);
  if (user) await clearProfileCache(env, user.handle);
}

async function purgeUser(
  env: Env,
  user: Pick<UserRow, "id" | "handle">,
): Promise<void> {
  await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
  await Promise.all([
    env.MEDIA_CACHE.delete(`avatars/${user.handle}.avif`),
    env.MEDIA_CACHE.delete(headerObjectKey(user.handle)),
  ]);
}

export async function purgeDeletedAccounts(env: Env): Promise<number> {
  const cutoff = new Date(Date.now() - DELETION_GRACE_MS).toISOString();
  const rows = await env.DB.prepare(
    "SELECT id, handle FROM users WHERE deleted_at IS NOT NULL AND deleted_at < ?",
  )
    .bind(cutoff)
    .all<{ id: string; handle: string }>();
  const pending = rows.results ?? [];
  for (const user of pending) await purgeUser(env, user);
  return pending.length;
}
