import { apiEndpoint, apiRequest } from "../core/http";
import type { UserProfile, UserSummary } from "../core/types";
import { xhrUpload } from "./upload";

export async function getUserProfile(handle: string): Promise<UserProfile> {
  const response = await apiRequest<{ user: UserProfile }>(
    `/users/${encodeURIComponent(handle)}`,
  );
  return response.user;
}

export async function getUserList(
  handle: string,
  kind: "followers" | "following",
): Promise<UserSummary[]> {
  const response = await apiRequest<{ users: UserSummary[] }>(
    `/users/${encodeURIComponent(handle)}/${kind}`,
  );
  return response.users;
}

export function setFollow(
  handle: string,
  following: boolean,
): Promise<{ handle: string; following: boolean; followers: number }> {
  return apiRequest(`/users/${encodeURIComponent(handle)}/follow`, {
    method: following ? "PUT" : "DELETE",
  });
}

export function setBlock(
  handle: string,
  blocked: boolean,
): Promise<{ handle: string; blocked: boolean }> {
  return apiRequest(`/users/${encodeURIComponent(handle)}/block`, {
    method: blocked ? "PUT" : "DELETE",
  });
}

export function uploadAvatar(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<void> {
  return xhrUpload({
    url: apiEndpoint("/me/avatar"),
    method: "PUT",
    file,
    withCredentials: true,
    headers: {
      Accept: "application/json",
      "Content-Type": file.type,
      "X-File-Name": encodeURIComponent(file.name),
    },
    onProgress,
    networkErrorMessage: "头像上传失败，请检查网络后重试。",
    abortErrorMessage: "头像上传已取消。",
  });
}

export function uploadHeader(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<void> {
  return xhrUpload({
    url: apiEndpoint("/me/header"),
    method: "PUT",
    file,
    withCredentials: true,
    headers: {
      Accept: "application/json",
      "Content-Type": file.type,
      "X-File-Name": encodeURIComponent(file.name),
    },
    onProgress,
    networkErrorMessage: "头图上传失败，请检查网络后重试。",
    abortErrorMessage: "头图上传已取消。",
  });
}

export async function removeAvatar(): Promise<void> {
  await apiRequest("/me/avatar", { method: "DELETE" });
}

export async function removeHeader(): Promise<void> {
  await apiRequest("/me/header", { method: "DELETE" });
}
