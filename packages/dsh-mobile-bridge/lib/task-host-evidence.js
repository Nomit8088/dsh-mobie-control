import { BOT_TASK_EXPORT_MAX_BYTES, parseBotTaskInputAttachments } from "@dsh-mobile/protocol";
import { snapshotTaskSession, traceTaskInput } from "./task-host-trace.js";
import { durableScope, scopeKey } from "./task-input-receipts.js";
/** Local diagnostic only. The original command and session must come from trusted stores.
 * A byte match cannot identify an upload receipt, prove reading or authorize release. */
export function observeTaskFiles(store, authority, session, original) {
    const binding = authority.recheck();
    if (!durableScope(binding) || scopeKey(binding) !== original.scope || binding.sessionId !== session.id)
        return "unknown";
    const files = parseBotTaskInputAttachments(original.attachments);
    if (!files?.length || files.reduce((n, f) => n + f.bytes, 0) > BOT_TASK_EXPORT_MAX_BYTES)
        return "unknown";
    const rows = store.receiptEvidence(authority, original);
    if (rows.length !== files.length || rows.some((row, i) => {
        const file = files[i];
        return row.evidence !== "associated" || row.associatedAt === null || row.referenceId !== file.referenceId
            || row.attachmentRef !== file.attachmentRef || row.digest !== file.digest || row.bytes !== file.bytes;
    }))
        return "unknown";
    const events = snapshotTaskSession(session, binding.sessionId);
    const current = authority.recheck();
    if (!durableScope(current) || scopeKey(current) !== original.scope || current.sessionId !== session.id)
        return "unknown";
    // Revocation can invalidate the receipt while the session snapshot is being taken.
    const latest = store.receiptEvidence(authority, original);
    if (latest.length !== rows.length || latest.some((row, i) => row.attachmentRef !== rows[i].attachmentRef
        || row.associatedAt !== rows[i].associatedAt || row.bytes !== rows[i].bytes || row.digest !== rows[i].digest
        || row.referenceId !== rows[i].referenceId || row.evidence !== "associated"))
        return "unknown";
    // Forked history and partial snapshots need a separate provenance check.
    if (!events || events.length !== session.seq || session.inheritedEventCount !== 0)
        return "associated";
    const trace = traceTaskInput(events, original.requestId, original.textDigest, 0, files);
    if (!trace.messageId || (original.turnId !== undefined && trace.turnId !== original.turnId))
        return "associated";
    return trace.turnId !== undefined && trace.turnId === original.turnId ? "turn-match" : "inbox-match";
}
