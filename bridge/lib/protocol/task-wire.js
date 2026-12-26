import { BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT, isAccountId, isSha256Hex } from "./bot-contracts.js";
import { platformParseData } from "./platform-data.js";
import { checkPlatformWindow, platformCanonicalJson } from "./platform-sign.js";
import { BOT_DSH_LEASE_MAX_MS, isBotNodeId, isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger } from "./platform.js";
import { isTailnetHost } from "./tailnet.js";
import { authorizeTrustKey, trustSha256Hex } from "./trust-keys.js";
import { b64urlDecode, utf8 } from "./util.js";
export const BOT_TASK_PATH = '/mobile/bot-v2';
export const PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH = '/api/v1/bot-nodes/task-directory';
export const PLATFORM_BOT_NODE_TASK_LEASES_PATH = '/api/v1/bot-nodes/task-leases';
export const BOT_TASK_METHODS = [
    'task/discover', 'task/bind', 'task/context/put', 'task/submit', 'task/status', 'task/pending',
    'task/export/list', 'task/export/chunk', 'task/input/chunk',
];
/** Read-only v2 methods: no `command`, allowed with `taskWrites: false`, scoped to one bound task session. */
export const BOT_TASK_READ_METHODS = ['task/pending', 'task/export/list', 'task/export/chunk'];
export function isBotTaskReadMethod(m) {
    return typeof m === 'string' && BOT_TASK_READ_METHODS.includes(m);
}
/** Node-to-Bridge target input staging methods. Never read-only: these write isolated staging bytes. */
export const BOT_TASK_INPUT_METHODS = ['task/input/chunk'];
export function isBotTaskInputMethod(m) {
    return typeof m === 'string' && BOT_TASK_INPUT_METHODS.includes(m);
}
/**
 * Optional host capabilities that an old Gateway may reject at registration (HTTP 400 fallback).
 * This is a registration fallback list, not the read-only allow-list: `BOT_TASK_READ_METHODS` stays
 * read-only and never contains `task/input/chunk`.
 */
export const BOT_TASK_OPTIONAL_METHODS = [...BOT_TASK_READ_METHODS, ...BOT_TASK_INPUT_METHODS];
// ---------------------------------------------------------------------------
// P4-D declared-deliverable export (design 07). Coordinates come only from persisted
// `deliverables/presented` declarations; no path parameters, no directory browsing.
// ---------------------------------------------------------------------------
/** Raw bytes per `task/export/chunk` (base64 stays inside the 256 KiB v2 inbound frame cap). */
export const BOT_TASK_EXPORT_CHUNK_BYTES = 128 * 1024;
/** Largest declared file that may be snapshotted. Larger files are listed ineligible (`too_large`), never truncated. */
export const BOT_TASK_EXPORT_MAX_BYTES = 16 * 1024 * 1024;
/** Max export items per list. */
export const BOT_TASK_EXPORT_MAX_ITEMS = 50;
/** Allowed extensions → MIME. Anything else is `type_denied`. */
export const BOT_TASK_EXPORT_TYPES = Object.freeze({
    md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', log: 'text/plain',
    csv: 'text/csv', json: 'application/json', html: 'text/html', htm: 'text/html',
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
});
/** Sensitive names that are never exported even inside the workspace. */
const SENSITIVE_NAME_RE = /^(?:\.env(?:\..*)?|id_[a-z0-9]+|.*\.(?:pem|key|p12|pfx|keystore|jks|kdbx)|\.npmrc|\.netrc|\.git-credentials|\.pgpass|credentials(?:\..*)?|secrets?(?:[._-].*)?|tokens?(?:[._-].*)?|service[-_]?account.*\.json|kubeconfig.*)$/i;
/** Directory segments whose contents are never exported, regardless of the file name. */
const SENSITIVE_DIR_SEGMENTS = new Set(['.ssh', '.git', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config']);
/**
 * True when any directory segment of a host display path is a sensitive directory.
 * Bridge-side only (the path never leaves the host); accepts both separators.
 */
export function isBotTaskExportSensitivePath(displayPath) {
    if (typeof displayPath !== 'string')
        return true;
    const segments = displayPath.split(/[\\/]+/).slice(0, -1);
    return segments.some(seg => SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase()));
}
/** Classify a declared file's display name. Returns the MIME or the ineligible reason. */
export function classifyBotTaskExportName(name) {
    if (typeof name !== 'string' || SENSITIVE_NAME_RE.test(name))
        return { reason: 'type_denied' };
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    const mime = Object.hasOwn(BOT_TASK_EXPORT_TYPES, ext) ? BOT_TASK_EXPORT_TYPES[ext] : undefined;
    return mime ? { mime } : { reason: 'type_denied' };
}
export const BOT_TASK_EXPORT_INELIGIBLE_REASONS_WIRE = ['out_of_workspace', 'unknown_workspace', 'too_large', 'type_denied', 'absent'];
export const BOT_TASK_PENDING_STATES = ['open', 'continued', 'settled', 'expired', 'cancelled', 'revoked'];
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
const taskTokenId = (v) => typeof v === 'string' && /^[\w.:@+-]{1,256}$/.test(v);
const nonNegSafeInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function checkPendingHintWire(v, expectedTaskId, expectedSessionId) {
    if (!v || typeof v !== 'object' || Array.isArray(v))
        return false;
    const obj = v;
    const keys = Object.keys(obj);
    const allowed = new Set(['taskId', 'sessionId', 'kind', 'interactionKey', 'state', 'expiresAt']);
    if (!keys.every(k => allowed.has(k)))
        return false;
    return obj.taskId === expectedTaskId
        && obj.sessionId === expectedSessionId
        && (obj.kind === 'question' || obj.kind === 'approval')
        && taskTokenId(obj.interactionKey)
        && typeof obj.state === 'string'
        && BOT_TASK_PENDING_STATES.includes(obj.state)
        && (obj.expiresAt === undefined || nonNegSafeInt(obj.expiresAt));
}
export function parseBotTaskPendingResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            taskId: taskTokenId,
            sessionId: taskTokenId,
            revision: nonNegSafeInt,
            hints: h => Array.isArray(h) && h.length <= 64,
        }))
            return false;
        const rec = v;
        const seen = new Set();
        for (const hint of rec.hints) {
            if (!checkPendingHintWire(hint, rec.taskId, rec.sessionId))
                return false;
            if (seen.has(hint.interactionKey))
                return false;
            seen.add(hint.interactionKey);
        }
        return true;
    });
}
const exportSource = (v) => platformExact(v, { seq: nonNegSafeInt, index: nonNegSafeInt });
const exportVersion = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 256 && !/[\u0000-\u001f]/.test(v);
const exportName = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 256
    && !/[\\/\u0000-\u001f\u007f]/.test(v) && v !== '.' && v !== '..';
const exportMime = (v) => typeof v === 'string' && Object.values(BOT_TASK_EXPORT_TYPES).includes(v);
const b64DecodedLength = (data) => {
    if (typeof data !== 'string' || data.length % 4 !== 0
        || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))
        return null;
    const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    return (data.length / 4) * 3 - pad;
};
const b64Exact = (data, length) => b64DecodedLength(data) === length;
export function parseBotTaskExportListResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            taskId: taskTokenId,
            sessionId: taskTokenId,
            items: i => Array.isArray(i) && i.length <= BOT_TASK_EXPORT_MAX_ITEMS,
            truncated: t => typeof t === 'boolean',
        }))
            return false;
        const seen = new Set();
        for (const item of v.items) {
            if (!item || typeof item !== 'object' || Array.isArray(item))
                return false;
            const keys = Object.keys(item);
            if (!keys.every(k => ['source', 'sourceVersion', 'name', 'bytes', 'mime', 'eligible', 'reason'].includes(k)))
                return false;
            if (!exportSource(item.source) || !exportName(item.name) || !nonNegSafeInt(item.bytes)
                || typeof item.eligible !== 'boolean'
                || (item.sourceVersion !== undefined && !exportVersion(item.sourceVersion))
                || (item.mime !== undefined && !exportMime(item.mime))
                || (item.reason !== undefined && !BOT_TASK_EXPORT_INELIGIBLE_REASONS_WIRE.includes(item.reason)))
                return false;
            // Eligible ⇔ no reason, and eligible items must carry a version, a MIME, and fit the size cap.
            if (item.eligible === (item.reason !== undefined))
                return false;
            if (item.eligible && (item.sourceVersion === undefined || item.mime === undefined || item.bytes > BOT_TASK_EXPORT_MAX_BYTES))
                return false;
            const key = `${item.source.seq}:${item.source.index}`;
            if (seen.has(key))
                return false;
            seen.add(key);
        }
        return true;
    });
}
export function parseBotTaskExportChunkResponse(value) {
    return platformParseData(value, v => {
        const rec = v;
        const eof = rec?.eof === true;
        if (!platformExact(v, {
            source: exportSource,
            sourceVersion: exportVersion,
            offset: nonNegSafeInt,
            length: l => nonNegSafeInt(l) && l <= BOT_TASK_EXPORT_CHUNK_BYTES,
            bytes: b => nonNegSafeInt(b) && b <= BOT_TASK_EXPORT_MAX_BYTES,
            data: d => typeof d === 'string',
            eof: e => typeof e === 'boolean',
            ...(eof ? { digest: isSha256Hex } : {}),
        }))
            return false;
        const c = v;
        return c.offset + c.length <= c.bytes && c.eof === (c.offset + c.length === c.bytes) && b64Exact(c.data, c.length);
    });
}
export function parseBotTaskInputChunkRequest(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            taskId: taskTokenId,
            bindingRevision: positive,
            referenceId: taskTokenId,
            digest: isSha256Hex,
            bytes: b => positive(b) && b <= BOT_TASK_EXPORT_MAX_BYTES,
            offset: nonNegSafeInt,
            data: d => typeof d === 'string',
        }))
            return false;
        const req = v;
        const length = b64DecodedLength(req.data);
        return length !== null && length >= 1 && length <= BOT_TASK_EXPORT_CHUNK_BYTES
            && req.offset < req.bytes && req.offset + length <= req.bytes;
    });
}
export function parseBotTaskInputChunkResponse(value) {
    return platformParseData(value, v => {
        const rec = v;
        const verified = rec?.verified === true;
        if (!platformExact(v, {
            nextOffset: n => nonNegSafeInt(n) && n <= BOT_TASK_EXPORT_MAX_BYTES,
            verified: x => typeof x === 'boolean',
            ...(verified ? { attachmentRef: taskTokenId } : {}),
        }))
            return false;
        const res = v;
        // A verified receipt always carries the opaque attachment reference; an unverified one never does.
        return res.verified === (res.attachmentRef !== undefined);
    });
}
export function parseBotTaskInputAttachments(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT)
        return null;
    const out = [];
    const seenReference = new Set();
    const seenAttachment = new Set();
    for (const item of value) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
            return null;
        const raw = item;
        if (!Object.keys(raw).every(k => ['referenceId', 'attachmentRef', 'digest', 'bytes', 'name', 'mime'].includes(k)))
            return null;
        if (!taskTokenId(raw.referenceId) || !taskTokenId(raw.attachmentRef)
            || typeof raw.digest !== 'string' || !isSha256Hex(raw.digest)
            || !nonNegSafeInt(raw.bytes) || raw.bytes > BOT_TASK_EXPORT_MAX_BYTES || !exportName(raw.name)
            || (raw.mime !== undefined && !exportMime(raw.mime)))
            return null;
        if (seenReference.has(raw.referenceId) || seenAttachment.has(raw.attachmentRef))
            return null;
        seenReference.add(raw.referenceId);
        seenAttachment.add(raw.attachmentRef);
        out.push({
            referenceId: raw.referenceId,
            attachmentRef: raw.attachmentRef,
            digest: raw.digest,
            bytes: raw.bytes,
            name: raw.name,
            ...(raw.mime !== undefined ? { mime: raw.mime } : {}),
        });
    }
    return out;
}
