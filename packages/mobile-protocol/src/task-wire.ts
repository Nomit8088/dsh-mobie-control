import { isAccountId, isSha256Hex } from './bot-contracts.ts';
import type { BotDshLeaseRequest } from './bot-dsh.ts';
import { platformParseData } from './platform-data.ts';
import { checkPlatformWindow, platformCanonicalJson } from './platform-sign.ts';
import { BOT_DSH_LEASE_MAX_MS, isBotNodeId, isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger, type BotDshLease } from './platform.ts';
import type { SkillVerifyContext } from './skill-sign.ts';
import { isTailnetHost } from './tailnet.ts';
import { authorizeTrustKey, trustSha256Hex } from './trust-keys.ts';
import { b64urlDecode, utf8 } from './util.ts';

export const BOT_TASK_PATH = '/mobile/bot-v2';
export const PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH = '/api/v1/bot-nodes/task-directory';
export const PLATFORM_BOT_NODE_TASK_LEASES_PATH = '/api/v1/bot-nodes/task-leases';
export const BOT_TASK_METHODS = ['task/discover', 'task/bind', 'task/context/put', 'task/submit', 'task/status'] as const;
export type BotTaskMethod = typeof BOT_TASK_METHODS[number];
export type BotTaskDirectoryRequest = BotDshLeaseRequest;
interface TaskTarget { tailnetEndpoint: string; tlsSpkiSha256B64: string; policyRevision: number }
type TaskScope = { scopeDigest: string; requestedCaps: readonly BotTaskMethod[] } & (
  { purpose: 'discover'; taskId?: never } | { purpose: 'task'; taskId: string }
);
export type BotTaskLeaseRequest = BotTaskDirectoryRequest & TaskTarget & TaskScope;
export type BotTaskDirectory = Omit<BotDshLease, 'leaseId'> & TaskTarget & { capabilities: readonly BotTaskMethod[] };
export type BotTaskLease = BotTaskDirectory & TaskScope & { leaseId: string };
type Envelope = { schemaVersion: 1; issuer: string; kid: string; signature: string };
export type BotTaskSignedDirectory = Envelope & {
  purpose: 'bot-task-directory'; audience: { kind: 'node'; nodeId: string }; payload: BotTaskDirectory;
};
export type BotTaskSignedLease = Envelope & {
  purpose: 'bot-task-lease'; audience: { kind: 'host'; hostId: string }; payload: BotTaskLease;
};
export type BotTaskUnsigned = Omit<BotTaskSignedLease, 'signature'> | Omit<BotTaskSignedDirectory, 'signature'>;
export interface BotTaskOffer { t: 'platform/task-offer'; schemaVersion: 2; lease: BotTaskSignedLease; connectionNonce: string }
export interface BotTaskChallenge { t: 'platform/task-challenge'; schemaVersion: 2; nonce: string; hostProof: string }
export interface BotTaskHello { t: 'platform/task-hello'; schemaVersion: 2; botNodeProof: string }

export function parseBotTaskEndpoint(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 512) return null;
  try {
    const url = new URL(v);
    return url.port !== '0' && isTailnetHost(url.hostname) && v === `wss://${url.host}${BOT_TASK_PATH}` ? v : null;
  } catch { return null; }
}
export function isBotTaskCapabilities(v: unknown): v is BotTaskMethod[] {
  return Array.isArray(v) && v.length > 0 && v.length <= BOT_TASK_METHODS.length && new Set(v).size === v.length
    && v.every(m => BOT_TASK_METHODS.includes(m));
}
const positive = (v: unknown) => platformInteger(v) && (v as number) > 0;
const hostId = (v: unknown) => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const nonce = (v: unknown) => isPlatformBase64url(v, 32);
const proof = (v: unknown) => isPlatformBase64url(v, 64);
const target = { tailnetEndpoint: (v: unknown) => parseBotTaskEndpoint(v) !== null, tlsSpkiSha256B64: nonce, policyRevision: positive };
const request = { accountId: isAccountId, hostId, grantEpoch: positive };
function scope(v: unknown) {
  const discover = (v as TaskScope).purpose === 'discover';
  return {
    purpose: (p: unknown) => p === (discover ? 'discover' : 'task'), scopeDigest: isSha256Hex,
    ...(discover ? {} : { taskId: (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) }),
    requestedCaps: (caps: unknown) => isBotTaskCapabilities(caps) && caps.every(m => (m === 'task/discover') === discover),
  };
}
export const parseBotTaskDirectoryRequest = (v: unknown) => platformParseData<BotTaskDirectoryRequest>(v, x => platformExact(x, request));
export const parseBotTaskLeaseRequest = (v: unknown) => platformParseData<BotTaskLeaseRequest>(v, x => platformExact(x, { ...request, ...target, ...scope(x) }));

function payload(v: unknown, lease: boolean): boolean {
  if (!platformExact(v, {
    schemaVersion: n => n === 1, accountId: isAccountId, hostId, nodeId: isBotNodeId, nodeKeyFingerprint: isSha256Hex,
    hostPublicKey: nonce, authEpoch: e => platformExact(e, { account: positive, host: positive, membership: positive, node: positive }),
    botHostGrantEpoch: positive, issuedAt: platformInteger, expiresAt: platformInteger, capabilities: isBotTaskCapabilities, ...target,
    ...(lease ? { ...scope(v), leaseId: (s: unknown) => typeof s === 'string' && s.startsWith('lease_') && isPlatformBase64url(s.slice(6), 16) } : {}),
  })) return false;
  const p = v as BotTaskLease;
  return p.issuedAt < p.expiresAt && p.expiresAt - p.issuedAt <= BOT_DSH_LEASE_MAX_MS
    && p.hostId === `h_${trustSha256Hex(b64urlDecode(p.hostPublicKey)).slice(0, 32)}`
    && (!lease || p.requestedCaps.every(method => p.capabilities.includes(method)));
}
function envelope(v: unknown, lease: boolean, signed: boolean): boolean {
  if (!platformExact(v, {
    schemaVersion: n => n === 1, issuer: isPlatformSessionId, kid: isSha256Hex,
    purpose: p => p === (lease ? 'bot-task-lease' : 'bot-task-directory'), payload: p => payload(p, lease),
    audience: a => lease ? platformExact(a, { kind: k => k === 'host', hostId }) : platformExact(a, { kind: k => k === 'node', nodeId: isBotNodeId }),
    ...(signed ? { signature: proof } : {}),
  })) return false;
  const { audience, payload: p } = v as BotTaskUnsigned;
  return audience.kind === 'host' ? audience.hostId === p.hostId : audience.nodeId === p.nodeId;
}
export const parseBotTaskSignedLease = (v: unknown) => platformParseData<BotTaskSignedLease>(v, x => envelope(x, true, true));
export const parseBotTaskSignedDirectory = (v: unknown) => platformParseData<BotTaskSignedDirectory>(v, x => envelope(x, false, true));
export function botTaskSigningBytes(input: BotTaskUnsigned): Uint8Array {
  const value = platformParseData<BotTaskUnsigned>(input, x => envelope(x, (x as BotTaskUnsigned).purpose === 'bot-task-lease', false));
  if (!value) throw new TypeError('Invalid signed task payload');
  return utf8(platformCanonicalJson(value));
}
type VerifyContext = SkillVerifyContext & { hostId: string; accountId?: string; nodeId?: string; nodeKeyFingerprint?: string; grantEpoch?: number };
function verify(signed: BotTaskSignedLease | BotTaskSignedDirectory, ctx: VerifyContext) {
  const { signature, ...unsigned } = signed, p = signed.payload;
  if (signed.issuer !== ctx.issuer || ctx.keyset.issuer !== ctx.issuer || p.hostId !== ctx.hostId
    || ctx.nodeId !== undefined && p.nodeId !== ctx.nodeId || ctx.accountId !== undefined && p.accountId !== ctx.accountId
    || ctx.nodeKeyFingerprint !== undefined && p.nodeKeyFingerprint !== ctx.nodeKeyFingerprint
    || ctx.grantEpoch !== undefined && p.botHostGrantEpoch !== ctx.grantEpoch
    || ctx.time.now < p.issuedAt || ctx.time.now >= p.expiresAt || !checkPlatformWindow(p.issuedAt, p.expiresAt, ctx.time).ok) return false;
  const auth = authorizeTrustKey(ctx.keyset, signed.kid, signed.purpose, p, ctx.time);
  try { return auth.ok && ctx.verify(b64urlDecode(auth.key.publicKey), botTaskSigningBytes(unsigned), b64urlDecode(signature)); }
  catch { return false; }
}
export function verifyBotTaskDirectory(input: unknown, ctx: VerifyContext & { nodeId: string }) {
  const signed = parseBotTaskSignedDirectory(input);
  return signed && verify(signed, ctx) ? signed.payload : null;
}
export function verifyBotTaskLease(input: unknown, ctx: VerifyContext) {
  const signed = parseBotTaskSignedLease(input);
  return signed && verify(signed, ctx) ? signed.payload : null;
}
export const parseBotTaskOffer = (v: unknown) => platformParseData<BotTaskOffer>(v, x => platformExact(x, {
  t: t => t === 'platform/task-offer', schemaVersion: n => n === 2, lease: l => envelope(l, true, true), connectionNonce: nonce,
}));
export const parseBotTaskChallenge = (v: unknown) => platformParseData<BotTaskChallenge>(v, x => platformExact(x, {
  t: t => t === 'platform/task-challenge', schemaVersion: n => n === 2, nonce, hostProof: proof,
}));
export const parseBotTaskHello = (v: unknown) => platformParseData<BotTaskHello>(v, x => platformExact(x, {
  t: t => t === 'platform/task-hello', schemaVersion: n => n === 2, botNodeProof: proof,
}));
export function botTaskProofSigningBytes(role: 'host-proof' | 'bot-node-proof', offerDigest: string, hostNonce: string): Uint8Array {
  if ((role !== 'host-proof' && role !== 'bot-node-proof') || !isSha256Hex(offerDigest) || !nonce(hostNonce)) throw new TypeError('Invalid task transcript');
  return utf8(platformCanonicalJson(['dsh-mobile/bot-task/v2', BOT_TASK_PATH, role, offerDigest, hostNonce]));
}
