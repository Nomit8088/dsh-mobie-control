import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_GROUP_MAX_ATTACHMENTS, BotError, type BotAttachmentRef } from "@dsh-mobile/protocol";
import { pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../attachments/picker.ts";
import type { AttachmentLimits, AttachmentUploadState, DraftAttachment } from "../attachments/types.ts";
import { groupErrorMessage, type BotGroupStore, type BotGroupTarget, type GroupAttachmentPolicy } from "../store/bot-group-store.ts";

export interface GroupAttachmentDraft {
  readonly draft: DraftAttachment;
  readonly ref?: BotAttachmentRef;
  readonly upload?: AttachmentUploadState;
}

export const GROUP_ATTACHMENT_LABELS: Readonly<Record<string, string>> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "text/plain": "文本",
  "text/markdown": "Markdown",
  "text/csv": "CSV",
  "application/json": "JSON",
  "application/pdf": "含文字的 PDF",
};

/** Same inference as the single-chat composer. */
export function inferGroupAttachmentMimeType(name: string, explicitMime?: string): string | null {
  if (explicitMime && (BOT_ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(explicitMime)) return explicitMime;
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

function failed(localId: string, error: string): AttachmentUploadState {
  return { localId, status: "failed", progress: 0, error };
}

/**
 * Personal-group composer attachments. Uploads run through the group route's anchor connection.
 * A user cancel removes the unfinished files; any other interruption keeps them as failed for retry.
 */
export function useGroupAttachments({ groupController, target, policy, notify }: {
  groupController: BotGroupStore;
  target: BotGroupTarget;
  policy: GroupAttachmentPolicy | null;
  notify: (message: string, tone: "warn" | "error") => void;
}) {
  const [items, setItems] = useState<readonly GroupAttachmentDraft[]>([]);
  const [uploading, setUploading] = useState(false);
  const operation = useRef<{ abort: AbortController; userCancelled: boolean } | null>(null);
  const pickerOpen = useRef(false);
  const mounted = useRef(true);
  const enabled = Boolean(policy) && !target.shared;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; operation.current?.abort.abort(); };
  }, []);
  // The anchor connection went away: stop the upload; the leftover drafts become retryable failures.
  useEffect(() => { if (!enabled) operation.current?.abort.abort(); }, [enabled]);

  const upload = useCallback(async (drafts: readonly DraftAttachment[]) => {
    if (!policy || target.shared || operation.current || !mounted.current) return;
    const current = { abort: new AbortController(), userCancelled: false };
    operation.current = current;
    setUploading(true);
    const live = () => mounted.current && !current.abort.signal.aborted;
    const patch = (localId: string, update: Partial<GroupAttachmentDraft>) => {
      if (mounted.current) setItems(list => list.map(item => item.draft.localId === localId ? { ...item, ...update } : item));
    };
    try {
      for (const item of drafts) {
        const { localId } = item;
        if (!live()) {
          if (!current.userCancelled && mounted.current) patch(localId, { upload: failed(localId, "连接已变更，请重试") });
          continue;
        }
        const mimeType = inferGroupAttachmentMimeType(item.name, item.mediaType);
        patch(localId, { upload: { localId, status: "uploading", progress: 0 } });
        try {
          if (!mimeType || !policy.mimeTypes.includes(mimeType)) throw new Error("当前 Bot 无法读取此格式");
          const bytes = await readAttachmentBytes(item);
          if (!live()) throw new BotError("turn/cancelled");
          const ref = await groupController.uploadAttachment(target, {
            fileName: item.name, mimeType, bytes, signal: current.abort.signal,
            onProgress: (sent, total) => patch(localId, { upload: { localId, status: "uploading", progress: sent / total } }),
          });
          patch(localId, { ref, draft: { ...item, attachmentId: ref.attachmentId }, upload: { localId, status: "uploaded", progress: 1 } });
        } catch (error) {
          if (current.userCancelled) continue;
          const reason = error instanceof BotError
            ? error.code === "turn/cancelled" || error.code === "authority/unavailable" ? "连接已变更，请重试" : groupErrorMessage(error)
            : error instanceof Error ? error.message : "附件上传失败";
          patch(localId, { upload: failed(localId, reason) });
        }
      }
    } finally {
      if (operation.current === current) operation.current = null;
      if (mounted.current) {
        setUploading(false);
        if (current.userCancelled) {
          const ids = new Set(drafts.map(item => item.localId));
          setItems(list => list.filter(item => item.ref || !ids.has(item.draft.localId)));
        }
      }
    }
  }, [groupController, policy, target]);

  const pick = useCallback(async (source: "library" | "files") => {
    if (!policy || target.shared || operation.current || pickerOpen.current) return;
    const remaining = BOT_GROUP_MAX_ATTACHMENTS - items.length;
    if (remaining <= 0) {
      notify(`单条消息最多添加 ${BOT_GROUP_MAX_ATTACHMENTS} 个附件`, "warn");
      return;
    }
    const limits: AttachmentLimits = { maxBytes: policy.maxBytes, chunkBytes: policy.chunkBytes, maxCount: BOT_GROUP_MAX_ATTACHMENTS, ttlMs: 300_000 };
    pickerOpen.current = true;
    try {
      const picked = await (source === "library" ? pickFromLibrary : pickFromFiles)({ limits, maxCount: remaining });
      if (!mounted.current) return;
      if (picked.error) notify(picked.error, "warn");
      if (!picked.attachments.length) return;
      setItems(list => [...list, ...picked.attachments.map(draft => ({ draft }))]);
      await upload(picked.attachments);
    } finally {
      pickerOpen.current = false;
    }
  }, [items.length, notify, policy, target.shared, upload]);

  const cancel = useCallback(() => {
    const current = operation.current;
    if (!current) return;
    current.userCancelled = true;
    current.abort.abort();
    notify("已取消上传", "warn");
  }, [notify]);

  const remove = useCallback((localId: string) => {
    setItems(list => list.filter(item => item.draft.localId !== localId));
  }, []);

  const retry = useCallback((draft: DraftAttachment) => {
    const { attachmentId: _stale, ...fresh } = draft;
    setItems(list => list.map(item => item.draft.localId === draft.localId ? { draft: fresh } : item));
    void upload([fresh]);
  }, [upload]);

  /** Drops the sent files and keeps anything added meanwhile. */
  const consume = useCallback((sent: readonly BotAttachmentRef[]) => {
    const ids = new Set(sent.map(ref => ref.attachmentId));
    setItems(list => list.filter(item => !item.ref || !ids.has(item.ref.attachmentId)));
  }, []);

  /** Uploaded refs no longer belong to the current anchor connection. */
  const expire = useCallback(() => {
    setItems(list => list.map(item => {
      if (!item.ref) return item;
      const { attachmentId: _stale, ...draft } = item.draft;
      return { draft, upload: failed(draft.localId, "附件已失效，请重试上传") };
    }));
  }, []);

  const refs = useMemo(() => items.flatMap(item => item.ref ? [item.ref] : []), [items]);
  const hasFailed = items.some(item => item.upload?.status === "failed");
  const failures = items.flatMap(item => item.upload?.status === "failed" ? [`「${item.draft.name}」${item.upload.error ?? "上传失败"}`] : []);
  return { items, refs, uploading, hasFailed, failures, enabled, pick, cancel, remove, retry, consume, expire };
}
