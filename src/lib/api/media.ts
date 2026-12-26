import { ApiError, apiRequest } from "../core/http";
import type { PostMedia, StorageOption } from "../core/types";
import { xhrUpload } from "./upload";

interface MediaUploadTicket {
  objectKey: string;
  originalName: string;
  contentType: string;
  storageConfigId: string | null;
  url: string;
  headers: Record<string, string>;
}

async function proxyUploadMedia(
  file: File,
  storageConfigId?: string,
): Promise<PostMedia> {
  const headers: Record<string, string> = {
    "Content-Type": file.type,
    "X-File-Name": encodeURIComponent(file.name),
    "X-Storage-Config-Id": storageConfigId || "platform",
  };
  const response = await apiRequest<{ media: PostMedia }>("/media", {
    method: "POST",
    headers,
    body: file,
  });
  return response.media;
}

export async function uploadMedia(
  file: File,
  storageConfigId?: string,
  onProgress?: (percent: number) => void,
  uploadMode: "proxy" | "direct" = "proxy",
): Promise<PostMedia> {
  if (uploadMode === "proxy") {
    return proxyUploadMedia(file, storageConfigId);
  }

  let presign: { upload: MediaUploadTicket };
  try {
    presign = await apiRequest<{ upload: MediaUploadTicket }>(
      "/media/uploads",
      {
        method: "POST",
        body: JSON.stringify({
          storageConfigId,
          fileName: file.name,
          contentType: file.type,
        }),
      },
    );
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.code === "DIRECT_UPLOAD_UNAVAILABLE"
    ) {
      return proxyUploadMedia(file, storageConfigId);
    }
    throw error;
  }

  await xhrUpload({
    url: presign.upload.url,
    method: "PUT",
    file,
    headers: presign.upload.headers,
    onProgress,
    statusErrorMessage: (status) =>
      `S3 直传失败（${status}）。请检查存储桶的 CORS 配置。`,
    statusErrorCode: "S3_DIRECT_UPLOAD_FAILED",
    networkErrorMessage:
      "S3 直传被拦截。请在存储桶的 CORS 配置中允许本站执行 PUT 并携带 Content-Type。",
    networkErrorCode: "S3_CORS_DENIED",
  });

  const response = await apiRequest<{ media: PostMedia }>("/media/finalize", {
    method: "POST",
    body: JSON.stringify({
      objectKey: presign.upload.objectKey,
      originalName: presign.upload.originalName,
      contentType: presign.upload.contentType,
      storageConfigId: presign.upload.storageConfigId,
    }),
  });
  return response.media;
}

export async function getStorageOptions(): Promise<StorageOption[]> {
  const response = await apiRequest<{ options: StorageOption[] }>(
    "/me/storage/options",
  );
  return response.options;
}
