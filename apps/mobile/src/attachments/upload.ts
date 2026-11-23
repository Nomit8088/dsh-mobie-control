/**
 * Managed attachment upload (protocol §5.10).
 *
 * `begin` is idempotent: a retry with the same `uploadId` resumes at `nextIndex`
 * instead of sending bytes the bridge already staged. The phone never exceeds
 * the chunk size from `begin`, the hello limit, or the 96 KiB frame budget.
 */
import { base64Encode, type UploadedAttachment } from "@dsh-mobile/protocol";
import { isAttachmentLocalId } from "./limits.ts";
import { nextReceived, splitIntoChunks, uploadChunkBytes } from "./bytes.ts";
import type { AttachmentUploadState, DraftAttachment } from "./types.ts";

export class AttachmentUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentUploadError";
  }
}

export type AttachmentUploadMethod = "attachment/begin" | "attachment/chunk" | "attachment/commit" | "attachment/abort";

export async function runAttachmentUpload(input: {
  sessionId: string;
  draft: DraftAttachment;
  bytes: Uint8Array;
  limitChunkBytes: number;
  request: (method: AttachmentUploadMethod, args: Record<string, unknown>) => Promise<unknown>;
  isAborted?: () => boolean;
  onProgress?: (state: AttachmentUploadState) => void;
  /** Recover a commit whose response was lost without resending attachment bytes. */
  recoverCommit?: boolean;
}): Promise<UploadedAttachment> {
  const { draft, bytes } = input;
  if (!isAttachmentLocalId(draft.localId) || bytes.length !== draft.byteLength || draft.byteLength <= 0) {
    throw new AttachmentUploadError("附件内容与声明不一致");
  }
  const report = (status: AttachmentUploadState["status"], progress: number, extra: Partial<AttachmentUploadState> = {}) => {
    input.onProgress?.({ localId: draft.localId, status, progress, ...extra });
  };
  report("uploading", 0);
  let began: unknown;
  try {
    began = await input.request("attachment/begin", {
      uploadId: draft.localId,
      sessionId: input.sessionId,
      kind: draft.kind,
      ...(draft.name.length > 0 ? { name: draft.name } : {}),
      ...(draft.mediaType !== undefined ? { mediaType: draft.mediaType } : {}),
      byteLength: draft.byteLength,
    });
  } catch (error) {
    if (!input.recoverCommit || !(error instanceof Error) || !("code" in error) || error.code !== "attachment/conflict") throw error;
    const receipt = await input.request("attachment/commit", { uploadId: draft.localId });
    if (!isUploaded(receipt, draft)) throw error;
    report("uploaded", 1, { attachmentId: receipt.attachmentId });
    return receipt;
  }
  if (!isBegin(began)) throw new AttachmentUploadError("附件上传无法开始");
  const chunks = splitIntoChunks(bytes, uploadChunkBytes(began.chunkBytes, input.limitChunkBytes));
  if (began.nextIndex > chunks.length) throw new AttachmentUploadError("附件上传进度无效");
  let received = Math.min(began.received, draft.byteLength);
  for (let index = began.nextIndex; index < chunks.length; index += 1) {
    if (input.isAborted?.() === true) return abort(input, "上传已取消");
    const chunk = chunks[index]!;
    const staged = await input.request("attachment/chunk", {
      uploadId: draft.localId, index, data: base64Encode(chunk),
    });
    if (!isChunk(staged) || staged.nextIndex !== index + 1) throw new AttachmentUploadError("附件分片未被接受");
    received = nextReceived(received, chunk.length, draft.byteLength);
    report("uploading", received / draft.byteLength);
  }
  if (input.isAborted?.() === true) return abort(input, "上传已取消");
  const committed = await input.request("attachment/commit", { uploadId: draft.localId });
  if (!isUploaded(committed, draft)) throw new AttachmentUploadError("附件提交结果无效");
  report("uploaded", 1, { attachmentId: committed.attachmentId });
  return committed;
}

async function abort(input: { draft: DraftAttachment; request: (method: AttachmentUploadMethod, args: Record<string, unknown>) => Promise<unknown>; onProgress?: (state: AttachmentUploadState) => void }, error: string): Promise<never> {
  await input.request("attachment/abort", { uploadId: input.draft.localId }).catch(() => undefined);
  input.onProgress?.({ localId: input.draft.localId, status: "failed", progress: 0, error });
  throw new AttachmentUploadError(error);
}

function isBegin(value: unknown): value is { received: number; nextIndex: number; chunkBytes: number } {
  const row = record(value);
  return Number.isSafeInteger(row?.received) && (row?.received as number) >= 0
    && Number.isSafeInteger(row?.nextIndex) && (row?.nextIndex as number) >= 0
    && Number.isSafeInteger(row?.chunkBytes) && (row?.chunkBytes as number) > 0;
}

function isChunk(value: unknown): value is { nextIndex: number } {
  const row = record(value);
  return Number.isSafeInteger(row?.nextIndex) && (row?.nextIndex as number) >= 0;
}

function isUploaded(value: unknown, draft: DraftAttachment): value is UploadedAttachment {
  const row = record(value);
  return typeof row?.attachmentId === "string" && row.attachmentId.length > 0
    && row.kind === draft.kind
    && typeof row.name === "string"
    && Number.isSafeInteger(row.byteLength)
    && Number.isSafeInteger(row.expiresAt);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}
