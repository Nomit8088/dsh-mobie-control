/**
 * Phone-side attachment draft vocabulary (protocol §5.10).
 *
 * A draft lives in the composer's local state until the user sends it. The
 * `localId` doubles as the bridge `uploadId`, so a retry after a dropped
 * connection resumes the same staged upload instead of re-sending the bytes.
 */
import type { AttachmentKind, ImageMediaType, SendContentPart } from "@dsh-mobile/protocol";

/** One user-picked image/file, before or after the bridge committed it. */
export interface DraftAttachment {
  /** URL-safe uploadId; stable across send retries. */
  localId: string;
  kind: AttachmentKind;
  /** Display filename (the host sanitizes it for durable file parts). */
  name: string;
  /** Required for images; absent for generic files. */
  mediaType?: ImageMediaType;
  /** Exact byte length measured on the phone before upload. */
  byteLength: number;
  /** Local `file://` URI used for the thumbnail / lazy byte read. */
  uri?: string;
  width?: number;
  height?: number;
  /** Set once the bridge committed this draft; reused by a prompt retry. */
  attachmentId?: string;
}

/** Store-owned upload progress for one draft (keyed by `localId`). */
export interface AttachmentUploadState {
  localId: string;
  status: "uploading" | "uploaded" | "failed";
  /** 0..1, from committed chunk bytes. */
  progress: number;
  attachmentId?: string;
  error?: string;
}

/** Limits announced by the bridge in `hello_ok.limits`. */
export interface AttachmentLimits {
  maxBytes: number;
  chunkBytes: number;
  maxCount: number;
  ttlMs: number;
}

/** Build the ordered `session/send` content array for a draft set. */
export function buildSendContent(text: string, attachments: readonly DraftAttachment[]): SendContentPart[] {
  const content: SendContentPart[] = [];
  if (text.length > 0) content.push({ type: "text", text });
  for (const attachment of attachments) {
    if (attachment.attachmentId === undefined) continue;
    content.push(
      attachment.kind === "image"
        ? { type: "image", attachmentId: attachment.attachmentId }
        : { type: "file", attachmentId: attachment.attachmentId },
    );
  }
  return content;
}

/** Empty text with no committed attachment is not a prompt DSH will accept. */
export function hasSendableContent(text: string, attachments: readonly DraftAttachment[]): boolean {
  return text.trim().length > 0 || attachments.some((attachment) => attachment.attachmentId !== undefined);
}
