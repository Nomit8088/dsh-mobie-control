import { BOT_TASK_EXPORT_MAX_BYTES, parseBotTaskInputAttachments } from "@dsh-mobile/protocol";
import { inspectCordisTaskEvents } from "./task-cordis-host.js";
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
    const events = session.snapshotEvents?.(0);
    const current = authority.recheck();
    if (!durableScope(current) || scopeKey(current) !== original.scope || current.sessionId !== session.id)
        return "unknown";
    // Forked history and partial snapshots need a separate provenance check.
    if (!events || events.length !== session.seq || session.inheritedEventCount !== 0)
        return "associated";
    const trace = inspectCordisTaskEvents(events, original.requestId, original.textDigest);
    if (!trace.messageId || trace.status === "corrupted")
        return "associated";
    let inserted = false, claimed = false, recorded = false;
    let turn;
    const seen = new Set();
    for (const { type, data, seq } of events) {
        if (type === "turn/start") {
            if (turn !== undefined || typeof data.turn !== "number" || seen.has(data.turn))
                return "associated";
            turn = data.turn;
            seen.add(turn);
        }
        else if (type === "turn/end") {
            if (turn === undefined || turn !== data.turn)
                return "associated";
            turn = undefined;
        }
        const messages = type === "agent/inbox/spliced" ? data.inserted
            : type === "user/message" ? [data] : [];
        for (const message of messages) {
            if (!message)
                return "associated";
            if (message.source?.rpcId !== original.requestId && message.id !== trace.messageId)
                continue;
            const parts = message.content;
            if (message.id !== trace.messageId || message.source?.kind !== "user" || message.source.rpcId !== original.requestId
                || !Array.isArray(parts) || parts.length !== files.length + 1 || parts[0]?.type !== "text"
                || typeof parts[0].text !== "string" || files.some((file, i) => {
                const part = parts[i + 1];
                return part?.type !== "file" || part.attachment?.attachmentId !== `sha256:${file.digest}`
                    || part.attachment.bytes !== file.bytes;
            }))
                return "associated";
            if (type === "user/message") {
                if (!inserted || recorded || turn === undefined || String(turn) !== trace.turnId)
                    return "associated";
                const prior = inspectCordisTaskEvents(events.slice(0, seq), original.requestId, original.textDigest);
                if (prior.status !== "running" || prior.turnId !== trace.turnId)
                    return "associated";
                recorded = true;
                claimed = trace.turnId === original.turnId;
            }
            else {
                if (inserted || data.target !== "next-turn")
                    return "associated";
                inserted = true;
            }
        }
    }
    if (!inserted || (original.turnId !== undefined && trace.turnId !== original.turnId))
        return "associated";
    return claimed ? "turn-match" : "inbox-match";
}
