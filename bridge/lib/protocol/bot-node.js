/** Bot node registration, HTTP proof, and control polling. */
import { BOT_MAX_MODELS_PER_NODE, BOT_MAX_USAGE_ACCOUNTS, botCanonicalJson, checkArray, checkBotModelMetadata, checkBotNodeCapabilitiesReport, checkBotSigned, checkLifetime, isAccountId, isBotNodeId, isChallengeId, isOperationId, isSha256Hex, isSpkiB64, isValidBotSocketUrl, literal, nullable, oneOf, positiveInt, safeDisplayName, sameBotAudience, shortText, } from "./bot-contracts.js";
import { platformDataSnapshot, platformParseData } from "./platform-data.js";
import { checkPlatformWindow } from "./platform-sign.js";
import { PLATFORM_CHALLENGE_LIFETIME_MS, isPlatformBase64url, isPublicPlatformOrigin, platformExact, platformInteger, } from "./platform.js";
import { b64urlDecode, utf8 } from "./util.js";
export const PLATFORM_BOT_NODE_CHALLENGES_PATH = "/api/v1/bot-nodes/challenges";
export const PLATFORM_BOT_NODE_REGISTER_PATH = "/api/v1/bot-nodes/register";
export const PLATFORM_BOT_NODE_REPORT_PATH = "/api/v1/bot-nodes/report";
export const PLATFORM_BOT_NODE_USAGE_PATH = "/api/v1/bot-nodes/usage";
export const PLATFORM_BOT_NODE_CONTROL_PATH = "/api/v1/bot-nodes/control";
export const PLATFORM_BOT_NODE_CONTROL_ACKS_PATH = "/api/v1/bot-nodes/control-acks";
export const BOT_CONTROL_MAX_WAIT_MS = 25_000;
export const BOT_NODE_PROOF_HEADER = "x-bot-node-proof";
export const BOT_NODE_IDENTITY_HEADER = "x-bot-node-identity";
export const BOT_NODE_POLL_HEADER = "x-bot-node-poll";
// ---------------------------------------------------------------------------
// Bot node HTTP challenge & proof (independent of DSH PlatformChallenge)
// ---------------------------------------------------------------------------
export const BOT_NODE_PROOF_PURPOSES = [
    "bot-node-register",
    "bot-node-control",
    "bot-node-control-ack",
    "bot-node-push",
];
const isBotNodePath = p => typeof p === "string" && /^\/api\/v1\/bot-nodes\/[A-Za-z0-9/_-]+$/.test(p) && !p.includes("//");
const checkPlatformOnlyAudience = v => platformExact(v, { kind: literal("platform"), platformId: shortText });
const checkBotNodeChallengeRequest = v => platformExact(v, {
    path: isBotNodePath,
    bodyDigest: isSha256Hex,
    nodeId: isBotNodeId,
    publicKey: nullable(k => isPlatformBase64url(k, 32)),
});
const checkBotNodeHttpChallenge = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        challengeId: isChallengeId,
        nonce: n => isPlatformBase64url(n, 32),
        purpose: oneOf(BOT_NODE_PROOF_PURPOSES),
        issuer: isBotNodeId,
        audience: checkPlatformOnlyAudience,
        origin: isPublicPlatformOrigin,
        method: oneOf(["POST", "GET"]),
        path: isBotNodePath,
        bodyDigest: isSha256Hex,
        issuedAt: platformInteger,
        expiresAt: platformInteger,
    })) {
        return false;
    }
    return checkLifetime(v, PLATFORM_CHALLENGE_LIFETIME_MS);
};
const checkBotNodeHttpProofPayload = v => platformExact(v, {
    schemaVersion: literal(1),
    challenge: checkBotNodeHttpChallenge,
    keyFingerprint: isSha256Hex,
});
const checkBotNodeHttpSignedProof = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        purpose: literal("bot-node-http-proof"),
        issuer: isBotNodeId,
        audience: checkPlatformOnlyAudience,
        kid: isSha256Hex,
        payload: checkBotNodeHttpProofPayload,
        signature: s => isPlatformBase64url(s, 64),
    })) {
        return false;
    }
    const s = v;
    return (s.issuer === s.payload.challenge.issuer &&
        s.kid === s.payload.keyFingerprint &&
        sameBotAudience(s.audience, s.payload.challenge.audience));
};
export const parseBotNodeChallengeRequest = (v) => platformParseData(v, checkBotNodeChallengeRequest);
export const parseBotNodeHttpChallenge = (v) => platformParseData(v, checkBotNodeHttpChallenge);
export const parseBotNodeHttpSignedProof = (v) => platformParseData(v, checkBotNodeHttpSignedProof);
export function botNodeHttpProofSigningBytes(value) {
    const snapshot = platformDataSnapshot(value);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
        throw new TypeError("Invalid bot node HTTP proof envelope");
    }
    const parsed = parseBotNodeHttpSignedProof(Object.hasOwn(snapshot, "signature") ? snapshot : { ...snapshot, signature: "A".repeat(86) });
    if (!parsed)
        throw new TypeError("Invalid bot node HTTP proof envelope");
    const { signature: _ignored, ...unsigned } = parsed;
    return utf8(botCanonicalJson(unsigned));
}
export function verifyBotNodeHttpProof(value, context) {
    const challenge = parseBotNodeHttpChallenge(context.expectedChallenge);
    if (!challenge || !isPlatformBase64url(context.publicKey, 32) || !isSha256Hex(context.keyFingerprint)) {
        return { ok: false, error: "auth/invalid" };
    }
    const signed = parseBotNodeHttpSignedProof(value);
    if (!signed)
        return { ok: false, error: "auth/invalid" };
    if (signed.issuer !== context.nodeId ||
        signed.kid !== context.keyFingerprint ||
        signed.payload.keyFingerprint !== context.keyFingerprint ||
        botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)) {
        return { ok: false, error: "auth/invalid" };
    }
    const win = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time);
    if (!win.ok) {
        return {
            ok: false,
            error: win.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
        };
    }
    try {
        if (!context.verify(b64urlDecode(context.publicKey), botNodeHttpProofSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/invalid" };
        }
    }
    catch {
        return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed };
}
// ---------------------------------------------------------------------------
// Bot node registration, catalog report, control long-poll & ACK
// ---------------------------------------------------------------------------
const safeVersionText = v => shortText(v) && v.trim() === v && v.length <= 64;
const checkBotNodeEndpointFields = (transport, endpoint, spki) => {
    if (!isValidBotSocketUrl(endpoint, transport))
        return false;
    if (transport === "public-wss" && spki !== null)
        return false;
    if (transport === "tailnet-wss" && spki === null)
        return false;
    return true;
};
export function parseBotNodeRegisterRequest(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            nodeId: isBotNodeId,
            publicKey: k => isPlatformBase64url(k, 32),
            displayName: safeDisplayName,
            transport: oneOf(["public-wss", "tailnet-wss"]),
            endpoint: shortText,
            tlsSpkiSha256B64: nullable(isSpkiB64),
            runtimeVersion: safeVersionText,
        })) {
            return false;
        }
        const r = v;
        return checkBotNodeEndpointFields(r.transport, r.endpoint, r.tlsSpkiSha256B64);
    });
}
export function parseBotNodeRegisterResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            nodeId: isBotNodeId,
            publicKey: k => isPlatformBase64url(k, 32),
            keyFingerprint: isSha256Hex,
            displayName: safeDisplayName,
            transport: oneOf(["public-wss", "tailnet-wss"]),
            endpoint: shortText,
            tlsSpkiSha256B64: nullable(isSpkiB64),
            approval: oneOf(["pending", "approved", "rejected"]),
            status: oneOf(["enabled", "disabled", "revoked"]),
            nodeEpoch: positiveInt,
            desiredRevision: platformInteger,
            appliedRevision: platformInteger,
            runtimeVersion: safeVersionText,
            createdAt: platformInteger,
            updatedAt: platformInteger,
        })) {
            return false;
        }
        const r = v;
        return checkBotNodeEndpointFields(r.transport, r.endpoint, r.tlsSpkiSha256B64);
    });
}
export function parseBotNodeReportRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        reportRevision: positiveInt,
        capabilities: checkBotNodeCapabilitiesReport,
        models: checkArray(checkBotModelMetadata, m => m.id, BOT_MAX_MODELS_PER_NODE),
    }));
}
export function parseBotNodeReportResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        reportRevision: positiveInt,
        acceptedCount: platformInteger,
        reportedAt: platformInteger,
    }));
}
export function isUtcDayKey(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
        return false;
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(5, 7));
    const day = Number(value.slice(8, 10));
    const d = new Date(Date.UTC(year, month - 1, day));
    return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day;
}
const checkBotAccountUsageItem = v => platformExact(v, {
    accountId: isAccountId,
    turnsCount: platformInteger,
    tokensUsed: platformInteger,
    searchCalls: platformInteger,
    browserPages: platformInteger,
    activeSchedules: platformInteger,
    updatedAt: platformInteger,
});
export function parseBotNodeUsageReportRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        dayKey: isUtcDayKey,
        accounts: checkArray(checkBotAccountUsageItem, a => a.accountId, BOT_MAX_USAGE_ACCOUNTS),
    }));
}
export function parseBotNodeUsageReportResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        dayKey: isUtcDayKey,
        acceptedCount: platformInteger,
        reportedAt: platformInteger,
    }));
}
export function parseBotNodeControlPollRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        afterCursor: platformInteger,
        reconcileOperationIds: checkArray(isOperationId, id => id, 16),
        waitMs: x => platformInteger(x) && x <= BOT_CONTROL_MAX_WAIT_MS,
    }));
}
export const BOT_NODE_CONTROL_ACK_STATUSES = ["applied", "failed", "unknown"];
const checkBotControlAckErrorCode = v => typeof v === "string" && v.length > 0 && v.length <= 128 && /^[a-z][a-z0-9/_-]+$/.test(v);
const checkBotNodeControlAckRequest = v => {
    if (!platformExact(v, {
        operationId: isOperationId,
        status: oneOf(BOT_NODE_CONTROL_ACK_STATUSES),
        resultRevision: nullable(positiveInt),
        controlCursor: positiveInt,
        error: nullable(checkBotControlAckErrorCode),
        resultDigest: isSha256Hex,
    })) {
        return false;
    }
    const a = v;
    return (a.status === "applied") === (a.resultRevision !== null) && (a.status === "failed") === (a.error !== null);
};
export const parseBotNodeControlAckRequest = (value) => platformParseData(value, checkBotNodeControlAckRequest);
export function botNodeControlAckDigestBytes(nodeId, desiredRevision, result) {
    return utf8(botCanonicalJson({
        nodeId,
        desiredRevision,
        operationId: result.operationId,
        status: result.status,
        resultRevision: result.resultRevision,
        controlCursor: result.controlCursor,
        error: result.error,
    }));
}
const checkBotNodeControlDelivery = v => platformExact(v, {
    cursor: positiveInt,
    operationId: isOperationId,
    kind: oneOf(["policy", "login-revocation", "operation"]),
    desiredRevision: platformInteger,
    baseAppliedRevision: platformInteger,
    snapshot: nullable(s => checkBotSigned(s) && s.purpose === "bot-policy"),
    revocation: nullable(r => checkBotSigned(r) && r.purpose === "bot-login-revocation"),
});
const checkBotNodeControlReconciliation = v => platformExact(v, {
    delivery: checkBotNodeControlDelivery,
    ack: checkBotNodeControlAckRequest,
});
export const parseBotNodeControlDelivery = (value) => platformParseData(value, checkBotNodeControlDelivery);
export function parseBotNodeControlPollResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        desiredRevision: platformInteger,
        appliedRevision: platformInteger,
        controlCursor: platformInteger,
        restrictionPendingRevision: nullable(positiveInt),
        deliveries: checkArray(checkBotNodeControlDelivery, d => String(d.cursor), 16),
        reconciliation: checkArray(checkBotNodeControlReconciliation, r => r.delivery.operationId, 16),
    }));
}
