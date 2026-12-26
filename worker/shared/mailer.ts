import { escapeHtml } from "../../shared/rich-text";
import { HttpError } from "./http";
import type { Env, MailPayload } from "./platform";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const DEFAULT_FROM = "FuckXter <noreply@867678.xyz>";

export function isMailConfigured(env: Env): boolean {
  return Boolean(
    env.MAIL_SENDER ||
    env.RESEND_API_KEY?.trim() ||
    env.FUCKXTER_DEV === "true",
  );
}

export async function sendMail(env: Env, payload: MailPayload): Promise<void> {
  if (env.MAIL_SENDER) {
    await env.MAIL_SENDER(payload);
    return;
  }

  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    if (env.FUCKXTER_DEV === "true") {
      console.log(
        `[DEV MAIL] to=${payload.to} subject=${payload.subject}\n${payload.text}`,
      );
      return;
    }
    throw new HttpError(
      503,
      "EMAIL_UNAVAILABLE",
      "邮件服务尚未配置，请联系管理员。",
    );
  }

  const from = env.MAIL_FROM?.trim() || DEFAULT_FROM;
  let response: Response;
  try {
    response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [payload.to],
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("Resend request failed", error);
    throw new HttpError(
      502,
      "EMAIL_SEND_FAILED",
      "验证码邮件发送失败，请稍后重试。",
    );
  }

  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 240);
    } catch {}
    console.error("Resend API error", response.status, detail);
    throw new HttpError(
      502,
      "EMAIL_SEND_FAILED",
      "验证码邮件发送失败，请稍后重试。",
    );
  }
}

export async function sendPasswordResetEmail(
  env: Env,
  input: { to: string; handle: string; code: string; ttlMinutes: number },
): Promise<void> {
  const safeHandle = escapeHtml(input.handle);
  const safeCode = escapeHtml(input.code);
  const subject = `FuckXter 密码重置验证码：${input.code}`;
  const text = [
    `你好 @${input.handle}，`,
    "",
    `你正在重置 FuckXter 账号密码，本次验证码为：${input.code}`,
    `验证码将在 ${input.ttlMinutes} 分钟内有效，且仅可使用一次。`,
    "",
    "如果这不是你的操作，请直接忽略此邮件，你的密码不会被修改。",
  ].join("\n");
  const html = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827;line-height:1.6;">`,
    `<p style="margin:0 0 12px;">你好 <strong>@${safeHandle}</strong>，</p>`,
    `<p style="margin:0 0 16px;">你正在重置 FuckXter 账号密码，请在页面中输入以下 6 位验证码：</p>`,
    `<div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:16px 20px;background:#f3f4f6;border-radius:12px;text-align:center;margin:0 0 16px;">${safeCode}</div>`,
    `<p style="margin:0 0 8px;color:#4b5563;font-size:14px;">验证码将在 ${input.ttlMinutes} 分钟内有效，且仅可使用一次。</p>`,
    `<p style="margin:0;color:#6b7280;font-size:13px;">如果这不是你的操作，请直接忽略此邮件，你的账号密码不会被修改。</p>`,
    `</div>`,
  ].join("");

  await sendMail(env, { to: input.to, subject, text, html });
}
