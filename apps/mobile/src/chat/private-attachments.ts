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

export interface ParsedInlineAttachment {
  readonly attachmentId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly isImage: boolean;
}

const INLINE_ATTACHMENT_LINE_RE = /^\[Attachment:\s*(.+?)\s+\(([^,()]+),\s*(\d+)\s+bytes,\s*id=([^)\s]+)\)\]$/u;

/**
 * Strip internal `[Attachment: name (mime, N bytes, id=att_...)]` lines appended
 * for model context in persisted history, returning clean prose plus structured metadata
 * so chat bubbles render proper attachment pills instead of raw protocol tags (T19).
 */
export function extractInlineAttachmentMarkers(text: string): {
  readonly cleanText: string;
  readonly inlineAttachments: readonly ParsedInlineAttachment[];
} {
  if (!text.includes("[Attachment:")) {
    return { cleanText: text, inlineAttachments: [] };
  }
  const kept: string[] = [];
  const inlineAttachments: ParsedInlineAttachment[] = [];
  for (const line of text.split("\n")) {
    const match = INLINE_ATTACHMENT_LINE_RE.exec(line.trim());
    if (match) {
      const fileName = match[1]!.trim();
      const mimeType = match[2]!.trim();
      const bytes = Number.parseInt(match[3]!, 10);
      const attachmentId = match[4]!.trim();
      inlineAttachments.push({
        attachmentId,
        fileName,
        mimeType,
        bytes: Number.isFinite(bytes) ? bytes : 0,
        isImage: isBotChatImageMimeType(mimeType),
      });
    } else {
      kept.push(line);
    }
  }
  if (!inlineAttachments.length) {
    return { cleanText: text, inlineAttachments: [] };
  }
  const cleanText = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { cleanText, inlineAttachments };
}
