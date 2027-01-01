import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
import { platformCanonicalJson } from "./platform-sign.js";
export const BOT_CAP_DSH_TIMELINE_READ = "bot/v1/dsh-timeline-read";
export const BOT_DSH_TIMELINE_METHOD = "session/timeline/summary";
export const BOT_DSH_TIMELINE_LOCATE_METHOD = "session/timeline/locate";
export const BOT_DSH_TIMELINE_SCHEMA_VERSION = 1;
export const BOT_DSH_TIMELINE_ERROR_CODES = [
    "capability/unavailable", "permission/denied", "dsh/target-changed", "dsh/host-offline",
    "dsh/result-unknown", "timeline/truncated", "timeline/not-found",
];
const id = (v) => typeof v === "string" && /^[\w.:@+-]{1,256}$/u.test(v);
const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const positive = (v) => platformInteger(v) && v > 0;
const nonNegative = (v) => platformInteger(v) && v >= 0;
const text = (max) => (v) => typeof v === "string" && v.length > 0 && v.length <= max && !/\0/u.test(v);
const choice = (...values) => (v) => typeof v === "string" && values.includes(v);
const arrayOf = (check, max = 256) => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const freshness = choice("fresh", "stale", "unknown", "revoked");
const bindingFields = (v) => ({
    accountId: id, nodeId: id, botId: id, spaceId: id, threadId: id, hostId: id,
    workspaceId: id, sessionId: id, grantEpoch: positive,
    policyRevision: positive, bindingRevision: positive,
    ...(typeof v === "object" && v !== null && Object.hasOwn(v, "requestId") ? { requestId: id } : {}),
});
const locateBinding = (v) => platformExact(v, bindingFields(v));
const binding = (v) => platformExact(v, { ...bindingFields(v), treeId: id });
export const isDshTimelineStage = (v) => typeof v === "string" && v.length <= 120
    && !!v.trim() && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(v);
const evidence = (v) => platformExact(v, {
    requestId: id, runId: digest, revision: positive, completed: x => typeof x === "boolean",
    ...(typeof v === "object" && v !== null && Object.hasOwn(v, "stage") ? { stage: isDshTimelineStage } : {}),
});
/** Digest advertised by the Timeline capability offer. */
export function botDshTimelineScopeDigest(input, sha256Hex) {
    return sha256Hex(platformCanonicalJson([
        "bot-dsh-timeline/v1", input.leaseId, input.accountId, input.nodeId, input.botId, input.spaceId,
        input.threadId, input.hostId, input.grantEpoch, input.policyRevision, input.authEpoch,
    ]));
}
export function botDshTimelineConnectionScopeDigest(authEpoch, offerScopeDigest, sha256Hex) {
    return sha256Hex(platformCanonicalJson(["bot-dsh-timeline-connection/v1", authEpoch, offerScopeDigest]));
}
const summary = (v) => platformExact(v, {
    schemaVersion: x => x === 1, taskId: id, attemptId: id, sessionId: id, treeId: id, title: text(256),
    status: choice("pending", "active", "paused", "blocked", "done", "unknown"),
    completedUnits: nonNegative, totalUnits: nonNegative,
    ...(typeof v === "object" && v !== null && Object.hasOwn(v, "weightedProgress")
        ? { weightedProgress: x => platformInteger(x) && x <= 10_000 } : {}),
    activeItems: arrayOf(id), pendingItems: arrayOf(id), pausedItems: arrayOf(id), blockedItems: arrayOf(id),
    recentResults: arrayOf(text(600), 32), observedAt: positive,
    ...(typeof v === "object" && v !== null && Object.hasOwn(v, "evidence") ? { evidence } : {}),
    ...(typeof v === "object" && v !== null && Object.hasOwn(v, "snapshotDigest") ? { snapshotDigest: digest } : {}),
    freshness, truncated: x => typeof x === "boolean",
});
export function parseDshTimelineSummaryRequest(v) {
    return platformParseData(v, value => platformExact(value, {
        schemaVersion: x => x === 1, taskId: id, attemptId: id, sourceRef: text(512), binding,
    }));
}
export function parseDshTimelineLocateRequest(v) {
    return platformParseData(v, value => platformExact(value, {
        schemaVersion: x => x === 1, binding: locateBinding,
    }));
}
export function parseDshTimelineLocateReply(v) {
    const parsed = platformParseData(v, value => platformExact(value, {
        schemaVersion: x => x === 1,
        sessionId: id,
        activeTreeId: x => x === null || id(x),
        treeIds: arrayOf(id, 128),
        ...(typeof value === "object" && value !== null && Object.hasOwn(value, "evidence") ? { evidence } : {}),
    }));
    if (!parsed)
        return null;
    if (new Set(parsed.treeIds).size !== parsed.treeIds.length)
        return null;
    if (parsed.activeTreeId !== null && !parsed.treeIds.includes(parsed.activeTreeId))
        return null;
    return parsed;
}
export function parseDshTimelineSummary(v) {
    const parsed = platformParseData(v, summary);
    if (!parsed)
        return null;
    if (parsed.truncated && (parsed.snapshotDigest !== undefined || parsed.weightedProgress !== undefined))
        return null;
    return parsed;
}
export function parseDshTimelineObservation(v) {
    const parsed = platformParseData(v, value => platformExact(value, {
        taskId: id, attemptId: id, sourceRef: text(512), summary, observedAt: positive, freshness,
        ...(typeof value === "object" && value !== null && Object.hasOwn(value, "snapshotDigest") ? { snapshotDigest: digest } : {}),
        truncated: x => typeof x === "boolean",
        ...(typeof value === "object" && value !== null && Object.hasOwn(value, "error") ? { error: choice(...BOT_DSH_TIMELINE_ERROR_CODES) } : {}),
    }));
    if (!parsed || parsed.summary.taskId !== parsed.taskId || parsed.summary.attemptId !== parsed.attemptId)
        return null;
    return parsed;
}
export function parseDshEvidenceRecord(v) {
    return platformParseData(v, value => platformExact(value, {
        evidenceId: id, taskId: id, attemptId: id, kind: choice("delivery", "execution", "timeline", "approval", "artifact", "finalization"),
        authority: choice("bot-runtime", "bridge", "dsh", "user", "gateway"), sourceRef: text(512), payloadDigest: digest, observedAt: positive,
    }));
}
export function parseDshHumanInteraction(v) {
    return platformParseData(v, value => platformExact(value, {
        interactionId: id, taskId: id, attemptId: id, kind: choice("approval", "question", "target-selection", "conflict"),
        expectedRevision: nonNegative, expiresAt: positive, status: choice("pending", "resolved", "expired", "revoked"),
        ...(typeof value === "object" && value !== null && Object.hasOwn(value, "workbenchRef") ? { workbenchRef: text(512) } : {}),
    }));
}
export function parseDshTaskFinalization(v) {
    return platformParseData(v, value => platformExact(value, {
        taskId: id, finalizationEvidenceRef: id, status: choice("completed", "failed", "cancelled", "unknown", "review-required"), finalizedAt: positive,
    }));
}
