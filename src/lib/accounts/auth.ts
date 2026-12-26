import { clearAccountDraft } from "../feed/draft";
import { navigate } from "astro:transitions/client";
import { ApiError, apiRequest } from "../core/http";
import type { Account, DmPolicy, FeedUser, S3Config } from "../core/types";

export type { Account, S3Config };

interface AccountResponse {
  account: Account | null;
  restored?: boolean;
}

export interface SignInResult {
  account: Account;
  /** 之前申请过删除，这次登录把删除取消了 */
  restored: boolean;
}

const ACCOUNT_CACHE_KEY = "fk-account-cache";
const ACCOUNT_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;

function readCachedAccount(): Account | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as {
      savedAt?: number;
      account?: Account;
    };
    if (
      !cached.savedAt ||
      Date.now() - cached.savedAt > ACCOUNT_CACHE_TTL ||
      !cached.account?.profile?.handle
    ) {
      localStorage.removeItem(ACCOUNT_CACHE_KEY);
      return null;
    }
    return normalizeAccount(cached.account);
  } catch {
    localStorage.removeItem(ACCOUNT_CACHE_KEY);
    return null;
  }
}

let account: Account | null = readCachedAccount();
let sessionPromise: Promise<Account | null> | null = null;

function normalizeAccount(value: Account): Account {
  return {
    ...value,
    avatarUrl: value.avatarUrl ?? null,
    headerUrl: value.headerUrl ?? null,
    recoveryCodeCount: value.recoveryCodeCount ?? 0,
  };
}

export function getAccount(): Account | null {
  return account;
}

function setAccount(next: Account | null): void {
  if (
    account &&
    (!next ||
      account.profile.email !== next.profile.email ||
      account.profile.handle !== next.profile.handle)
  )
    clearAccountDraft(account);
  account = next;
  if (next) {
    localStorage.setItem(
      ACCOUNT_CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), account: next }),
    );
  } else {
    localStorage.removeItem(ACCOUNT_CACHE_KEY);
  }
}

export function hydrateSession(force = false): Promise<Account | null> {
  if (!force && sessionPromise) return sessionPromise;

  sessionPromise = apiRequest<AccountResponse>("/auth/me")
    .then((response) => {
      setAccount(response.account ? normalizeAccount(response.account) : null);
      return account;
    })
    .catch((error: unknown) => {
      if (!(error instanceof ApiError) || error.status !== 401) {
        console.error("FuckXter session bootstrap failed", error);
        return account;
      }
      setAccount(null);
      return null;
    });

  return sessionPromise;
}

export function toFeedUser(value: Account | null): FeedUser {
  if (!value) return { id: "guest", name: "访客", handle: "guest" };
  return {
    id: value.id || `self-${value.profile.handle}`,
    name: value.profile.name,
    handle: value.profile.handle,
  };
}

/** 需要登录时跳到登录页，登录完成后回到当前页面。 */
export function requestAuthentication(): void {
  if (location.pathname.startsWith("/login")) return;
  const next = `${location.pathname}${location.search}`;
  void navigate(`/login?next=${encodeURIComponent(next)}`);
}

export async function signIn(input: {
  identifier: string;
  password: string;
  code?: string;
  recoveryCode?: string;
}): Promise<SignInResult> {
  const response = await apiRequest<AccountResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (!response.account) throw new ApiError("登录响应中没有账号信息。");
  const next = normalizeAccount(response.account);
  setAccount(next);
  sessionPromise = Promise.resolve(next);
  return { account: next, restored: Boolean(response.restored) };
}

/** 申请删除账号：3 天内登录回来会自动取消。 */
export async function deleteAccount(): Promise<void> {
  try {
    await apiRequest<void>("/me", { method: "DELETE" });
  } finally {
    setAccount(null);
    sessionPromise = Promise.resolve(null);
  }
}

export async function signOut(): Promise<void> {
  try {
    await apiRequest<void>("/auth/logout", { method: "POST" });
  } finally {
    setAccount(null);
    sessionPromise = Promise.resolve(null);
  }
}

export function requestPasswordReset(
  email: string,
): Promise<{ ok: boolean; cooldown: number }> {
  return apiRequest<{ ok: boolean; cooldown: number }>(
    "/auth/password-reset/request",
    {
      method: "POST",
      body: JSON.stringify({ email }),
    },
  );
}

export async function confirmPasswordReset(input: {
  email: string;
  code: string;
  newPassword: string;
}): Promise<void> {
  await apiRequest<{ ok: boolean }>("/auth/password-reset/confirm", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateProfile(input: {
  name: string;
  bio: string;
  region: string;
  gender: string;
  birthday: string;
  handle: string;
}): Promise<Account> {
  const response = await apiRequest<AccountResponse>("/me", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  if (!response.account) throw new ApiError("资料响应中没有账号信息。");
  const next = normalizeAccount(response.account);
  setAccount(next);
  return next;
}

export async function changeEmail(input: {
  email: string;
  password: string;
}): Promise<Account> {
  const response = await apiRequest<AccountResponse>("/me/email", {
    method: "PUT",
    body: JSON.stringify(input),
  });
  if (!response.account) throw new ApiError("邮箱响应中没有账号信息。");
  const next = normalizeAccount(response.account);
  setAccount(next);
  return next;
}

export async function setDmPolicy(policy: DmPolicy): Promise<Account> {
  const response = await apiRequest<AccountResponse>("/me/dm-policy", {
    method: "PATCH",
    body: JSON.stringify({ policy }),
  });
  if (!response.account) throw new ApiError("私信权限响应中没有账号信息。");
  const next = normalizeAccount(response.account);
  setAccount(next);
  return next;
}

export async function changePassword(input: {
  current: string;
  next: string;
}): Promise<void> {
  await apiRequest<void>("/me/password", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export async function beginTwoFactor(proof: {
  password: string;
  code?: string;
  recoveryCode?: string;
}): Promise<{ secret: string }> {
  return apiRequest<{ secret: string }>("/me/2fa/setup", {
    method: "POST",
    body: JSON.stringify(proof),
  });
}

export async function confirmTwoFactor(code: string): Promise<Account> {
  const response = await apiRequest<AccountResponse>("/me/2fa/confirm", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
  if (!response.account) throw new ApiError("双重验证响应中没有账号信息。");
  const next = normalizeAccount(response.account);
  setAccount(next);
  return next;
}

export async function generateRecoveryCodes(proof: {
  password: string;
  code?: string;
  recoveryCode?: string;
}): Promise<{
  codes: string[];
  recoveryCodeCount: number;
}> {
  const response = await apiRequest<{
    codes: string[];
    recoveryCodeCount: number;
  }>("/me/2fa/recovery-codes", {
    method: "POST",
    body: JSON.stringify(proof),
  });
  if (account) {
    setAccount({ ...account, recoveryCodeCount: response.recoveryCodeCount });
  }
  return response;
}

export async function getS3Configs(): Promise<{
  configs: S3Config[];
  defaultId: string | null;
}> {
  return apiRequest<{ configs: S3Config[]; defaultId: string | null }>(
    "/me/storage",
  );
}

export async function saveS3Config(config: S3Config): Promise<S3Config> {
  const response = await apiRequest<{ config: S3Config }>(
    config.id ? `/me/storage/${encodeURIComponent(config.id)}` : "/me/storage",
    {
      method: config.id ? "PUT" : "POST",
      body: JSON.stringify(config),
    },
  );
  return response.config;
}

export async function deleteS3Config(
  id: string,
): Promise<{ archived: boolean }> {
  return apiRequest<{ archived: boolean }>(
    `/me/storage/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
}

export async function testS3Connection(config: S3Config): Promise<string> {
  const response = await apiRequest<{ message: string }>("/me/storage/test", {
    method: "POST",
    body: JSON.stringify(config),
  });
  return response.message;
}
