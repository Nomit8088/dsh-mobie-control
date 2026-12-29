function sameAttendeeList(actual, expected) {
    const norm = (list) => [...new Set(list.map(e => e.trim().toLowerCase()).filter(Boolean))].sort();
    const a = norm(actual);
    const b = norm(expected);
    return a.length === b.length && a.every((v, idx) => v === b[idx]);
}
function readStringArray(value) {
    return Array.isArray(value) && value.every(v => typeof v === "string") ? value : undefined;
}
export function parseConnectorWriteBinding(raw) {
    if (!raw)
        return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object")
            return null;
        if (typeof parsed.kind !== "string" || typeof parsed.app !== "string" || typeof parsed.instance !== "string"
            || typeof parsed.service !== "string" || typeof parsed.action !== "string"
            || !parsed.snapshot || typeof parsed.snapshot !== "object") {
            return null;
        }
        return parsed;
    }
    catch {
        return null;
    }
}
export function canSeeConnectorWriteCard(connectorAccess, actor, rawBinding) {
    if (!connectorAccess)
        return false;
    const binding = parseConnectorWriteBinding(rawBinding);
    if (!binding)
        return false;
    return connectorAccess.matchesSnapshot(actor, binding.snapshot, binding.action, binding.resourceId);
}
/**
 * Pure-read reconciliation for `unknown` connector write executions.
 * - Never auto-resends any write.
 * - Checks original authorization snapshot first; if revoked, makes zero upstream calls.
 * - For Calendar delete_event: 404 alone NEVER confirms success (remains `unknown`).
 */
export async function reconcileConnectorWrite(deps, actor, binding, assertAccess, signal) {
    if (!deps.connectorAccess)
        return "revoked";
    if (!deps.connectorAccess.matchesSnapshot(actor, binding.snapshot, binding.action, binding.resourceId)) {
        return "revoked";
    }
    if (binding.kind === "google_calendar" && deps.google) {
        const rec = binding.reconcile;
        const action = typeof rec.action === "string" ? rec.action : binding.action;
        const eventId = typeof rec.eventId === "string" ? rec.eventId : undefined;
        if (!eventId)
            return "unknown";
        // Deletion cannot be proven solely from a 404 (could have been deleted externally or never existed).
        if (action === "delete_event") {
            return "unknown";
        }
        try {
            const meta = await deps.google.inspectCalendarEvent(actor, eventId, assertAccess, {
                signal,
                approvedSnapshot: binding.snapshot,
            });
            if (!meta || meta.id !== eventId)
                return "unknown";
            const expectedAttendees = readStringArray(rec.expectedAttendees);
            if (expectedAttendees !== undefined) {
                if (!sameAttendeeList(meta.attendees, expectedAttendees))
                    return "unknown";
            }
            else if (action === "create_event" || rec.expectedAttendees !== undefined) {
                return "unknown";
            }
            if (rec.expectedTimeZone !== undefined) {
                // A PATCH applies the zone to the explicitly supplied bounds only. Both must match
                // when both were approved, even if their UTC offsets happen to be identical.
                if (typeof rec.expectedTimeZone !== "string" || !rec.expectedTimeZone
                    || (!rec.expectedStart && !rec.expectedEnd)
                    || (rec.expectedStart && meta.startTimeZone !== rec.expectedTimeZone)
                    || (rec.expectedEnd && meta.endTimeZone !== rec.expectedTimeZone))
                    return "unknown";
            }
            if ((rec.expectedLocation !== undefined && (meta.location ?? "") !== rec.expectedLocation)
                || (rec.expectedDescription !== undefined && (meta.description ?? "") !== rec.expectedDescription))
                return "unknown";
            if (action === "create_event") {
                // Only a freshly generated per-operation deterministic cetus* eventId uniquely proves THIS create succeeded.
                if (!/^cetus[a-v0-9]{20,}$/u.test(eventId))
                    return "unknown";
                const expectedSummary = typeof rec.expectedSummary === "string" ? rec.expectedSummary : undefined;
                const expectedStart = typeof rec.expectedStart === "string" ? rec.expectedStart : undefined;
                const expectedEnd = typeof rec.expectedEnd === "string" ? rec.expectedEnd : undefined;
                if (expectedSummary
                    && expectedStart
                    && expectedEnd
                    && meta.summary === expectedSummary
                    && meta.start === expectedStart
                    && meta.end === expectedEnd) {
                    return "succeeded";
                }
                return "unknown";
            }
            if (action === "update_event") {
                // NEVER rely on ETag, updated time, or field equality alone (another user may have edited the event).
                // Require our unique per-operation private marker (`extendedProperties.private.cetusWriteId`) AND
                // verify EVERY changed field recorded in the approval binding (including attendees / empty attendees!).
                const beforeEtag = typeof rec.beforeEtag === "string" ? rec.beforeEtag : undefined;
                const writeToken = typeof rec.writeToken === "string" ? rec.writeToken : undefined;
                const expectedSummary = typeof rec.expectedSummary === "string" ? rec.expectedSummary : undefined;
                const expectedStart = typeof rec.expectedStart === "string" ? rec.expectedStart : undefined;
                const expectedEnd = typeof rec.expectedEnd === "string" ? rec.expectedEnd : undefined;
                if (beforeEtag
                    && writeToken && writeToken.length >= 16
                    && meta.cetusWriteId === writeToken
                    && meta.etag !== beforeEtag
                    && (!expectedSummary || meta.summary === expectedSummary)
                    && (!expectedStart || meta.start === expectedStart)
                    && (!expectedEnd || meta.end === expectedEnd)) {
                    return "succeeded";
                }
                return "unknown";
            }
        }
        catch {
            return "unknown";
        }
    }
    // Gmail reconciliation: NEVER escalate scope to read if gmail.readonly wasn't granted.
    // Without an exact upstream receipt or unique per-operation proof, keep `unknown`.
    if (binding.kind === "google_gmail") {
        return "unknown";
    }
    // Google Drive reconciliation: NEVER infer success from version, modifiedTime, or name changes alone.
    // Without unique per-operation cryptographic proof persisted atomically, keep `unknown`.
    if (binding.kind === "google_drive") {
        return "unknown";
    }
    // QQ Mail reconciliation: IMAP \Seen flag or folder state can be changed by other mail clients,
    // and SMTP has no idempotent unique receipt. Without unique per-operation proof, keep `unknown`.
    if (binding.kind === "qq_mail") {
        return "unknown";
    }
    return "unknown";
}
