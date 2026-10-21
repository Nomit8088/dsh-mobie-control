/**
 * Pure attachment limits / validation helpers shared by the picker, the App
 * client and the store.
 *
 * Deliberately free of Expo / React / React Native imports so it can run under
 * `node --test` (Node 24 type stripping) exactly like the store logic.
 * Wire limits live in `hello_ok.limits` (protocol §5.10.1); these are the local
 * defaults plus the phone-side safety caps.
 */
import { DEFAULT_LIMITS, type AttachmentKind, type ImageMediaType } from "@dsh-mobile/protocol";
import type { AttachmentLimits } from "./types.ts";

export const MIB = 1024 * 1024;

/**
 * Bridge-accepted raw bytes per `attachment/chunk` (protocol §2.4/§5.10.1):
 * 96 KiB raw becomes ~128 KiB base64 and still fits the 256 KiB inbound frame.
 * The client never exceeds either this cap or `limits.attachmentChunkBytes`.
 */
export const MAX_ATTACHMENT_CHUNK_BYTES = 96 * 1024;

/** Phone-side image cap: `min(limits.maxBytes, 10 MiB)` after normalisation. */
export const MAX_IMAGE_BYTES = 10 * MIB;

/** Long edge of a normalised image (protocol §5.10.1: 长边 ≤ 2048). */
export const MAX_IMAGE_DIMENSION = 2048;

/** JPEG quality ladder applied while the encoded size is still too large. */
export const IMAGE_QUALITY_STEPS = [0.8, 0.6, 0.4] as const;

/** Dimension ladder used after the quality ladder bottoms out. */
export const IMAGE_DIMENSION_STEPS = [1600, 1280, 1024, 768] as const;

/** Every MIME type the bridge accepts for image attachments. */
export const SUPPORTED_IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

/** Limits used before a connection (or on a host that never advertised any). */
export const DEFAULT_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxBytes: DEFAULT_LIMITS.attachmentMaxBytes,
  chunkBytes: DEFAULT_LIMITS.attachmentChunkBytes,
  maxCount: DEFAULT_LIMITS.attachmentMaxCount,
  ttlMs: DEFAULT_LIMITS.attachmentTtlMs,
};

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * Merge a server-side `AttachmentLimits` over the defaults.
 * Invalid/absent values keep the default so a broken hello never disables the
 * composer entirely.
 */
export function normalizeAttachmentLimits(raw: Partial<AttachmentLimits> | null | undefined): AttachmentLimits {
  const limits: AttachmentLimits = { ...DEFAULT_ATTACHMENT_LIMITS };
  if (raw === null || raw === undefined) return limits;
  if (isPositiveSafeInteger(raw.maxBytes)) limits.maxBytes = raw.maxBytes;
  if (isPositiveSafeInteger(raw.chunkBytes)) limits.chunkBytes = raw.chunkBytes;
  if (isPositiveSafeInteger(raw.maxCount)) limits.maxCount = raw.maxCount;
  if (isPositiveSafeInteger(raw.ttlMs)) limits.ttlMs = raw.ttlMs;
  return limits;
}

/** Largest encoded image the phone will produce for the given wire limits. */
export function imageTargetMaxBytes(limits: AttachmentLimits): number {
  return Math.min(limits.maxBytes, MAX_IMAGE_BYTES);
}

/**
 * URL-safe attachment/upload id, mirroring `makeRequestId` in store/logic.ts.
 * The `u_` prefix marks a phone-minted `attachment/begin.uploadId` and the id
 * stays stable across send retries (protocol §4.4/§5.10).
 */
export function makeAttachmentLocalId(now: number = Date.now(), random: () => number = Math.random): string {
  const time = Math.floor(now).toString(36);
  const noise = Math.floor(random() * 0xffffffff)
    .toString(36)
    .padStart(7, "0");
  return `u_${time}${noise}`;
}

/** `uploadId` must stay URL-safe and 8-128 chars (protocol §5.10.1). */
export function isAttachmentLocalId(value: string): boolean {
  return /^[A-Za-z0-9._-]{8,128}$/.test(value);
}

/** Human byte size for localized limit errors (e.g. "1.5 MB"). */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= MIB) {
    const value = bytes / MIB;
    return (Number.isInteger(value) ? String(value) : value.toFixed(1)) + " MB";
  }
  if (bytes >= 1024) {
    const value = bytes / 1024;
    return (Number.isInteger(value) ? String(value) : value.toFixed(1)) + " KB";
  }
  return String(Math.round(bytes)) + " B";
}

/** Localized "too many attachments" message, or undefined when it fits. */
export function attachmentCountError(count: number, maxCount: number): string | undefined {
  if (count <= maxCount) return undefined;
  if (maxCount <= 0) return "附件数量已达上限，请先移除一个再选择";
  return `最多还能添加 ${maxCount} 个附件`;
}

/** Localized per-file size error, or undefined when it fits. */
export function attachmentSizeError(byteLength: number, maxBytes: number, kind: AttachmentKind = "file"): string | undefined {
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    return kind === "image" ? "无法读取图片大小" : "无法读取文件大小";
  }
  if (byteLength <= maxBytes) return undefined;
  const label = kind === "image" ? "图片" : "文件";
  return `${label}超过大小上限（上限 ${formatByteSize(maxBytes)}，当前 ${formatByteSize(byteLength)}）`;
}

/** True when the MIME type is one the bridge accepts as an image attachment. */
export function isSupportedImageMediaType(mimeType: string | null | undefined): mimeType is ImageMediaType {
  if (typeof mimeType !== "string") return false;
  return (SUPPORTED_IMAGE_MEDIA_TYPES as readonly string[]).includes(mimeType.toLowerCase());
}

/** Map a picked file's MIME type to an image `mediaType` when supported. */
export function imageMediaTypeOf(mimeType: string | null | undefined): ImageMediaType | undefined {
  if (!isSupportedImageMediaType(mimeType)) return undefined;
  return mimeType.toLowerCase() as ImageMediaType;
}

/** Replace the extension with `.jpg` (images are re-encoded to JPEG). */
export function jpegNameFor(name: string | undefined, fallback: string): string {
  const base = (name ?? "").trim();
  const stem = base.length === 0
    ? fallback
    : base.replace(/\.[A-Za-z0-9]{1,8}$/, "");
  const safe = stem.length === 0 ? fallback : stem;
  return (safe.toLowerCase().endsWith(".jpg") ? safe : safe + ".jpg");
}

export interface ImageResizeHint {
  width?: number;
  height?: number;
}

/**
 * Resize hint keeping the long edge at `maxDimension`.
 * Undefined means "no resize needed" (smaller image or unknown dimensions).
 */
export function imageResizeFor(
  width: number | undefined,
  height: number | undefined,
  maxDimension: number = MAX_IMAGE_DIMENSION,
): ImageResizeHint | undefined {
  if (!isPositiveSafeInteger(width) || !isPositiveSafeInteger(height)) return undefined;
  if (Math.max(width, height) <= maxDimension) return undefined;
  return width >= height ? { width: maxDimension } : { height: maxDimension };
}

/** `attachment/unavailable` copy surfaced by the store and client. */
export const ATTACHMENT_UNAVAILABLE_TEXT = "当前电脑不支持附件发送";

/** `attachment/too-large` copy for a file that exceeds the wire limit. */
export const ATTACHMENT_TOO_LARGE_TEXT = "附件超过大小上限";
