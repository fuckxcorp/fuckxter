import { isValidEmail } from "../../shared/validation";
import {
  createPasswordHash,
  hmacSha256,
  hmacSha256All,
  KEY_PURPOSE_EMAIL_CODE,
  randomBytes,
  randomID,
  timingSafeEqual,
} from "../shared/crypto";
import { HttpError } from "../shared/http";
import { isMailConfigured, sendPasswordResetEmail } from "../shared/mailer";
import type { Env } from "../shared/platform";
import { rateLimit } from "../shared/rate-limit";

const PURPOSE = "password_reset";
const CODE_TTL_MINUTES = 10;
const CODE_TTL_MS = CODE_TTL_MINUTES * 60 * 1000;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;

function generateSixDigitCode(): string {
  const digits: string[] = [];
  while (digits.length < 6) {
    for (const byte of randomBytes(12)) {
      if (byte >= 250) continue; // 拒绝采样避免 0-5 偏置
      digits.push(String(byte % 10));
      if (digits.length === 6) break;
    }
  }
  return digits.join("");
}

function normalizeEmail(value: string): string {
  const email = value.trim().normalize("NFKC").toLowerCase();
  if (!email || !isValidEmail(email)) {
    throw new HttpError(400, "INVALID_EMAIL", "请输入有效的邮箱地址。");
  }
  return email;
}

function validateResetPassword(password: string): void {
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

export async function requestPasswordReset(
  env: Env,
  emailValue: string,
  sourceIp: string,
): Promise<{ ok: true; cooldown: number }> {
  if (!isMailConfigured(env)) {
    throw new HttpError(
      503,
      "EMAIL_UNAVAILABLE",
      "邮件服务尚未配置，请联系管理员。",
    );
  }
  const email = normalizeEmail(emailValue);

  await Promise.all([
    rateLimit(env, `reset:cooldown:${email}`, 1, RESEND_COOLDOWN_SECONDS),
    rateLimit(env, `reset:email:${email}`, 5, 3600),
    rateLimit(env, `reset:ip:${sourceIp}`, 15, 3600),
  ]);

  const user = await env.DB.prepare(
    "SELECT id, handle, email FROM users WHERE email = ? COLLATE NOCASE AND deleted_at IS NULL LIMIT 1",
  )
    .bind(email)
    .first<{ id: string; handle: string; email: string }>();

  // 防邮箱枚举：无论账号是否存在都返回相同成功响应
  if (!user) {
    return { ok: true, cooldown: RESEND_COOLDOWN_SECONDS };
  }

  const code = generateSixDigitCode();
  const codeHash = await hmacSha256(
    env,
    KEY_PURPOSE_EMAIL_CODE,
    `${user.id}:${PURPOSE}:${code}`,
  );
  const now = Date.now();
  const id = randomID();

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE email_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL",
    ).bind(now, user.id, PURPOSE),
    env.DB.prepare(
      `INSERT INTO email_codes (id, user_id, purpose, code_hash, attempts, expires_at, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
    ).bind(id, user.id, PURPOSE, codeHash, now + CODE_TTL_MS, now),
  ]);

  await sendPasswordResetEmail(env, {
    to: user.email,
    handle: user.handle,
    code,
    ttlMinutes: CODE_TTL_MINUTES,
  });

  return { ok: true, cooldown: RESEND_COOLDOWN_SECONDS };
}

export async function confirmPasswordReset(
  env: Env,
  input: { email: string; code: string; newPassword: string },
  sourceIp: string,
): Promise<{ ok: true }> {
  const email = normalizeEmail(input.email);
  const code = input.code.trim();
  if (!/^\d{6}$/.test(code)) {
    throw new HttpError(400, "INVALID_RESET_CODE", "验证码无效或已过期。");
  }
  validateResetPassword(input.newPassword);

  await Promise.all([
    rateLimit(env, `reset-verify:ip:${sourceIp}`, 30, 600),
    rateLimit(env, `reset-verify:email:${email}`, 10, 600),
  ]);

  const user = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ? COLLATE NOCASE AND deleted_at IS NULL LIMIT 1",
  )
    .bind(email)
    .first<{ id: string }>();
  if (!user) {
    throw new HttpError(400, "INVALID_RESET_CODE", "验证码无效或已过期。");
  }

  const now = Date.now();
  const record = await env.DB.prepare(
    `SELECT id, code_hash, attempts
     FROM email_codes
     WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC
     LIMIT 1`,
  )
    .bind(user.id, PURPOSE, now)
    .first<{ id: string; code_hash: string; attempts: number }>();

  if (!record || record.attempts >= MAX_CODE_ATTEMPTS) {
    throw new HttpError(400, "INVALID_RESET_CODE", "验证码无效或已过期。");
  }

  const candidates = await hmacSha256All(
    env,
    KEY_PURPOSE_EMAIL_CODE,
    `${user.id}:${PURPOSE}:${code}`,
  );
  const matched = candidates.some((candidate) =>
    timingSafeEqual(candidate, record.code_hash),
  );

  if (!matched) {
    const nextAttempts = record.attempts + 1;
    await env.DB.prepare(
      `UPDATE email_codes
       SET attempts = ?, used_at = CASE WHEN ? >= ? THEN ? ELSE used_at END
       WHERE id = ?`,
    )
      .bind(nextAttempts, nextAttempts, MAX_CODE_ATTEMPTS, now, record.id)
      .run();
    throw new HttpError(400, "INVALID_RESET_CODE", "验证码无效或已过期。");
  }

  const passwordValue = await createPasswordHash(input.newPassword);
  const isoNow = new Date(now).toISOString();

  // 重置密码后立即作废该验证码并踢掉所有旧会话（不自动登录，避免绕过 2FA）
  const consumed = await env.DB.prepare(
    "UPDATE email_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?",
  )
    .bind(now, record.id, now)
    .run();
  if (!Number(consumed.meta?.changes ?? 0)) {
    throw new HttpError(400, "INVALID_RESET_CODE", "验证码无效或已过期。");
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE users
       SET password_hash = ?, password_salt = ?,
           pending_totp_secret = NULL, pending_totp_session = NULL, pending_totp_expires = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).bind(passwordValue.hash, passwordValue.salt, isoNow, user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
  ]);

  return { ok: true };
}
