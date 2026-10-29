/**
 * Composer-side attachment draft state.
 *
 * This hook is deliberately UI-local: it owns the picked drafts and the dock's
 * open/busy state, and it defers every byte-level concern (picking, uploads,
 * retry) to `src/attachments/*` and the app store. In particular:
 *
 * - `pick()` calls the picker module and merges the result up to `maxCount`,
 *   de-duplicating by `localId` (a re-pick must never double-send one file).
 * - `effectiveAttachments` re-attaches the store's committed `attachmentId` for
 *   every draft that finished uploading. A prompt retry after a dropped
 *   connection then cites the already-staged bridge upload instead of asking
 *   for the bytes again.
 * - The host's `attachment` capability gates opening the dock and the picker;
 *   an unsupported host gets one toast instead of a dead button.
 */
import { useMemo, useRef, useState } from "react";

import type {
  AttachmentLimits,
  AttachmentUploadState,
  DraftAttachment,
} from "../../attachments/types.ts";
import { pickFromCamera, pickFromFiles, pickFromLibrary } from "../../attachments/picker.ts";

export type AttachmentSource = "camera" | "library" | "files";

export interface UseAttachmentDraftOptions {
  /** Host advertises the `attachment` capability. */
  capability: boolean;
  /** Limits announced by the bridge (`hello_ok.limits`). */
  limits: AttachmentLimits;
  /** Max drafts allowed in one prompt (protocol caps it at 6). */
  maxCount: number;
  /** Store-owned upload progress keyed by `localId`. */
  uploads?: Record<string, AttachmentUploadState>;
  /** Localized errors: picker failure, over-limit, or unsupported host. */
  onError?: (message: string) => void;
}

export interface AttachmentDraftController {
  attachments: DraftAttachment[];
  /** Drafts with the store's committed `attachmentId` merged back in. */
  effectiveAttachments: DraftAttachment[];
  /** True while the inline attachment dock is expanded. */
  open: boolean;
  /** True while a native picker is in flight. */
  busy: boolean;
  /** No more drafts fit in one prompt. */
  atLimit: boolean;
  toggle(): void;
  close(): void;
  pick(source: AttachmentSource): Promise<void>;
  remove(localId: string): void;
  clear(): void;
  /** Restore a first-send draft when the home composer opens the chat screen. */
  restore(attachments: readonly DraftAttachment[]): void;
}

export function useAttachmentDraft({
  capability,
  limits,
  maxCount,
  uploads,
  onError,
}: UseAttachmentDraftOptions): AttachmentDraftController {
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Guards against a double tap opening two native pickers in the same tick
  // (state updates are async, so `busy` cannot be the re-entrancy guard alone).
  const pickingRef = useRef(false);
  const revisionRef = useRef(0);

  const effectiveAttachments = useMemo(
    () =>
      attachments.map((attachment) => {
        const committed = uploads?.[attachment.localId]?.attachmentId;
        if (committed === undefined || committed === attachment.attachmentId) return attachment;
        // The store's commit is the source of truth for what the bridge will
        // accept, so a retry cites it even if the draft copy is absent/stale.
        return { ...attachment, attachmentId: committed };
      }),
    [attachments, uploads],
  );

  function toggle(): void {
    if (!capability) {
      onError?.("这台电脑不支持附件发送");
      return;
    }
    setOpen((value) => !value);
  }

  function close(): void {
    setOpen(false);
  }

  function restore(next: readonly DraftAttachment[]): void {
    revisionRef.current += 1;
    pickingRef.current = false;
    setBusy(false);
    setAttachments([...next]);
  }

  function clear(): void {
    restore([]);
  }

  function remove(localId: string): void {
    setAttachments((current) => current.filter((attachment) => attachment.localId !== localId));
  }

  async function pick(source: AttachmentSource): Promise<void> {
    if (!capability) {
      onError?.("这台电脑不支持附件发送");
      return;
    }
    if (pickingRef.current) return;
    // The picker treats `maxCount` as the remaining slots, so it can size the
    // multi-select sheet and reject partial selections with an accurate message.
    const remaining = Math.max(0, maxCount - attachments.length);
    if (remaining === 0) {
      onError?.(`最多只能添加 ${String(maxCount)} 个附件`);
      return;
    }
    pickingRef.current = true;
    const revision = revisionRef.current;
    setBusy(true);
    try {
      const picker = source === "camera" ? pickFromCamera : source === "library" ? pickFromLibrary : pickFromFiles;
      const result = await picker({ limits, maxCount: remaining });
      if (revisionRef.current !== revision) return;
      if (result.error !== undefined && result.error.length > 0) onError?.(result.error);
      const picked = result.attachments;
      if (picked.length === 0) return;
      // Picks are serialized by `pickingRef`, so the closure snapshot is still
      // the current draft list when the native picker resolves.
      const seen = new Set(attachments.map((attachment) => attachment.localId));
      const fresh = picked.filter((attachment) => !seen.has(attachment.localId));
      if (fresh.length > remaining) onError?.(`最多只能添加 ${String(maxCount)} 个附件`);
      if (fresh.length > 0) {
        setAttachments([...attachments, ...fresh.slice(0, remaining)]);
      }
    } catch {
      // The picker contract says it never throws; this is the last-resort net
      // so a native module surprise surfaces as a toast instead of a dead tap.
      if (revisionRef.current === revision) onError?.("无法打开选择器，请重试");
    } finally {
      if (revisionRef.current === revision) {
        pickingRef.current = false;
        setBusy(false);
      }
    }
  }

  return {
    attachments,
    effectiveAttachments,
    open,
    busy,
    atLimit: attachments.length >= maxCount,
    toggle,
    close,
    pick,
    remove,
    clear,
    restore,
  };
}
