import { attachmentSizeError } from "./limits.ts";

export const LONG_TEXT_LIMIT = 4000;
export const PASTE_ATTACHMENT_MIN_CHARS = 200;

export type ComposerTextDecision =
  | { readonly kind: "accept"; readonly text: string }
  | { readonly kind: "convert-to-attachment"; readonly keepText: string; readonly attachmentText: string; readonly byteLength: number }
  | { readonly kind: "reject"; readonly reason: string };

/**
 * Extract the newly inserted substring between `previous` and `next` using common
 * prefix/suffix scanning so middle-of-draft pastes are preserved cleanly.
 */
export function extractInsertedText(previous: string, next: string): string {
  if (!previous) return next;
  let prefix = 0;
  const maxPrefix = Math.min(previous.length, next.length);
  while (prefix < maxPrefix && previous.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1;
  }
  let suffix = 0;
  const prevRem = previous.length - prefix;
  const nextRem = next.length - prefix;
  const maxSuffix = Math.min(prevRem, nextRem);
  while (
    suffix < maxSuffix
    && previous.charCodeAt(previous.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return next.slice(prefix, next.length - suffix);
}

/** Generate a readable local filename for auto-converted pasted text attachments. */
export function makePastedTextFilename(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `pasted-text-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.txt`;
}

/**
 * Decide whether an incoming composer text edit should be accepted directly,
 * converted into a `.txt` attachment (for oversized pastes), or rejected.
 */
export function evaluateComposerTextChange(
  previous: string,
  next: string,
  options: {
    limit?: number | undefined;
    allowAttachment: boolean;
    remainingAttachments: number;
    maxAttachmentBytes: number;
  },
): ComposerTextDecision {
  const limit = options.limit ?? LONG_TEXT_LIMIT;
  if (next.length <= limit) {
    return { kind: "accept", text: next };
  }
  const inserted = extractInsertedText(previous, next);
  const looksLikePaste = inserted.length >= PASTE_ATTACHMENT_MIN_CHARS || (previous.length === 0 && next.length > limit);
  if (!looksLikePaste) {
    return {
      kind: "reject",
      reason: options.allowAttachment
        ? `草稿最多可输入 ${limit} 个字符；粘贴长文本会自动转为 .txt 附件`
        : `草稿最多可输入 ${limit} 个字符，原输入已保留`,
    };
  }
  if (!options.allowAttachment) {
    return {
      kind: "reject",
      reason: `草稿最多可输入 ${limit} 个字符（此电脑未开放附件），原输入已保留`,
    };
  }
  if (options.remainingAttachments <= 0) {
    return {
      kind: "reject",
      reason: "附件数量已达上限，请先移除一个附件再粘贴长文本",
    };
  }
  const byteLength = new TextEncoder().encode(inserted).byteLength;
  if (byteLength > options.maxAttachmentBytes) {
    return {
      kind: "reject",
      reason: attachmentSizeError(byteLength, options.maxAttachmentBytes, "file") ?? "粘贴内容超过附件大小上限",
    };
  }
  return {
    kind: "convert-to-attachment",
    keepText: previous.length <= limit ? previous : previous.slice(0, limit),
    attachmentText: inserted,
    byteLength,
  };
}
