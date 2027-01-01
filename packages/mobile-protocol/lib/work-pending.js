import { ID_TOKEN_RE, positiveInt } from "./bot-fields.js";
import { isBotWorkThread } from "./bot-work.js";
import { platformExact } from "./platform.js";
import { PUSH_EVENT_LIFETIME_MS } from "./push.js";
const id = (v) => typeof v === 'string' && /^[\w.:@+-]{1,256}$/u.test(v);
const shortId = (v) => typeof v === 'string' && ID_TOKEN_RE.test(v);
const interactionKey = (v) => typeof v === 'string'
    && /^ik_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(v);
export function isBotWorkPendingEntry(value) {
    return platformExact(value, { kind: k => k === 'dispatch', threadId: isBotWorkThread, confirmId: id, revision: positiveInt })
        || platformExact(value, { kind: k => k === 'preview', threadId: isBotWorkThread,
            previewId: shortId, revision: positiveInt, originRef: shortId, originRevision: positiveInt })
        || platformExact(value, { kind: k => k === 'workbench', hostId: id, sessionId: id, interactionKey });
}
export function isDshWorkPendingList(value) {
    if (!Array.isArray(value) || value.length > 20)
        return false;
    const keys = new Set(), revisions = new Set();
    for (const item of value) {
        if (!platformExact(item, { kind: k => k === 'approval' || k === 'question', interactionKey,
            revision: positiveInt, createdAt: positiveInt, expiresAt: positiveInt }) || keys.has(item.interactionKey)
            || revisions.has(item.revision) || item.expiresAt <= item.createdAt
            || item.expiresAt - item.createdAt > PUSH_EVENT_LIFETIME_MS)
            return false;
        keys.add(item.interactionKey);
        revisions.add(item.revision);
    }
    return true;
}
