import { ApiError } from "../core/http";

export interface XhrUploadOptions {
  url: string;
  method?: "PUT" | "POST";
  file: File;
  headers?: Record<string, string>;
  withCredentials?: boolean;
  onProgress?: (percent: number) => void;
  networkErrorMessage?: string;
  networkErrorCode?: string;
  abortErrorMessage?: string;
  statusErrorMessage?: (status: number) => string;
  statusErrorCode?: string;
}

/** 统一 XHR 文件上传封装（支持进度回调、带凭证上传与 S3 直传）。 */
export function xhrUpload(options: XhrUploadOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(options.method ?? "PUT", options.url);
    if (options.withCredentials) request.withCredentials = true;
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      request.setRequestHeader(name, value);
    }
    request.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || !options.onProgress) return;
      options.onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }
      let body: {
        error?: { code?: string; message?: string };
        message?: string;
      } = {};
      try {
        body = JSON.parse(request.responseText) as typeof body;
      } catch {}
      const fallback = options.statusErrorMessage
        ? options.statusErrorMessage(request.status)
        : `请求失败（${request.status}）。`;
      reject(
        new ApiError(
          body.error?.message ?? body.message ?? fallback,
          request.status,
          body.error?.code ?? options.statusErrorCode,
        ),
      );
    });
    request.addEventListener("error", () => {
      reject(
        new ApiError(
          options.networkErrorMessage ?? "上传失败，请检查网络后重试。",
          0,
          options.networkErrorCode ?? "NETWORK",
        ),
      );
    });
    request.addEventListener("abort", () => {
      reject(
        new ApiError(options.abortErrorMessage ?? "上传已取消。", 0, "ABORTED"),
      );
    });
    request.send(options.file);
  });
}

export function buildQuery(values: Record<string, string | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== null) params.set(key, value);
  }
  return params.toString();
}
