import { platformParseData } from './platform-data.ts';
import { isBotNodeId, isPlatformBase64url, isPublicPlatformOrigin, platformExact, platformInteger, PLATFORM_CHALLENGE_LIFETIME_MS } from './platform.ts';
import { platformCanonicalJson, type PlatformVerify } from './platform-sign.ts';
import { parseUpgradeObservation, UPGRADE_CAPABILITIES, type UpgradeObservation } from './platform-version.ts';
import { isBotReleaseRepository, parseReleaseManifest, type SignedReleaseManifest } from './release-manifest.ts';
import { authorizeTrustKey, parseTrustKeyset, trustSha256Hex, type TrustKeyset, type TrustTime } from './trust-keys.ts';
import { b64urlDecode, utf8 } from './util.ts';

const base = '/api/v1/upgrade-agents';
export const UPGRADE_AGENT_CHALLENGE_PATH = `${base}/challenges`;
export const UPGRADE_AGENT_REGISTER_PATH = `${base}/register`;
export const UPGRADE_AGENT_PULL_PATH = `${base}/intents`;
export const UPGRADE_AGENT_PROOF_HEADER = 'x-upgrade-agent-proof';
export const upgradeAgentAcceptPath = (operationId: string) => `${base}/operations/${operationId}/accept`;
export const upgradeAgentReportPath = (operationId: string) => `${base}/operations/${operationId}/report`;
export const BOT_UPGRADE_INTENT_LIFETIME_MS = 900_000;

export interface UpgradeAgentRegister { executorId: string; targetId: string; publicKey: string }
export interface UpgradeAgentPull { currentVersion: string; currentReference: string; buildReference: string }
export type UpgradeAgentProofPurpose = 'upgrade-agent-register' | 'upgrade-agent-control' | 'upgrade-agent-report';
export interface UpgradeAgentChallengeRequest {
  path: string; bodyDigest: string; executorId: string; targetId: string;
  publicKey: string | null; pull: UpgradeAgentPull | null;
}
export interface UpgradeAgentChallenge extends UpgradeAgentChallengeRequest {
  schemaVersion: 1; challengeId: string; nonce: string; purpose: UpgradeAgentProofPurpose;
  platformId: string; origin: string; method: 'GET' | 'POST'; issuedAt: number; expiresAt: number;
}
export interface UpgradeAgentProof { challenge: UpgradeAgentChallenge; signature: string }

export interface UpgradeAgentAccept {
  operationId: string; executorId: string; targetId: string; releaseId: string; expectedAuthEpoch: number;
  targetVersion: string; targetReference: string; targetSha256: string;
}
export interface BotUpgradeIntent extends UpgradeAgentAccept, UpgradeAgentPull {
  targetProduct: 'bot-runtime'; issuedAt: number; expiresAt: number;
}
export interface SignedBotUpgradeIntent {
  schemaVersion: 1; purpose: 'bot-upgrade-intent'; issuer: string; kid: string; payload: BotUpgradeIntent; signature: string;
}
export type UpgradeAgentPullResult =
  | { intent: SignedBotUpgradeIntent; manifest: SignedReleaseManifest; cancel: null }
  | { intent: null; manifest: null; cancel: UpgradeAgentAccept | null };
export interface UpgradeAgentReport extends UpgradeAgentAccept {
  seq: number; reportedAt: number;
  phase: 'draining' | 'running' | 'verifying' | 'reconciled' | 'failed' | 'rolled-back' | 'cancelled' | 'unknown';
  executionStarted: boolean; actualVersion: string | null; actualReference: string | null; buildReference: string | null;
  health: UpgradeObservation['health']; rollbackReference: string | null; rollbackEvidence: 'verified' | null;
  resultDigest: string | null; errorCode: string | null;
}

const identifier = (prefix: string) => (x: unknown): x is string => typeof x === 'string' && x.startsWith(prefix)
  && isPlatformBase64url(x.slice(prefix.length), 16);
export const isUpgradeOperationId = identifier('uop_');
export const isUpgradeAgentId = identifier('uag_');
const digest = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const publicKey = (x: unknown) => isPlatformBase64url(x, 32);
const signature = (x: unknown) => isPlatformBase64url(x, 64);
const positive = (x: unknown) => platformInteger(x) && Number(x) > 0;
const name = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 512 && !/[\s\p{Cc}\p{Cs}]/u.test(x);
const version = (x: unknown) => typeof x === 'string' && x.length <= 64 && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(x);
const build = (x: unknown) => typeof x === 'string' && /^sha256:[a-f0-9]{64}$/.test(x);
export function isBotUpgradeReference(x: unknown): x is string {
  if (typeof x !== 'string' || x.length > 300) return false;
  const at = x.indexOf('@');
  return at > 0 && isBotReleaseRepository(x.slice(0, at)) && build(x.slice(at + 1));
}

const identity = { executorId: isUpgradeAgentId, targetId: isBotNodeId };
const pull = { currentVersion: version, currentReference: isBotUpgradeReference, buildReference: build };
const accept = {
  ...identity, operationId: isUpgradeOperationId, expectedAuthEpoch: platformInteger,
  releaseId: (x: unknown) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x),
  targetVersion: version, targetReference: isBotUpgradeReference, targetSha256: digest,
};
const matchesDigest = (x: UpgradeAgentAccept) => x.targetReference.endsWith(`@sha256:${x.targetSha256}`);

export const parseUpgradeAgentRegister = (v: unknown) => platformParseData<UpgradeAgentRegister>(v,
  x => platformExact(x, { ...identity, publicKey }));
export const parseUpgradeAgentPull = (v: unknown) => platformParseData<UpgradeAgentPull>(v, x => platformExact(x, pull));
export const parseUpgradeAgentAccept = (v: unknown) => platformParseData<UpgradeAgentAccept>(v,
  x => platformExact(x, accept) && matchesDigest(x as UpgradeAgentAccept));

export function upgradeAgentProofPurpose(path: string): UpgradeAgentProofPurpose | null {
  if (path === UPGRADE_AGENT_REGISTER_PATH) return 'upgrade-agent-register';
  if (path === UPGRADE_AGENT_PULL_PATH) return 'upgrade-agent-control';
  const id = path.split('/')[5];
  if (!id || !isUpgradeOperationId(id)) return null;
  if (path === upgradeAgentAcceptPath(id)) return 'upgrade-agent-control';
  return path === upgradeAgentReportPath(id) ? 'upgrade-agent-report' : null;
}

const requestFields = {
  ...identity, path: (x: unknown) => typeof x === 'string' && upgradeAgentProofPurpose(x) !== null, bodyDigest: digest,
  publicKey: (x: unknown) => x === null || publicKey(x), pull: (x: unknown) => x === null || platformExact(x, pull),
};
const validRequest = (x: UpgradeAgentChallengeRequest) => (x.path === UPGRADE_AGENT_REGISTER_PATH) === (x.publicKey !== null)
  && (x.path === UPGRADE_AGENT_PULL_PATH) === (x.pull !== null)
  && (!x.pull || x.bodyDigest === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
export const parseUpgradeAgentChallengeRequest = (v: unknown) => platformParseData<UpgradeAgentChallengeRequest>(v,
  x => platformExact(x, requestFields) && validRequest(x as UpgradeAgentChallengeRequest));

function validChallenge(x: unknown): boolean {
  if (!platformExact(x, { ...requestFields, schemaVersion: n => n === 1, challengeId: identifier('ch_'), nonce: publicKey,
    purpose: name, platformId: name, origin: isPublicPlatformOrigin, method: name, issuedAt: positive, expiresAt: positive })) return false;
  const c = x as UpgradeAgentChallenge;
  return validRequest(c) && c.purpose === upgradeAgentProofPurpose(c.path) && c.method === (c.pull ? 'GET' : 'POST')
    && c.expiresAt > c.issuedAt && c.expiresAt - c.issuedAt <= PLATFORM_CHALLENGE_LIFETIME_MS;
}
export const parseUpgradeAgentChallenge = (v: unknown) => platformParseData<UpgradeAgentChallenge>(v, validChallenge);
export const parseUpgradeAgentProof = (v: unknown) => platformParseData<UpgradeAgentProof>(v,
  x => platformExact(x, { challenge: validChallenge, signature }));

export function upgradeAgentProofSigningBytes(challenge: UpgradeAgentChallenge): Uint8Array {
  const parsed = parseUpgradeAgentChallenge(challenge);
  if (!parsed) throw new TypeError('Invalid upgrade agent challenge');
  return utf8(`DSHMOBILE-UPGRADE-AGENT-PROOF-V1\n${platformCanonicalJson(parsed)}`);
}

export function verifyUpgradeAgentProof(value: unknown, context: {
  expectedChallenge: UpgradeAgentChallenge; publicKey: string; now: number; verify: PlatformVerify;
}): boolean {
  const signed = parseUpgradeAgentProof(value), c = parseUpgradeAgentChallenge(context.expectedChallenge);
  if (!signed || !c || !publicKey(context.publicKey) || (c.publicKey !== null && c.publicKey !== context.publicKey)
    || !platformInteger(context.now) || context.now < c.issuedAt || context.now >= c.expiresAt
    || platformCanonicalJson(c) !== platformCanonicalJson(signed.challenge)) return false;
  try {
    return context.verify(b64urlDecode(context.publicKey), upgradeAgentProofSigningBytes(c), b64urlDecode(signed.signature)) === true;
  } catch { return false; }
}

function validIntent(input: unknown): boolean {
  if (!platformExact(input, { ...accept, ...pull, targetProduct: x => x === 'bot-runtime', issuedAt: positive, expiresAt: positive })) return false;
  const p = input as BotUpgradeIntent;
  if (!matchesDigest(p) || p.currentReference.endsWith(`@sha256:${p.targetSha256}`)
    || p.expiresAt <= p.issuedAt || p.expiresAt - p.issuedAt > BOT_UPGRADE_INTENT_LIFETIME_MS) return false;
  const current = p.currentVersion.split('.'), next = p.targetVersion.split('.');
  const i = current.findIndex((part, index) => part !== next[index]);
  return i >= 0 && BigInt(next[i]!) > BigInt(current[i]!);
}

const envelope = {
  schemaVersion: (x: unknown) => x === 1, purpose: (x: unknown) => x === 'bot-upgrade-intent',
  issuer: name, kid: digest, payload: validIntent,
};
export const parseBotUpgradeIntent = (v: unknown) => platformParseData<BotUpgradeIntent>(v, validIntent);
export const parseSignedBotUpgradeIntent = (v: unknown) => platformParseData<SignedBotUpgradeIntent>(v,
  x => platformExact(x, { ...envelope, signature }));

export function botUpgradeIntentSigningBytes(input: Omit<SignedBotUpgradeIntent, 'signature'>): Uint8Array {
  const unsigned = platformParseData(input, x => platformExact(x, envelope));
  if (!unsigned) throw new TypeError('Invalid bot upgrade intent');
  return utf8(`DSHMOBILE-BOT-UPGRADE-INTENT-V1\n${platformCanonicalJson(unsigned)}`);
}

/** The caller authenticates the root-signed keyset and independently verifies the offline manifest. */
export function verifyBotUpgradeIntent(value: unknown, context: UpgradeAgentPull & {
  issuer: string; keyset: TrustKeyset; time: TrustTime; verify: PlatformVerify;
  targetId: string; executorId: string; expectedAuthEpoch: number;
}): BotUpgradeIntent | null {
  const signed = parseSignedBotUpgradeIntent(value), keyset = parseTrustKeyset(context.keyset);
  if (!signed || !keyset || keyset.issuer !== context.issuer || signed.issuer !== context.issuer) return null;
  const { signature, ...unsigned } = signed, p = signed.payload;
  if (p.executorId !== context.executorId || p.targetId !== context.targetId || p.expectedAuthEpoch !== context.expectedAuthEpoch
    || p.currentVersion !== context.currentVersion || p.currentReference !== context.currentReference || p.buildReference !== context.buildReference
    || context.time.now < p.issuedAt || context.time.now >= p.expiresAt) return null;
  const authorized = authorizeTrustKey(keyset, signed.kid, signed.purpose, p, context.time);
  if (!authorized.ok) return null;
  try {
    return context.verify(b64urlDecode(authorized.key.publicKey), botUpgradeIntentSigningBytes(unsigned), b64urlDecode(signature)) === true ? p : null;
  } catch { return null; }
}

export function parseUpgradeAgentPullResult(value: unknown): UpgradeAgentPullResult | null {
  return platformParseData<UpgradeAgentPullResult>(value, data => {
    if (!platformExact(data, { intent: x => x === null || !!parseSignedBotUpgradeIntent(x),
      manifest: x => x === null || !!parseReleaseManifest(x), cancel: x => x === null || !!parseUpgradeAgentAccept(x) })) return false;
    const { intent, manifest, cancel } = data as UpgradeAgentPullResult;
    if (!intent) return manifest === null;
    const { targetVersion, targetReference, targetSha256 } = intent.payload;
    return cancel === null && manifest?.product === 'bot-runtime' && manifest.version === targetVersion
      && manifest.reference === targetReference && manifest.sha256 === targetSha256;
  });
}

export function isBotUpgradeCompatible(manifest: unknown, observation: unknown): boolean {
  const m = parseReleaseManifest(manifest), o = parseUpgradeObservation(observation, 'bot-runtime');
  if (m?.product !== 'bot-runtime' || !o || !o.actualReference || o.busy !== false || o.health !== 'healthy') return false;
  const c = m.compatibility;
  return UPGRADE_CAPABILITIES['bot-runtime'].every(cap => o.upgradeCapabilities.includes(cap)) && c.protocol === o.protocol
    && c.capabilities!.every(cap => o.capabilities.includes(cap)) && o.databaseVersion !== null && o.databaseVersion >= c.minDatabaseVersion!;
}

const nullable = (check: (x: unknown) => boolean) => (x: unknown) => x === null || check(x);
const phases = ['draining', 'running', 'verifying', 'reconciled', 'rolled-back', 'failed', 'cancelled', 'unknown'];
/** Compare when settling, so a conflicting receipt can be recorded as unknown. */
export function upgradeAgentResultDigest(report: UpgradeAgentReport): string {
  return trustSha256Hex(utf8(platformCanonicalJson({ ...report, resultDigest: null })));
}

/** Gateway must retain attributable contradictions, but never settle them as a clean abort. */
export function classifyUpgradeAgentReport(value: unknown) {
  const report = platformParseData<UpgradeAgentReport>(value, data => {
    if (!platformExact(data, { ...accept, seq: positive, reportedAt: positive,
      phase: x => typeof x === 'string' && phases.includes(x), executionStarted: x => typeof x === 'boolean',
      actualVersion: nullable(version), actualReference: nullable(isBotUpgradeReference), buildReference: nullable(build),
      health: x => x === 'healthy' || x === 'degraded' || x === 'unhealthy' || x === 'unknown',
      rollbackReference: nullable(x => typeof x === 'string' && /^rp_[A-Za-z0-9_-]{1,125}$/.test(x)),
      rollbackEvidence: x => x === null || x === 'verified', resultDigest: nullable(digest),
      errorCode: nullable(x => typeof x === 'string' && /^upgrade\/[a-z][a-z0-9-]{0,62}$/.test(x)),
    })) return false;
    const r = data as UpgradeAgentReport, phase = r.phase;
    if (!matchesDigest(r)) return false;
    if (phase === 'cancelled' || phase === 'failed' || phase === 'draining') return true;
    const failed = phase === 'unknown' || phase === 'rolled-back';
    if ((phase !== 'unknown' && !r.executionStarted) || r.executionStarted !== !!r.rollbackReference
      || (phase === 'rolled-back') !== (r.rollbackEvidence === 'verified') || failed !== (r.errorCode !== null)) return false;
    if (phase === 'reconciled' || phase === 'rolled-back') {
      return !!r.actualVersion && !!r.actualReference && !!r.buildReference && r.health === 'healthy' && !!r.resultDigest;
    }
    return r.resultDigest === null;
  });
  if (!report) return null;
  const { phase } = report;
  const conflict = (phase === 'cancelled' || phase === 'failed' || phase === 'draining') && (
    report.executionStarted || report.actualVersion !== null || report.actualReference !== null || report.buildReference !== null
    || report.health !== 'unknown' || report.rollbackReference !== null || report.rollbackEvidence !== null
    || report.resultDigest !== null || (phase === 'failed'
      ? report.errorCode !== 'upgrade/busy' && report.errorCode !== 'upgrade/busy-or-changed'
      : report.errorCode !== null));
  return { report, conflict };
}

export function parseUpgradeAgentReport(value: unknown): UpgradeAgentReport | null {
  const parsed = classifyUpgradeAgentReport(value);
  return parsed && !parsed.conflict ? parsed.report : null;
}
