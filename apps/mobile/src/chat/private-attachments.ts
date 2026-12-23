import { BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_CAP_ATTACHMENTS, BOT_DEFAULT_LIMITS, isBotChatImageMimeType,
  type BotAttachmentRef } from "@dsh-mobile/protocol";
import type { AttachmentPickInput, AttachmentPickResult } from "../attachments/picker.ts";
import type { AttachmentUploadState, DraftAttachment } from "../attachments/types.ts";
import type { ActiveBotSessionSnapshot } from "../store/bot-store.ts";

export interface PrivateAttachment {
  readonly draft: DraftAttachment;
  readonly ref?: BotAttachmentRef;
  readonly upload?: AttachmentUploadState;
}

export interface PrivateAttachmentIO {
  pick(source: "library" | "files", input: AttachmentPickInput): Promise<AttachmentPickResult>;
  read(draft: DraftAttachment): Promise<Uint8Array>;
  release(draft: DraftAttachment): void;
}

export const attachmentLabels: Readonly<Record<string, string>> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "text/plain": "文本",
  "text/markdown": "Markdown",
  "text/csv": "CSV",
  "application/json": "JSON",
  "application/pdf": "含文字的 PDF",
};

export function inferAttachmentMimeType(name: string, explicitMime?: string): string | null {
  if (explicitMime && (BOT_ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(explicitMime)) {
    return explicitMime;
  }
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".txt") || lower.endsWith(".log")) return "text/plain";
  return null;
}

export function privateAttachmentLimits(active: ActiveBotSessionSnapshot | null) {
  if (!active?.attachmentMimeTypes?.length || !active.context?.negotiatedCaps.includes(BOT_CAP_ATTACHMENTS)) return null;
  return {
    maxBytes: active.context.limits.maxAttachmentBytes || BOT_DEFAULT_LIMITS.maxAttachmentBytes,
    chunkBytes: active.context.limits.maxAttachmentChunkBytes || BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
    maxCount: 4,
    ttlMs: 300_000,
  };
}

export function restoredAttachment(ref: BotAttachmentRef): PrivateAttachment {
  return { ref, draft: { localId: ref.attachmentId, attachmentId: ref.attachmentId, name: ref.fileName,
    kind: isBotChatImageMimeType(ref.mimeType) ? "image" : "file", byteLength: ref.bytes } };
}

export function failedAttachment({ draft }: PrivateAttachment): PrivateAttachment {
  return { draft: { ...draft, attachmentId: undefined }, upload: { localId: draft.localId, status: "failed", progress: 0 } };
}
