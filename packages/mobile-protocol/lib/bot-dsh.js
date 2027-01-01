import { platformParseData } from "./platform-data.js";
import { platformCanonicalJson } from "./platform-sign.js";
import { isBotNodeId, isPlatformBase64url, parsePlatformSigned, platformExact, platformInteger, } from "./platform.js";
import { isTailnetHost } from "./tailnet.js";
import { utf8 } from "./util.js";
import { BOT_CAP_DSH_TIMELINE_READ } from "./bot-dsh-timeline.js";
import { BOT_DSH_CONFIG, parseBotDshConfigSignedLease } from "./bot-dispatch-config.js";
import { isDshWorkPendingList } from "./work-pending.js";
import { isDshWorkSettlement } from "./work-observation.js";
export const BOT_DSH_PATH = "/mobile/bot-v1";
export const BOT_CAP_DSH_DISPATCH = "bot/v1/dsh-dispatch";
export const PLATFORM_APP_BOT_DSH_HOSTS_PATH = "/api/v1/app/bot-dsh/hosts";
export const PLATFORM_APP_BOT_DSH_GRANTS_PATH = "/api/v1/app/bot-dsh/grants";
export const PLATFORM_BOT_NODE_DSH_LEASES_PATH = "/api/v1/bot-nodes/dsh-leases";
export const BOT_DSH_MAX_HOSTS = 256;
export const BOT_DSH_MAX_RECEIPTS_PER_TURN = 8;
export const BOT_DSH_OBSERVE = 'coord/observe-v1';
export const BOT_DSH_OBSERVE_HEADER = 'x-cetus-observe';
export const BOT_DSH_WORK_OBSERVE = 'coord/work-observe-v1';
export const BOT_DSH_WORK_OBSERVE_HEADER = 'x-cetus-work-observe';
export const BOT_DSH_WORK_DETAIL = 'work/detail-v1';
export const BOT_DSH_WORK_DETAIL_HEADER = 'x-cetus-work-detail';
export const BOT_DSH_TIMELINE_HEADER = 'x-cetus-dsh-timeline-read';
export const BOT_DSH_KNOWLEDGE = "knowledge/host-v1";
export const BOT_DSH_KNOWLEDGE_HEADER = "x-cetus-knowledge-host";
export const BOT_DSH_KNOWLEDGE_METHOD = "knowledge/host";
export const BOT_DSH_METHODS = [
    "workspace/list", "session/list", "session/list/page", "session/search", "session/history",
    "session/activity", "session/settings/get", "pending/snapshot", "session/create", "session/send", "session/stop", "personal/control", "coord/observe",
    "session/timeline/summary", "session/timeline/locate",
];
const version = (v) => v === 1;
const positive = (v) => platformInteger(v) && v > 0;
const hostId = (v) => typeof v === "string" && /^h_[a-f0-9]{32}$/u.test(v);
const accountId = (v) => typeof v === "string" && v.startsWith("acc_") && isPlatformBase64url(v.slice(4), 16);
const registrationId = (v) => typeof v === "string" && v.startsWith("reg_") && isPlatformBase64url(v.slice(4), 16);
const shortText = (v) => typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const pin = (v) => isPlatformBase64url(v, 32);
const nonce = (v) => isPlatformBase64url(v, 32);
const proof = (v) => isPlatformBase64url(v, 64);
const boolean = (v) => typeof v === "boolean";
const hostLabel = { hostId, displayName: shortText, displayAlias: (v) => v === null || shortText(v) };
/** Canonical pinned Bridge target. Relay mode adds a DNS-only constraint at the dialer. */
export function parseBotDshEndpoint(value) {
    if (typeof value !== "string" || value.length > 512)
        return null;
    try {
        const url = new URL(value);
        return url.protocol === "wss:" && !url.username && !url.password && isTailnetHost(url.hostname)
            && value === `${url.origin}${BOT_DSH_PATH}` ? value : null;
    }
    catch {
        return null;
    }
}
export const checkBotDshHostSummary = (v) => platformExact(v, {
    ...hostLabel, grantEpoch: positive, tailnetEndpoint: value => parseBotDshEndpoint(value) !== null, tlsSpkiSha256B64: pin,
});
const checkGrantView = (v) => platformExact(v, {
    ...hostLabel, status: value => value === "enabled" || value === "revoked",
    grantEpoch: platformInteger, revision: platformInteger,
}) && (v.status === "revoked" || (v.grantEpoch > 0 && v.revision > 0));
function hostList(v, check) {
    return Array.isArray(v) && v.length <= BOT_DSH_MAX_HOSTS && v.every(check)
        && new Set(v.map((row) => row.hostId)).size === v.length;
}
export const parseBotDshHostGrantView = (v) => platformParseData(v, checkGrantView);
export const parseBotDshHostsDirectory = (v) => platformParseData(v, value => platformExact(value, {
    nodeId: isBotNodeId, hosts: rows => hostList(rows, checkGrantView),
}));
export const parseBotDshGrantRequest = (v) => platformParseData(v, value => platformExact(value, {
    nodeId: isBotNodeId, hostId, enabled: boolean, expectedRevision: platformInteger, registrationId,
}));
export const parseBotDshLeaseRequest = (v) => platformParseData(v, value => platformExact(value, {
    accountId, hostId, grantEpoch: positive,
}));
export function parseBotDshSignedLease(v) {
    const lease = parsePlatformSigned(v);
    return lease?.purpose === "bot-dsh-lease" ? lease : null;
}
const digest = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const observeCapability = (v) => v === BOT_DSH_OBSERVE;
const timelineCapability = (v) => v === BOT_CAP_DSH_TIMELINE_READ;
const knowledgeCapability = (v) => v === BOT_DSH_KNOWLEDGE;
const configCapability = (v) => v === BOT_DSH_CONFIG;
const offerFields = {
    t: (t) => t === "platform/bot-offer", schemaVersion: version, lease: (l) => parseBotDshSignedLease(l) !== null, connectionNonce: nonce,
};
const observeField = (o) => platformExact(o, { capability: observeCapability, scopeDigest: digest });
const timelineField = (o) => platformExact(o, { capability: timelineCapability, scopeDigest: digest });
const knowledgeField = (o) => platformExact(o, { capability: knowledgeCapability, scopeDigest: digest });
const configField = (o) => platformExact(o, {
    capability: configCapability,
    configLease: (l) => parseBotDshConfigSignedLease(l) !== null,
    scopeDigest: digest,
});
export const parseBotDshOffer = (v) => platformParseData(v, value => {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return false;
    return platformExact(value, {
        ...offerFields,
        ...(Object.hasOwn(value, "observe") ? { observe: observeField } : {}),
        ...(Object.hasOwn(value, "timeline") ? { timeline: timelineField } : {}),
        ...(Object.hasOwn(value, "knowledge") ? { knowledge: knowledgeField } : {}),
        ...(Object.hasOwn(value, "config") ? { config: configField } : {}),
    });
});
export function isBotDshAccepted(v, observe, timeline = false, config = false, knowledge = false) {
    const fields = {
        t: (t) => t === 'platform/bot-accepted',
        schemaVersion: version,
        ...(observe ? { observe: observeCapability } : {}),
        ...(timeline ? { timeline: timelineCapability } : {}),
        ...(knowledge ? { knowledge: knowledgeCapability } : {}),
        ...(config ? { config: configCapability } : {}),
    };
    return platformExact(v, fields);
}
const dispatchId = (v) => typeof v === 'string' && /^bot_[a-f0-9]{32}$/u.test(v);
const observeId = (s) => typeof s === 'string' && /^[\w.:@+-]{1,256}$/u.test(s);
const observeFields = { sessionId: observeId, requestId: dispatchId };
export const parseDshObserveRequest = (v) => platformParseData(v, value => platformExact(value, observeFields));
export const parseDshWorkObserveRequest = (v) => platformParseData(v, value => platformExact(value, {
    ...observeFields, work: w => platformExact(w, { botId: observeId, spaceId: observeId, threadId: observeId,
        workspaceId: observeId, botGrantEpoch: positive, switchRevision: platformInteger,
        ...(w && typeof w === 'object' && Object.hasOwn(w, 'detail') ? { detail: (d) => d === true } : {}) }),
}));
const observeReply = (value, work, detail = false) => platformExact(value, {
    resetRequired: r => r === false,
    records: r => Array.isArray(r) && r.length === 1 && platformExact(r[0], {
        sourceId: digest, requestId: dispatchId, runId: digest, revision: positive, at: positive,
        kind: k => k === 'bound' || k === 'running' || k === 'turn_end' || k === 'failed' || k === 'cancelled',
        ...(detail && r[0]?.kind === 'running' && Object.hasOwn(r[0], 'pending') ? { pending: isDshWorkPendingList } : {}),
        ...(detail && r[0]?.kind === 'turn_end' && !Object.hasOwn(r[0], 'checklist') && Object.hasOwn(r[0], 'settlement')
            ? { settlement: isDshWorkSettlement } : {}),
        ...(work && r[0]?.kind === 'turn_end' && Object.hasOwn(r[0], 'checklist') ? {
            checklist: (c) => platformExact(c, { passed: positive, total: positive, truncated: t => t === false })
                && c.passed === c.total,
        } : {}),
    }),
});
export const parseDshObserveReply = (v) => platformParseData(v, value => observeReply(value, false));
export const parseDshWorkObserveReply = (v, detail = false) => platformParseData(v, value => observeReply(value, true, detail));
export const parseBotDshChallenge = (v) => platformParseData(v, value => platformExact(value, {
    t: t => t === "platform/bot-challenge", schemaVersion: version, nonce, hostProof: proof,
}));
export const parseBotDshHello = (v) => platformParseData(v, value => platformExact(value, {
    t: t => t === "platform/bot-hello", schemaVersion: version, botNodeProof: proof,
}));
/** Bind each proof to its direction, the exact lease and client nonce in the offer, and a fresh host nonce. */
export function botDshProofSigningBytes(role, offerDigest, hostNonce) {
    if (!/^[0-9a-f]{64}$/u.test(offerDigest) || !nonce(hostNonce))
        throw new TypeError("Invalid Bot DSH transcript");
    return utf8(platformCanonicalJson(["dsh-mobile/bot-dsh/v1", role, offerDigest, hostNonce]));
}
export function parseBotDshConnectionRequest(v) {
    return platformParseData(v, value => platformExact(value, { action: action => action === "list" })
        || platformExact(value, { action: action => action === "toggle", botEnabled: boolean }));
}
export const parseBotDshConnectionView = (v) => platformParseData(v, value => platformExact(value, {
    botEnabled: boolean, hosts: rows => hostList(rows, row => platformExact(row, { ...hostLabel, online: boolean })),
}));
export const checkBotDshDispatchReceipt = (v) => platformExact(v, {
    hostId, hostName: shortText, sessionId: shortText, workspaceName: shortText,
});
export const parseBotDshDispatches = (v) => platformParseData(v, value => Array.isArray(value) && value.length <= BOT_DSH_MAX_RECEIPTS_PER_TURN && value.every(checkBotDshDispatchReceipt));
