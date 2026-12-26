import { platformParseData } from "./platform-data.js";
import { isBotNodeId, isPlatformBase64url, isPublicPlatformOrigin, platformExact, platformInteger, PLATFORM_CHALLENGE_LIFETIME_MS } from "./platform.js";
import { platformCanonicalJson } from "./platform-sign.js";
import { parseUpgradeObservation, UPGRADE_CAPABILITIES } from "./platform-version.js";
import { isBotReleaseRepository, parseReleaseManifest } from "./release-manifest.js";
import { authorizeTrustKey, parseTrustKeyset, trustSha256Hex } from "./trust-keys.js";
import { b64urlDecode, utf8 } from "./util.js";
const base = '/api/v1/upgrade-agents';
export const UPGRADE_AGENT_CHALLENGE_PATH = `${base}/challenges`;
export const UPGRADE_AGENT_REGISTER_PATH = `${base}/register`;
export const UPGRADE_AGENT_PULL_PATH = `${base}/intents`;
export const UPGRADE_AGENT_PROOF_HEADER = 'x-upgrade-agent-proof';
export const upgradeAgentAcceptPath = (operationId) => `${base}/operations/${operationId}/accept`;
export const upgradeAgentReportPath = (operationId) => `${base}/operations/${operationId}/report`;
export const BOT_UPGRADE_INTENT_LIFETIME_MS = 900_000;
const identifier = (prefix) => (x) => typeof x === 'string' && x.startsWith(prefix)
    && isPlatformBase64url(x.slice(prefix.length), 16);
export const isUpgradeOperationId = identifier('uop_');
export const isUpgradeAgentId = identifier('uag_');
const digest = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const publicKey = (x) => isPlatformBase64url(x, 32);
const signature = (x) => isPlatformBase64url(x, 64);
const positive = (x) => platformInteger(x) && Number(x) > 0;
const name = (x) => typeof x === 'string' && x.length > 0 && x.length <= 512 && !/[\s\p{Cc}\p{Cs}]/u.test(x);
const version = (x) => typeof x === 'string' && x.length <= 64 && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(x);
const build = (x) => typeof x === 'string' && /^sha256:[a-f0-9]{64}$/.test(x);
export function isBotUpgradeReference(x) {
    if (typeof x !== 'string' || x.length > 300)
        return false;
    const at = x.indexOf('@');
    return at > 0 && isBotReleaseRepository(x.slice(0, at)) && build(x.slice(at + 1));
}
const identity = { executorId: isUpgradeAgentId, targetId: isBotNodeId };
const pull = { currentVersion: version, currentReference: isBotUpgradeReference, buildReference: build };
const accept = {
    ...identity, operationId: isUpgradeOperationId, expectedAuthEpoch: platformInteger,
    releaseId: (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x),
    targetVersion: version, targetReference: isBotUpgradeReference, targetSha256: digest,
};
const matchesDigest = (x) => x.targetReference.endsWith(`@sha256:${x.targetSha256}`);
export const parseUpgradeAgentRegister = (v) => platformParseData(v, x => platformExact(x, { ...identity, publicKey }));
export const parseUpgradeAgentPull = (v) => platformParseData(v, x => platformExact(x, pull));
export const parseUpgradeAgentAccept = (v) => platformParseData(v, x => platformExact(x, accept) && matchesDigest(x));
export function upgradeAgentProofPurpose(path) {
    if (path === UPGRADE_AGENT_REGISTER_PATH)
        return 'upgrade-agent-register';
    if (path === UPGRADE_AGENT_PULL_PATH)
        return 'upgrade-agent-control';
    const id = path.split('/')[5];
    if (!id || !isUpgradeOperationId(id))
        return null;
    if (path === upgradeAgentAcceptPath(id))
        return 'upgrade-agent-control';
    return path === upgradeAgentReportPath(id) ? 'upgrade-agent-report' : null;
}
const requestFields = {
    ...identity, path: (x) => typeof x === 'string' && upgradeAgentProofPurpose(x) !== null, bodyDigest: digest,
    publicKey: (x) => x === null || publicKey(x), pull: (x) => x === null || platformExact(x, pull),
};
const validRequest = (x) => (x.path === UPGRADE_AGENT_REGISTER_PATH) === (x.publicKey !== null)
    && (x.path === UPGRADE_AGENT_PULL_PATH) === (x.pull !== null)
    && (!x.pull || x.bodyDigest === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
export const parseUpgradeAgentChallengeRequest = (v) => platformParseData(v, x => platformExact(x, requestFields) && validRequest(x));
function validChallenge(x) {
    if (!platformExact(x, { ...requestFields, schemaVersion: n => n === 1, challengeId: identifier('ch_'), nonce: publicKey,
        purpose: name, platformId: name, origin: isPublicPlatformOrigin, method: name, issuedAt: positive, expiresAt: positive }))
        return false;
    const c = x;
    return validRequest(c) && c.purpose === upgradeAgentProofPurpose(c.path) && c.method === (c.pull ? 'GET' : 'POST')
        && c.expiresAt > c.issuedAt && c.expiresAt - c.issuedAt <= PLATFORM_CHALLENGE_LIFETIME_MS;
}
export const parseUpgradeAgentChallenge = (v) => platformParseData(v, validChallenge);
export const parseUpgradeAgentProof = (v) => platformParseData(v, x => platformExact(x, { challenge: validChallenge, signature }));
export function upgradeAgentProofSigningBytes(challenge) {
    const parsed = parseUpgradeAgentChallenge(challenge);
    if (!parsed)
        throw new TypeError('Invalid upgrade agent challenge');
    return utf8(`DSHMOBILE-UPGRADE-AGENT-PROOF-V1\n${platformCanonicalJson(parsed)}`);
}
export function verifyUpgradeAgentProof(value, context) {
    const signed = parseUpgradeAgentProof(value), c = parseUpgradeAgentChallenge(context.expectedChallenge);
    if (!signed || !c || !publicKey(context.publicKey) || (c.publicKey !== null && c.publicKey !== context.publicKey)
        || !platformInteger(context.now) || context.now < c.issuedAt || context.now >= c.expiresAt
        || platformCanonicalJson(c) !== platformCanonicalJson(signed.challenge))
        return false;
    try {
        return context.verify(b64urlDecode(context.publicKey), upgradeAgentProofSigningBytes(c), b64urlDecode(signed.signature)) === true;
    }
    catch {
        return false;
    }
}
function validIntent(input) {
    if (!platformExact(input, { ...accept, ...pull, targetProduct: x => x === 'bot-runtime', issuedAt: positive, expiresAt: positive }))
        return false;
    const p = input;
    if (!matchesDigest(p) || p.currentReference.endsWith(`@sha256:${p.targetSha256}`)
        || p.expiresAt <= p.issuedAt || p.expiresAt - p.issuedAt > BOT_UPGRADE_INTENT_LIFETIME_MS)
        return false;
    const current = p.currentVersion.split('.'), next = p.targetVersion.split('.');
    const i = current.findIndex((part, index) => part !== next[index]);
    return i >= 0 && BigInt(next[i]) > BigInt(current[i]);
}
const envelope = {
    schemaVersion: (x) => x === 1, purpose: (x) => x === 'bot-upgrade-intent',
    issuer: name, kid: digest, payload: validIntent,
};
export const parseBotUpgradeIntent = (v) => platformParseData(v, validIntent);
export const parseSignedBotUpgradeIntent = (v) => platformParseData(v, x => platformExact(x, { ...envelope, signature }));
export function botUpgradeIntentSigningBytes(input) {
    const unsigned = platformParseData(input, x => platformExact(x, envelope));
    if (!unsigned)
        throw new TypeError('Invalid bot upgrade intent');
    return utf8(`DSHMOBILE-BOT-UPGRADE-INTENT-V1\n${platformCanonicalJson(unsigned)}`);
}
/** The caller authenticates the root-signed keyset and independently verifies the offline manifest. */
export function verifyBotUpgradeIntent(value, context) {
    const signed = parseSignedBotUpgradeIntent(value), keyset = parseTrustKeyset(context.keyset);
    if (!signed || !keyset || keyset.issuer !== context.issuer || signed.issuer !== context.issuer)
        return null;
    const { signature, ...unsigned } = signed, p = signed.payload;
    if (p.executorId !== context.executorId || p.targetId !== context.targetId || p.expectedAuthEpoch !== context.expectedAuthEpoch
        || p.currentVersion !== context.currentVersion || p.currentReference !== context.currentReference || p.buildReference !== context.buildReference
        || context.time.now < p.issuedAt || context.time.now >= p.expiresAt)
        return null;
    const authorized = authorizeTrustKey(keyset, signed.kid, signed.purpose, p, context.time);
    if (!authorized.ok)
        return null;
    try {
        return context.verify(b64urlDecode(authorized.key.publicKey), botUpgradeIntentSigningBytes(unsigned), b64urlDecode(signature)) === true ? p : null;
    }
    catch {
        return null;
    }
}
export function parseUpgradeAgentPullResult(value) {
    return platformParseData(value, data => {
        if (!platformExact(data, { intent: x => x === null || !!parseSignedBotUpgradeIntent(x),
            manifest: x => x === null || !!parseReleaseManifest(x), cancel: x => x === null || !!parseUpgradeAgentAccept(x) }))
            return false;
        const { intent, manifest, cancel } = data;
        if (!intent)
            return manifest === null;
        const { targetVersion, targetReference, targetSha256 } = intent.payload;
        return cancel === null && manifest?.product === 'bot-runtime' && manifest.version === targetVersion
            && manifest.reference === targetReference && manifest.sha256 === targetSha256;
    });
}
export function isBotUpgradeCompatible(manifest, observation) {
    const m = parseReleaseManifest(manifest), o = parseUpgradeObservation(observation, 'bot-runtime');
    if (m?.product !== 'bot-runtime' || !o || !o.actualReference || o.busy !== false || o.health !== 'healthy')
        return false;
    const c = m.compatibility;
    return UPGRADE_CAPABILITIES['bot-runtime'].every(cap => o.upgradeCapabilities.includes(cap)) && c.protocol === o.protocol
        && c.capabilities.every(cap => o.capabilities.includes(cap)) && o.databaseVersion !== null && o.databaseVersion >= c.minDatabaseVersion;
}
const nullable = (check) => (x) => x === null || check(x);
const phases = ['draining', 'running', 'verifying', 'reconciled', 'rolled-back', 'failed', 'cancelled', 'unknown'];
/** Compare when settling, so a conflicting receipt can be recorded as unknown. */
export function upgradeAgentResultDigest(report) {
    return trustSha256Hex(utf8(platformCanonicalJson({ ...report, resultDigest: null })));
}
/** Gateway must retain attributable contradictions, but never settle them as a clean abort. */
export function classifyUpgradeAgentReport(value) {
    const report = platformParseData(value, data => {
        if (!platformExact(data, { ...accept, seq: positive, reportedAt: positive,
            phase: x => typeof x === 'string' && phases.includes(x), executionStarted: x => typeof x === 'boolean',
            actualVersion: nullable(version), actualReference: nullable(isBotUpgradeReference), buildReference: nullable(build),
            health: x => x === 'healthy' || x === 'degraded' || x === 'unhealthy' || x === 'unknown',
            rollbackReference: nullable(x => typeof x === 'string' && /^rp_[A-Za-z0-9_-]{1,125}$/.test(x)),
            rollbackEvidence: x => x === null || x === 'verified', resultDigest: nullable(digest),
            errorCode: nullable(x => typeof x === 'string' && /^upgrade\/[a-z][a-z0-9-]{0,62}$/.test(x)),
        }))
            return false;
        const r = data, phase = r.phase;
        if (!matchesDigest(r))
            return false;
        if (phase === 'cancelled' || phase === 'failed' || phase === 'draining')
            return true;
        const failed = phase === 'unknown' || phase === 'rolled-back';
        if ((phase !== 'unknown' && !r.executionStarted) || r.executionStarted !== !!r.rollbackReference
            || (phase === 'rolled-back') !== (r.rollbackEvidence === 'verified') || failed !== (r.errorCode !== null))
            return false;
        if (phase === 'reconciled' || phase === 'rolled-back') {
            return !!r.actualVersion && !!r.actualReference && !!r.buildReference && r.health === 'healthy' && !!r.resultDigest;
        }
        return r.resultDigest === null;
    });
    if (!report)
        return null;
    const { phase } = report;
    const conflict = (phase === 'cancelled' || phase === 'failed' || phase === 'draining') && (report.executionStarted || report.actualVersion !== null || report.actualReference !== null || report.buildReference !== null
        || report.health !== 'unknown' || report.rollbackReference !== null || report.rollbackEvidence !== null
        || report.resultDigest !== null || (phase === 'failed'
        ? report.errorCode !== 'upgrade/busy' && report.errorCode !== 'upgrade/busy-or-changed'
        : report.errorCode !== null));
    return { report, conflict };
}
export function parseUpgradeAgentReport(value) {
    const parsed = classifyUpgradeAgentReport(value);
    return parsed && !parsed.conflict ? parsed.report : null;
}
