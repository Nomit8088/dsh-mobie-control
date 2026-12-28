import type { ConnectorAccessService } from "./connector-access.ts";
import type { BotConnectorActor, BotGoogleConnections } from "./google-connections.ts";
import type { BotMailConnections } from "./mail-connections.ts";
import type { ConnectorWriteCardBinding } from "./capabilities/google-writes.ts";

export interface PrivateConnectorReconcileDeps {
  readonly connectorAccess?: ConnectorAccessService;
  readonly google?: BotGoogleConnections;
  readonly mail?: BotMailConnections;
}

export type ConnectorReconcileOutcome = "succeeded" | "unknown" | "revoked";

export function parseConnectorWriteBinding(raw: string | undefined): ConnectorWriteCardBinding | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ConnectorWriteCardBinding>;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.kind !== "string" || typeof parsed.app !== "string" || typeof parsed.instance !== "string"
      || typeof parsed.service !== "string" || typeof parsed.action !== "string"
      || !parsed.snapshot || typeof parsed.snapshot !== "object") {
      return null;
    }
    return parsed as ConnectorWriteCardBinding;
  } catch {
    return null;
  }
}

export function canSeeConnectorWriteCard(
  connectorAccess: ConnectorAccessService | undefined,
  actor: BotConnectorActor,
  rawBinding: string | undefined,
): boolean {
  if (!connectorAccess) return false;
  const binding = parseConnectorWriteBinding(rawBinding);
  if (!binding) return false;
  return connectorAccess.matchesSnapshot(actor, binding.snapshot, binding.action, binding.resourceId);
}

/**
 * Pure-read reconciliation for `unknown` connector write executions.
 * - Never auto-resends any write.
 * - Checks original authorization snapshot first; if revoked, makes zero upstream calls.
 * - For Calendar delete_event: 404 alone NEVER confirms success (remains `unknown`).
 */
export async function reconcileConnectorWrite(
  deps: PrivateConnectorReconcileDeps,
  actor: BotConnectorActor,
  binding: ConnectorWriteCardBinding,
  assertAccess: () => void,
  signal: AbortSignal,
): Promise<ConnectorReconcileOutcome> {
  if (!deps.connectorAccess) return "revoked";
  if (!deps.connectorAccess.matchesSnapshot(actor, binding.snapshot, binding.action, binding.resourceId)) {
    return "revoked";
  }

  if (binding.kind === "google_calendar" && deps.google) {
    const rec = binding.reconcile;
    const action = typeof rec.action === "string" ? rec.action : binding.action;
    const eventId = typeof rec.eventId === "string" ? rec.eventId : undefined;
    if (!eventId) return "unknown";

    // Deletion cannot be proven solely from a 404 (could have been deleted externally or never existed).
    if (action === "delete_event") {
      return "unknown";
    }

    try {
      const meta = await deps.google.inspectCalendarEvent(actor, eventId, assertAccess, {
        signal,
        approvedSnapshot: binding.snapshot,
      });
      if (!meta) return "unknown";

      if (action === "create_event") {
        const expectedSummary = typeof rec.expectedSummary === "string" ? rec.expectedSummary : undefined;
        const expectedStart = typeof rec.expectedStart === "string" ? rec.expectedStart : undefined;
        const expectedEnd = typeof rec.expectedEnd === "string" ? rec.expectedEnd : undefined;
        if (
          meta.id === eventId
          && (!expectedSummary || meta.summary === expectedSummary)
          && (!expectedStart || meta.start === expectedStart)
          && (!expectedEnd || meta.end === expectedEnd)
        ) {
          return "succeeded";
        }
        return "unknown";
      }

      if (action === "update_event") {
        const beforeEtag = typeof rec.beforeEtag === "string" ? rec.beforeEtag : undefined;
        const expectedSummary = typeof rec.expectedSummary === "string" ? rec.expectedSummary : undefined;
        const expectedStart = typeof rec.expectedStart === "string" ? rec.expectedStart : undefined;
        const expectedEnd = typeof rec.expectedEnd === "string" ? rec.expectedEnd : undefined;
        if (
          meta.id === eventId
          && beforeEtag
          && meta.etag !== beforeEtag
          && (!expectedSummary || meta.summary === expectedSummary)
          && (!expectedStart || meta.start === expectedStart)
          && (!expectedEnd || meta.end === expectedEnd)
        ) {
          return "succeeded";
        }
        return "unknown";
      }
    } catch {
      return "unknown";
    }
  }

  // Gmail reconciliation: NEVER escalate scope to read if gmail.readonly wasn't granted.
  // Without an exact upstream receipt or verified read-only match, keep `unknown`.
  if (binding.kind === "google_gmail") {
    return "unknown";
  }

  // Google Drive update reconciliation via pure-read file metadata (version / modifiedTime).
  if (binding.kind === "google_drive" && deps.google) {
    const rec = binding.reconcile;
    const action = typeof rec.action === "string" ? rec.action : binding.action;
    const fileId = typeof rec.fileId === "string" ? rec.fileId : undefined;
    const beforeVersion = typeof rec.beforeVersion === "string" ? rec.beforeVersion : undefined;
    const beforeModifiedTime = typeof rec.beforeModifiedTime === "string" ? rec.beforeModifiedTime : undefined;
    if (action !== "update_file" || !fileId) return "unknown";
    try {
      const meta = await deps.google.inspectDriveFile(actor, fileId, assertAccess, { signal });
      if (!meta) return "unknown";
      const versionChanged = (beforeVersion && meta.version && meta.version !== beforeVersion)
        || (beforeModifiedTime && meta.modifiedTime && meta.modifiedTime !== beforeModifiedTime);
      const expectedName = typeof rec.expectedName === "string" ? rec.expectedName : undefined;
      if (versionChanged && (!expectedName || meta.name === expectedName)) {
        return "succeeded";
      }
      return "unknown";
    } catch {
      return "unknown";
    }
  }

  // QQ Mail pure-read reconciliation (EXAMINE + BODY.PEEK):
  // - mark_read / mark_unread verify folder + UIDVALIDITY + UID + \Seen flag
  // - send stays `unknown` when SMTP response was lost (NEVER auto-resends!)
  if (binding.kind === "qq_mail" && deps.mail) {
    const rec = binding.reconcile;
    const action = typeof rec.action === "string" ? rec.action : binding.action;
    if (action !== "mark_read" && action !== "mark_unread") return "unknown";
    const uid = typeof rec.uid === "number" ? rec.uid : undefined;
    const folder = typeof rec.folder === "string" ? rec.folder : undefined;
    const expectedUidValidity = typeof rec.uidValidity === "number" ? rec.uidValidity : undefined;
    if (!uid) return "unknown";
    try {
      const res = await deps.mail.executeForActor(
        actor,
        { action: "read", provider: "qq", uid, ...(folder ? { folder } : {}) },
        assertAccess,
        { signal, readOnlyOnly: true, scene: "private" },
      );
      if (res.action !== "read") return "unknown";
      if (expectedUidValidity !== undefined && res.message.uidValidity !== expectedUidValidity) return "unknown";
      const expectedUnseen = action === "mark_unread";
      return res.message.unseen === expectedUnseen ? "succeeded" : "unknown";
    } catch {
      return "unknown";
    }
  }

  return "unknown";
}
