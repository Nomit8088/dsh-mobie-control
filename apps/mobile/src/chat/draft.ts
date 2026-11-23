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
  readonly skill?: string;
}

export function isDraftSkillName(name: unknown): name is string {
  return typeof name === "string" && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

export function composerPrompt(text: string, skill?: string): string {
  const body = text.trim();
  return skill === undefined ? body : `/${skill}${body ? `\n${body}` : ""}`;
}

export function draftKey(scopeKey: string, sessionId: string): string {
  return `platform-draft/${encodeURIComponent(scopeKey)}/${encodeURIComponent(sessionId)}`;
}

export function encodeDraft(draft: PersistedDraft, loginSessionId?: string): string {
  return JSON.stringify({ text: draft.text, attachments: draft.attachments, skill: draft.skill, loginSessionId });
}

export function parseDraft(raw: string | null): PersistedDraft | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as { text?: unknown; attachments?: unknown; skill?: unknown };
    if (typeof value.text !== "string" || value.text.length > 4000 || !Array.isArray(value.attachments)) return null;
    const skill = isDraftSkillName(value.skill) ? value.skill : undefined;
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
    if (value.text.length === 0 && attachments.length === 0 && skill === undefined) return null;
    return { text: value.text, attachments, ...(skill === undefined ? {} : { skill }) };
  } catch {
    return null;
  }
}
