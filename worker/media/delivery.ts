import { headerObjectKey } from "../accounts/avatar";
import { signedS3Request } from "../accounts/s3";
import { usernameKey } from "../accounts/usernames";
import { buildMediaAccessStatement } from "../posts/media-access";
import { getStorageConfig } from "../posts/storage";
import { HttpError } from "../shared/http";
import type { Env, MediaRow } from "../shared/platform";
import { detectImageType, MAX_IMAGE_BYTES, sha256Hex } from "./upload";

const STREAM_FALLBACK_BYTES = 25 * 1024 * 1024;
const PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

export interface MediaSource {
  body: ReadableStream | ArrayBuffer;
  contentType: string;
  size: number;
  etag: string;
}

export async function getAvatar(
  env: Env,
  handle: string,
): Promise<MediaSource> {
  const user = await env.DB.prepare(
    "SELECT avatar_key FROM users WHERE handle_key = ? AND deleted_at IS NULL",
  )
    .bind(usernameKey(handle))
    .first<{ avatar_key: string | null }>();
  if (!user?.avatar_key) {
    throw new HttpError(404, "AVATAR_NOT_FOUND", "头像不存在。");
  }
  const object = await env.MEDIA_CACHE.get(user.avatar_key);
  if (!object) {
    throw new HttpError(404, "AVATAR_NOT_FOUND", "头像不存在。");
  }
  return {
    body: object.body,
    contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
    size: object.size,
    etag: object.etag,
  };
}

export async function getHeader(
  env: Env,
  handle: string,
): Promise<MediaSource> {
  const objectKey = headerObjectKey(usernameKey(handle));
  const object = await env.MEDIA_CACHE.get(objectKey);
  if (!object) {
    throw new HttpError(404, "HEADER_NOT_FOUND", "主页头图不存在。");
  }
  return {
    body: object.body,
    contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
    size: object.size,
    etag: object.etag,
  };
}

function mediaFromSource(row: MediaRow, bytes: ArrayBuffer): MediaSource {
  const detected = detectImageType(new Uint8Array(bytes.slice(0, 64)));
  return {
    body: bytes,
    contentType: detected ?? row.content_type,
    size: bytes.byteLength,
    etag: row.sha256,
  };
}

function canPreview(env: Env, row: MediaRow): boolean {
  return Boolean(env.IMAGES) && row.byte_size <= PREVIEW_MAX_BYTES;
}

export async function getMediaAccess(
  env: Env,
  id: string,
  viewerId: string | null,
): Promise<{ row: MediaRow; isPublic: boolean }> {
  // 合并媒体元数据查询与权限校验到同一次 D1 batch 往返（5~7 次查询降至 1 次往返）
  const [rowResult, accessResult] = await env.DB.batch([
    env.DB.prepare(
      "SELECT * FROM media_objects WHERE id = ? AND status = 'ready'",
    ).bind(id),
    buildMediaAccessStatement(env, viewerId, id),
  ]);
  const row = (rowResult.results as MediaRow[] | undefined)?.[0];
  if (!row) throw new HttpError(404, "MEDIA_NOT_FOUND", "媒体不存在。");
  const access = (
    accessResult.results as
      { is_public: number; viewer_allowed: number }[] | undefined
  )?.[0];
  const isPublic = Boolean(access?.is_public);
  const viewerAllowed =
    viewerId === null
      ? isPublic
      : viewerId === row.owner_id || Boolean(access?.viewer_allowed);
  if (!viewerAllowed) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "媒体不存在。");
  }
  return { row, isPublic };
}

export function expectedMediaEtag(
  env: Env,
  row: MediaRow,
  width: number | null,
  preview: boolean,
): string | null {
  if (!/^[a-f0-9]{64}$/.test(row.sha256)) return null;
  if (width !== null) return `${row.sha256}-webp-${width}-v1`;
  if (preview && canPreview(env, row)) return `${row.sha256}-640-v1`;
  return row.sha256;
}

export async function readMedia(
  env: Env,
  row: MediaRow,
  preview = false,
): Promise<MediaSource> {
  const cacheKey = `media/${row.sha256}`;
  if (preview && canPreview(env, row)) {
    const key = `previews/640-v1/${row.sha256}`;
    const cachedPreview = await env.MEDIA_CACHE.get(key);
    if (cachedPreview) {
      return {
        body: cachedPreview.body,
        contentType: "image/avif",
        size: cachedPreview.size,
        etag: `${row.sha256}-640-v1`,
      };
    }
    const source = await readMedia(env, row, false);
    try {
      const stream =
        source.body instanceof ArrayBuffer
          ? new Response(source.body).body!
          : source.body;
      const output = await env.IMAGES.input(stream)
        .transform({ width: 640, fit: "scale-down" })
        .output({ format: "image/avif", quality: 65, anim: true });
      const response = output.response();
      if (!response.ok) throw new Error("preview transform failed");
      const bytes = await response.arrayBuffer();
      await env.MEDIA_CACHE.put(key, bytes, {
        httpMetadata: { contentType: "image/avif" },
      });
      return {
        body: bytes,
        contentType: "image/avif",
        size: bytes.byteLength,
        etag: `${row.sha256}-640-v1`,
      };
    } catch {
      return readMedia(env, row, false);
    }
  }

  const cached = await env.MEDIA_CACHE.get(cacheKey);
  if (cached) {
    return {
      body: cached.body,
      contentType: cached.httpMetadata?.contentType ?? row.content_type,
      size: cached.size,
      etag: row.sha256,
    };
  }

  if (!row.storage_config_id) {
    const object = await env.MEDIA_CACHE.get(row.object_key);
    if (!object) {
      throw new HttpError(
        502,
        "MEDIA_FETCH_FAILED",
        "媒体读取失败（平台存储）。",
      );
    }
    return mediaFromSource(row, await object.arrayBuffer());
  }

  const config = await getStorageConfig(
    env,
    row.owner_id,
    row.storage_config_id,
    true,
  );
  if (!config) {
    throw new HttpError(502, "STORAGE_UNAVAILABLE", "媒体所在的存储不可用。");
  }
  const { response } = await signedS3Request(config, "GET", row.object_key);
  if (!response.ok) {
    throw new HttpError(
      502,
      "MEDIA_FETCH_FAILED",
      `媒体读取失败（S3 ${response.status}）。`,
    );
  }
  const sourceSize =
    Number(row.byte_size) ||
    Number(response.headers.get("Content-Length") ?? "0");
  if (sourceSize > STREAM_FALLBACK_BYTES && response.body) {
    return {
      body: response.body,
      contentType: row.content_type,
      size: sourceSize,
      etag: row.sha256,
    };
  }
  return mediaFromSource(row, await response.arrayBuffer());
}

export function displayWidth(url: URL): number | null {
  if (!url.searchParams.has("format")) return null;
  const width = Number(url.searchParams.get("width") ?? "1280");
  if (
    url.searchParams.get("format") !== "webp" ||
    ![128, 640, 1280, 2048].includes(width)
  ) {
    throw new HttpError(400, "INVALID_IMAGE_VARIANT", "图片格式或尺寸无效。");
  }
  return width;
}

export async function displayImage(
  env: Env,
  source: MediaSource,
  width: number | null,
): Promise<MediaSource> {
  if (width === null) return source;
  if (source.size > MAX_IMAGE_BYTES) {
    throw new HttpError(413, "MEDIA_TOO_LARGE", "图片不能超过 30 MB。");
  }
  let bytes: ArrayBuffer | undefined;
  let hash = source.etag;
  if (!/^[a-f0-9]{64}$/.test(hash)) {
    bytes = await new Response(source.body).arrayBuffer();
    hash = await sha256Hex(bytes);
  }
  const etag = `${hash}-webp-${width}-v1`;
  const key = `display/${etag}`;
  const cached = await env.MEDIA_CACHE.get(key);
  if (cached) {
    if (!bytes && !(source.body instanceof ArrayBuffer)) {
      await source.body.cancel();
    }
    return {
      body: cached.body,
      size: cached.size,
      contentType: "image/webp",
      etag,
    };
  }
  try {
    bytes ??= await new Response(source.body).arrayBuffer();
    const output = await env.IMAGES.input(new Response(bytes).body!)
      .transform({ width, height: width, fit: "scale-down" })
      .output({ format: "image/webp", quality: 82, anim: true });
    const response = output.response();
    if (
      !response.ok ||
      response.headers.get("Content-Type")?.split(";")[0] !== "image/webp"
    ) {
      throw new Error("Invalid image output");
    }
    const body = await response.arrayBuffer();
    await env.MEDIA_CACHE.put(key, body, {
      httpMetadata: { contentType: "image/webp" },
    });
    return { body, size: body.byteLength, contentType: "image/webp", etag };
  } catch {
    throw new HttpError(
      502,
      "IMAGE_TRANSFORM_FAILED",
      "图片处理失败，请重试。",
    );
  }
}
