/**
 * Composer draft persisted per managed scope and session.
 *
 * Attachments keep only the committed `attachmentId` plus enough display
 * metadata to restore the chip. Local thumbnail URIs are not written.
 */

export interface PersistedDraftAttachment {
  readonly attachmentId: string;
  readonly kind: "image" | "file";
  readonly name?: string;
}

export interface PersistedDraft {
  readonly text: string;
  readonly attachments: readonly PersistedDraftAttachment[];
}

export function draftKey(scopeKey: string, sessionId: string): string {
  return `platform-draft/${encodeURIComponent(scopeKey)}/${encodeURIComponent(sessionId)}`;
}

export function encodeDraft(draft: PersistedDraft): string {
  return JSON.stringify({ text: draft.text, attachments: draft.attachments });
}

export function parseDraft(raw: string | null): PersistedDraft | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as { text?: unknown; attachments?: unknown };
    if (typeof value.text !== "string" || value.text.length > 4000 || !Array.isArray(value.attachments)) return null;
    const attachments: PersistedDraftAttachment[] = [];
    for (const row of value.attachments) {
      if (typeof row !== "object" || row === null) return null;
      const item = row as { attachmentId?: unknown; kind?: unknown; name?: unknown };
      if ((item.kind !== "image" && item.kind !== "file") || typeof item.attachmentId !== "string"
        || item.attachmentId.length === 0 || item.attachmentId.length > 200) return null;
      if (item.name !== undefined && typeof item.name !== "string") return null;
      attachments.push({ attachmentId: item.attachmentId, kind: item.kind, ...(item.name === undefined ? {} : { name: item.name }) });
    }
    if (attachments.length > 8) return null;
    if (value.text.length === 0 && attachments.length === 0) return null;
    return { text: value.text, attachments };
  } catch {
    return null;
  }
}
