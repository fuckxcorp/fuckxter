import type { Job } from "./jobs";

/**
 * 绑定类型由 `pnpm types` 根据 wrangler.toml 生成（worker/worker-configuration.d.ts）。
 * 这里补上可选绑定、队列消息形状以及本地开发变量。
 */
type GeneratedEnv = Omit<
  Cloudflare.Env,
  | "ASSETS"
  | "JOBS"
  | "READ_LIMITER"
  | "SEARCH_LIMITER"
  | "WRITE_LIMITER"
  | "VIEW_LIMITER"
  | "UPLOAD_LIMITER"
  | "FUCKXTER_ORIGINS"
  | "FUCKXTER_API_ORIGIN"
  | "MAIL_FROM"
>;

export interface MailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Env extends GeneratedEnv {
  ASSETS?: Fetcher;
  JOBS: Queue<Job>;
  READ_LIMITER?: RateLimit;
  SEARCH_LIMITER?: RateLimit;
  WRITE_LIMITER?: RateLimit;
  VIEW_LIMITER?: RateLimit;
  UPLOAD_LIMITER?: RateLimit;
  FUCKXTER_ORIGINS: string;
  FUCKXTER_API_ORIGIN?: string;
  MAIL_FROM?: string;
  RESEND_API_KEY?: string;
  /** 仅测试注入用：拦截发信而不请求外部 Resend API。 */
  MAIL_SENDER?: (payload: MailPayload) => Promise<void>;
  FUCKXTER_DEV?: string;
  FUCKXTER_DEV_ASSET_ORIGIN?: string;
  /** 可选：加密 TOTP 与 S3 密钥的主密钥。不配则使用 D1 中自动生成的密钥。 */
  FUCKXTER_SECRET?: string;
}

export function resolveApiOrigin(env: Env, url?: URL): string {
  const configured = env.FUCKXTER_API_ORIGIN?.trim().replace(/\/+$/, "");
  if (configured) {
    if (
      url &&
      (url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname.endsWith(".localhost"))
    ) {
      return url.origin;
    }
    return configured;
  }
  return url ? url.origin : "";
}

export interface UserRow {
  id: string;
  handle: string;
  handle_key: string;
  email: string;
  password_hash: string;
  password_salt: string;
  name: string;
  verified: number;
  bio: string;
  region: string;
  gender: string;
  birthday: string;
  avatar_media_id: string | null;
  avatar_key: string | null;
  dm_policy: string;
  totp_secret: string | null;
  pending_totp_secret: string | null;
  pending_totp_session: string | null;
  pending_totp_expires: number | null;
  two_factor_enabled: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionUserRow extends UserRow {
  session_id: string;
  recovery_code_count?: number;
}

export interface PostRow {
  source_post_id: string | null;
  repost_kind: "repost" | "quote" | null;
  id: string;
  slug: string;
  text: string;
  media_json: string | null;
  created_at: string;
  visibility?: string;
  author_id: string;
  author_handle: string;
  author_name: string;
  author_verified: number;
  author_avatar_media_id: string | null;
  author_avatar_key: string | null;
  author_updated_at: string;
  reply_count: number;
  repost_count: number;
  like_count: number;
  view_count: number;
  liked: number;
  reposted: number;
  saved: number;
  author_following: number;
}

export interface MediaRow {
  id: string;
  owner_id: string;
  storage_config_id: string | null;
  object_key: string;
  original_name: string;
  content_type: string;
  sha256: string;
  byte_size: number;
  status: string;
  created_at: string;
  updated_at: string;
}
