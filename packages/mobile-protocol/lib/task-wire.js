import { isAccountId, isSha256Hex } from "./bot-contracts.js";
import { platformParseData } from "./platform-data.js";
import { checkPlatformWindow, platformCanonicalJson } from "./platform-sign.js";
import { BOT_DSH_LEASE_MAX_MS, isBotNodeId, isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger } from "./platform.js";
import { isTailnetHost } from "./tailnet.js";
import { authorizeTrustKey, trustSha256Hex } from "./trust-keys.js";
import { b64urlDecode, utf8 } from "./util.js";
export const BOT_TASK_PATH = '/mobile/bot-v2';
export const PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH = '/api/v1/bot-nodes/task-directory';
export const PLATFORM_BOT_NODE_TASK_LEASES_PATH = '/api/v1/bot-nodes/task-leases';
export const BOT_TASK_METHODS = ['task/discover', 'task/bind', 'task/context/put', 'task/submit', 'task/status'];
export function parseBotTaskEndpoint(v) {
    if (typeof v !== 'string' || v.length > 512)
        return null;
    try {
        const url = new URL(v);
        return url.port !== '0' && isTailnetHost(url.hostname) && v === `wss://${url.host}${BOT_TASK_PATH}` ? v : null;
    }
    catch {
        return null;
    }
}
export function isBotTaskCapabilities(v) {
    return Array.isArray(v) && v.length > 0 && v.length <= BOT_TASK_METHODS.length && new Set(v).size === v.length
        && v.every(m => BOT_TASK_METHODS.includes(m));
}
const positive = (v) => platformInteger(v) && v > 0;
const hostId = (v) => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const nonce = (v) => isPlatformBase64url(v, 32);
const proof = (v) => isPlatformBase64url(v, 64);
const target = { tailnetEndpoint: (v) => parseBotTaskEndpoint(v) !== null, tlsSpkiSha256B64: nonce, policyRevision: positive };
const request = { accountId: isAccountId, hostId, grantEpoch: positive };
function scope(v) {
    const discover = v.purpose === 'discover';
    return {
        purpose: (p) => p === (discover ? 'discover' : 'task'), scopeDigest: isSha256Hex,
        ...(discover ? {} : { taskId: (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) }),
        requestedCaps: (caps) => isBotTaskCapabilities(caps) && caps.every(m => (m === 'task/discover') === discover),
    };
}
export const parseBotTaskDirectoryRequest = (v) => platformParseData(v, x => platformExact(x, request));
export const parseBotTaskLeaseRequest = (v) => platformParseData(v, x => platformExact(x, { ...request, ...target, ...scope(x) }));
function payload(v, lease) {
    if (!platformExact(v, {
        schemaVersion: n => n === 1, accountId: isAccountId, hostId, nodeId: isBotNodeId, nodeKeyFingerprint: isSha256Hex,
        hostPublicKey: nonce, authEpoch: e => platformExact(e, { account: positive, host: positive, membership: positive, node: positive }),
        botHostGrantEpoch: positive, issuedAt: platformInteger, expiresAt: platformInteger, capabilities: isBotTaskCapabilities, ...target,
        ...(lease ? { ...scope(v), leaseId: (s) => typeof s === 'string' && s.startsWith('lease_') && isPlatformBase64url(s.slice(6), 16) } : {}),
    }))
        return false;
    const p = v;
    return p.issuedAt < p.expiresAt && p.expiresAt - p.issuedAt <= BOT_DSH_LEASE_MAX_MS
        && p.hostId === `h_${trustSha256Hex(b64urlDecode(p.hostPublicKey)).slice(0, 32)}`
        && (!lease || p.requestedCaps.every(method => p.capabilities.includes(method)));
}
function envelope(v, lease, signed) {
    if (!platformExact(v, {
        schemaVersion: n => n === 1, issuer: isPlatformSessionId, kid: isSha256Hex,
        purpose: p => p === (lease ? 'bot-task-lease' : 'bot-task-directory'), payload: p => payload(p, lease),
        audience: a => lease ? platformExact(a, { kind: k => k === 'host', hostId }) : platformExact(a, { kind: k => k === 'node', nodeId: isBotNodeId }),
        ...(signed ? { signature: proof } : {}),
    }))
        return false;
    const { audience, payload: p } = v;
    return audience.kind === 'host' ? audience.hostId === p.hostId : audience.nodeId === p.nodeId;
}
export const parseBotTaskSignedLease = (v) => platformParseData(v, x => envelope(x, true, true));
export const parseBotTaskSignedDirectory = (v) => platformParseData(v, x => envelope(x, false, true));
export function botTaskSigningBytes(input) {
    const value = platformParseData(input, x => envelope(x, x.purpose === 'bot-task-lease', false));
    if (!value)
        throw new TypeError('Invalid signed task payload');
    return utf8(platformCanonicalJson(value));
}
function verify(signed, ctx) {
    const { signature, ...unsigned } = signed, p = signed.payload;
    if (signed.issuer !== ctx.issuer || ctx.keyset.issuer !== ctx.issuer || p.hostId !== ctx.hostId
        || ctx.nodeId !== undefined && p.nodeId !== ctx.nodeId || ctx.accountId !== undefined && p.accountId !== ctx.accountId
        || ctx.nodeKeyFingerprint !== undefined && p.nodeKeyFingerprint !== ctx.nodeKeyFingerprint
        || ctx.grantEpoch !== undefined && p.botHostGrantEpoch !== ctx.grantEpoch
        || ctx.time.now < p.issuedAt || ctx.time.now >= p.expiresAt || !checkPlatformWindow(p.issuedAt, p.expiresAt, ctx.time).ok)
        return false;
    const auth = authorizeTrustKey(ctx.keyset, signed.kid, signed.purpose, p, ctx.time);
    try {
        return auth.ok && ctx.verify(b64urlDecode(auth.key.publicKey), botTaskSigningBytes(unsigned), b64urlDecode(signature));
    }
    catch {
        return false;
    }
}
export function verifyBotTaskDirectory(input, ctx) {
    const signed = parseBotTaskSignedDirectory(input);
    return signed && verify(signed, ctx) ? signed.payload : null;
}
export function verifyBotTaskLease(input, ctx) {
    const signed = parseBotTaskSignedLease(input);
    return signed && verify(signed, ctx) ? signed.payload : null;
}
export const parseBotTaskOffer = (v) => platformParseData(v, x => platformExact(x, {
    t: t => t === 'platform/task-offer', schemaVersion: n => n === 2, lease: l => envelope(l, true, true), connectionNonce: nonce,
}));
export const parseBotTaskChallenge = (v) => platformParseData(v, x => platformExact(x, {
    t: t => t === 'platform/task-challenge', schemaVersion: n => n === 2, nonce, hostProof: proof,
}));
export const parseBotTaskHello = (v) => platformParseData(v, x => platformExact(x, {
    t: t => t === 'platform/task-hello', schemaVersion: n => n === 2, botNodeProof: proof,
}));
export function botTaskProofSigningBytes(role, offerDigest, hostNonce) {
    if ((role !== 'host-proof' && role !== 'bot-node-proof') || !isSha256Hex(offerDigest) || !nonce(hostNonce))
        throw new TypeError('Invalid task transcript');
    return utf8(platformCanonicalJson(['dsh-mobile/bot-task/v2', BOT_TASK_PATH, role, offerDigest, hostNonce]));
}
