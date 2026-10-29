import { BridgeError } from "./errors.ts";
import type { ImageMediaType } from "./methods.ts";

/** Optional, read-only durable image windows, independent of attachment uploads. */
export const CAP_SESSION_ATTACHMENT = "session/attachment" as const;
export const SESSION_ATTACHMENT_LIMITS = {
  maxBytes: 8 * 1024 * 1024,
  maxPixels: 16 * 1024 * 1024,
  maxDimension: 16384,
  chunkBytes: 48 * 1024,
  maxInFlight: 2,
  cacheMaxBytes: 16 * 1024 * 1024,
  cacheMaxEntries: 4,
  cacheTtlMs: 60_000,
} as const;
export interface SessionAttachmentArgs {
  sessionId: string;
  /** Host durable SHA-256 reference; never an upload att_ id or filesystem path. */
  attachmentId: string;
  offset?: number;
  length?: number;
}
export interface SessionAttachmentValue {
  attachmentId: string;
  mediaType: ImageMediaType;
  bytes: number;
  width: number;
  height: number;
  offset: number;
  /** Decoded bytes in this window; may be shorter than requested to fit the frame. */
  length: number;
  data: string;
  eof: boolean;
}
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const integer = (value: unknown, minimum: number): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
export const isDurableAttachmentId = (value: unknown): value is string => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
export function parseSessionAttachmentArgs(input: unknown): SessionAttachmentArgs {
  const value = object(input);
  if (!value || Object.keys(value).some((key) => !["sessionId", "attachmentId", "offset", "length"].includes(key)) ||
      typeof value.sessionId !== "string" || value.sessionId.length === 0 || value.sessionId.length > 256 || /[\u0000-\u001f\u007f]/.test(value.sessionId) ||
      !isDurableAttachmentId(value.attachmentId) ||
      (value.offset !== undefined && (!integer(value.offset, 0) || value.offset > SESSION_ATTACHMENT_LIMITS.maxBytes)) ||
      (value.length !== undefined && (!integer(value.length, 1) || value.length > SESSION_ATTACHMENT_LIMITS.chunkBytes))) {
    throw new BridgeError("protocol/args-invalid", "invalid durable image window");
  }
  return { sessionId: value.sessionId, attachmentId: value.attachmentId,
    ...(value.offset === undefined ? {} : { offset: value.offset as number }),
    ...(value.length === undefined ? {} : { length: value.length as number }) };
}
function canonicalBase64(value: string, bytes: number): boolean {
  if (value.length !== Math.ceil(bytes / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  if (value.length / 4 * 3 - padding !== bytes) return false;
  const last = alphabet.indexOf(value[value.length - padding - 1] ?? "");
  return padding === 0 || (padding === 2 ? (last & 15) === 0 : (last & 3) === 0);
}
export function parseSessionAttachmentValue(input: unknown): SessionAttachmentValue {
  const value = object(input);
  if (!value || !isDurableAttachmentId(value.attachmentId) || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(String(value.mediaType)) ||
      !integer(value.bytes, 1) || value.bytes > SESSION_ATTACHMENT_LIMITS.maxBytes ||
      !integer(value.width, 1) || !integer(value.height, 1) || value.width > SESSION_ATTACHMENT_LIMITS.maxDimension || value.height > SESSION_ATTACHMENT_LIMITS.maxDimension ||
      value.width * value.height > SESSION_ATTACHMENT_LIMITS.maxPixels ||
      !integer(value.offset, 0) || value.offset > value.bytes || !integer(value.length, 0) || value.length > SESSION_ATTACHMENT_LIMITS.chunkBytes ||
      value.offset + value.length > value.bytes || typeof value.eof !== "boolean" || value.eof !== (value.offset + value.length === value.bytes) ||
      (value.length === 0 && !value.eof) || typeof value.data !== "string" || !canonicalBase64(value.data, value.length)) {
    throw new BridgeError("protocol/bad-frame", "invalid durable image response");
  }
  return { attachmentId: value.attachmentId, mediaType: value.mediaType as ImageMediaType, bytes: value.bytes,
    width: value.width, height: value.height, offset: value.offset, length: value.length, data: value.data, eof: value.eof };
}
