import { BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT, isAccountId, isSha256Hex } from './bot-contracts.ts';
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
export const BOT_TASK_METHODS = [
  'task/discover', 'task/bind', 'task/context/put', 'task/submit', 'task/status', 'task/pending',
  'task/export/list', 'task/export/chunk', 'task/input/chunk',
] as const;
export type BotTaskMethod = typeof BOT_TASK_METHODS[number];
/** Read-only v2 methods: no `command`, allowed with `taskWrites: false`, scoped to one bound task session. */
export const BOT_TASK_READ_METHODS = ['task/pending', 'task/export/list', 'task/export/chunk'] as const;
export type BotTaskReadMethod = typeof BOT_TASK_READ_METHODS[number];
export function isBotTaskReadMethod(m: unknown): m is BotTaskReadMethod {
  return typeof m === 'string' && (BOT_TASK_READ_METHODS as readonly string[]).includes(m);
}
/** Node-to-Bridge target input staging methods. Never read-only: these write isolated staging bytes. */
export const BOT_TASK_INPUT_METHODS = ['task/input/chunk'] as const;
export type BotTaskInputMethod = typeof BOT_TASK_INPUT_METHODS[number];
export function isBotTaskInputMethod(m: unknown): m is BotTaskInputMethod {
  return typeof m === 'string' && (BOT_TASK_INPUT_METHODS as readonly string[]).includes(m);
}
/**
 * Optional host capabilities that an old Gateway may reject at registration (HTTP 400 fallback).
 * This is a registration fallback list, not the read-only allow-list: `BOT_TASK_READ_METHODS` stays
 * read-only and never contains `task/input/chunk`.
 */
export const BOT_TASK_OPTIONAL_METHODS = [...BOT_TASK_READ_METHODS, ...BOT_TASK_INPUT_METHODS] as const;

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
export const BOT_TASK_EXPORT_TYPES: Readonly<Record<string, string>> = Object.freeze({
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
export function isBotTaskExportSensitivePath(displayPath: string): boolean {
  if (typeof displayPath !== 'string') return true;
  const segments = displayPath.split(/[\\/]+/).slice(0, -1);
  return segments.some(seg => SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase()));
}

/** Classify a declared file's display name. Returns the MIME or the ineligible reason. */
export function classifyBotTaskExportName(name: string): { mime: string } | { reason: 'type_denied' } {
  if (typeof name !== 'string' || SENSITIVE_NAME_RE.test(name)) return { reason: 'type_denied' };
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const mime = Object.hasOwn(BOT_TASK_EXPORT_TYPES, ext) ? BOT_TASK_EXPORT_TYPES[ext] : undefined;
  return mime ? { mime } : { reason: 'type_denied' };
}

export interface BotTaskExportSource { readonly seq: number; readonly index: number }
export type BotTaskExportIneligibleReasonWire = 'out_of_workspace' | 'unknown_workspace' | 'too_large' | 'type_denied' | 'absent';
export const BOT_TASK_EXPORT_INELIGIBLE_REASONS_WIRE = ['out_of_workspace', 'unknown_workspace', 'too_large', 'type_denied', 'absent'] as const;
export interface BotTaskExportItemWire {
  readonly source: BotTaskExportSource;
  /** Opaque host version; compared for equality only. Absent when the host cannot version the file (then ineligible). */
  readonly sourceVersion?: string;
  /** Display basename only. */
  readonly name: string;
  readonly bytes: number;
  readonly mime?: string;
  readonly eligible: boolean;
  readonly reason?: BotTaskExportIneligibleReasonWire;
}
export interface BotTaskExportListResponseWire {
  readonly taskId: string;
  readonly sessionId: string;
  readonly items: readonly BotTaskExportItemWire[];
  readonly truncated: boolean;
}
export interface BotTaskExportChunkResponseWire {
  readonly source: BotTaskExportSource;
  readonly sourceVersion: string;
  readonly offset: number;
  readonly length: number;
  readonly bytes: number;
  /** Base64 of exactly `length` bytes. */
  readonly data: string;
  readonly eof: boolean;
  /** Full-content SHA-256 hex; required on the `eof` chunk, absent otherwise. */
  readonly digest?: string;
}
export const BOT_TASK_PENDING_STATES = ['open', 'continued', 'settled', 'expired', 'cancelled', 'revoked'] as const;
export type BotTaskPendingStateWire = typeof BOT_TASK_PENDING_STATES[number];
/** Read-only pending hint projected over `/mobile/bot-v2`. Never carries pendingId, prompts, commandText, diffText, or options. */
export interface BotTaskPendingHintWire {
  readonly taskId: string;
  readonly sessionId: string;
  readonly kind: 'question' | 'approval';
  readonly interactionKey: string;
  readonly state: BotTaskPendingStateWire;
  readonly expiresAt?: number;
}
export interface BotTaskPendingResponseWire {
  readonly taskId: string;
  readonly sessionId: string;
  readonly revision: number;
  readonly hints: readonly BotTaskPendingHintWire[];
}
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

const taskTokenId = (v: unknown): v is string => typeof v === 'string' && /^[\w.:@+-]{1,256}$/.test(v);
const nonNegSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function checkPendingHintWire(v: unknown, expectedTaskId: string, expectedSessionId: string): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj);
  const allowed = new Set(['taskId', 'sessionId', 'kind', 'interactionKey', 'state', 'expiresAt']);
  if (!keys.every(k => allowed.has(k))) return false;
  return obj.taskId === expectedTaskId
    && obj.sessionId === expectedSessionId
    && (obj.kind === 'question' || obj.kind === 'approval')
    && taskTokenId(obj.interactionKey)
    && typeof obj.state === 'string'
    && (BOT_TASK_PENDING_STATES as readonly string[]).includes(obj.state)
    && (obj.expiresAt === undefined || nonNegSafeInt(obj.expiresAt));
}

export function parseBotTaskPendingResponse(value: unknown): BotTaskPendingResponseWire | null {
  return platformParseData<BotTaskPendingResponseWire>(value, v => {
    if (!platformExact(v, {
      taskId: taskTokenId,
      sessionId: taskTokenId,
      revision: nonNegSafeInt,
      hints: h => Array.isArray(h) && h.length <= 64,
    })) return false;
    const rec = v as BotTaskPendingResponseWire;
    const seen = new Set<string>();
    for (const hint of rec.hints) {
      if (!checkPendingHintWire(hint, rec.taskId, rec.sessionId)) return false;
      if (seen.has(hint.interactionKey)) return false;
      seen.add(hint.interactionKey);
    }
    return true;
  });
}

const exportSource = (v: unknown): v is BotTaskExportSource => platformExact(v, { seq: nonNegSafeInt, index: nonNegSafeInt });
const exportVersion = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 256 && !/[\u0000-\u001f]/.test(v);
const exportName = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 256
  && !/[\\/\u0000-\u001f\u007f]/.test(v) && v !== '.' && v !== '..';
const exportMime = (v: unknown): v is string => typeof v === 'string' && (Object.values(BOT_TASK_EXPORT_TYPES) as string[]).includes(v);
const b64DecodedLength = (data: unknown): number | null => {
  if (typeof data !== 'string' || data.length % 4 !== 0
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - pad;
};
const b64Exact = (data: unknown, length: number): boolean => b64DecodedLength(data) === length;

export function parseBotTaskExportListResponse(value: unknown): BotTaskExportListResponseWire | null {
  return platformParseData<BotTaskExportListResponseWire>(value, v => {
    if (!platformExact(v, {
      taskId: taskTokenId,
      sessionId: taskTokenId,
      items: i => Array.isArray(i) && i.length <= BOT_TASK_EXPORT_MAX_ITEMS,
      truncated: t => typeof t === 'boolean',
    })) return false;
    const seen = new Set<string>();
    for (const item of (v as BotTaskExportListResponseWire).items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const keys = Object.keys(item);
      if (!keys.every(k => ['source', 'sourceVersion', 'name', 'bytes', 'mime', 'eligible', 'reason'].includes(k))) return false;
      if (!exportSource(item.source) || !exportName(item.name) || !nonNegSafeInt(item.bytes)
        || typeof item.eligible !== 'boolean'
        || (item.sourceVersion !== undefined && !exportVersion(item.sourceVersion))
        || (item.mime !== undefined && !exportMime(item.mime))
        || (item.reason !== undefined && !(BOT_TASK_EXPORT_INELIGIBLE_REASONS_WIRE as readonly string[]).includes(item.reason))) return false;
      // Eligible ⇔ no reason, and eligible items must carry a version, a MIME, and fit the size cap.
      if (item.eligible === (item.reason !== undefined)) return false;
      if (item.eligible && (item.sourceVersion === undefined || item.mime === undefined || item.bytes > BOT_TASK_EXPORT_MAX_BYTES)) return false;
      const key = `${item.source.seq}:${item.source.index}`;
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  });
}

export function parseBotTaskExportChunkResponse(value: unknown): BotTaskExportChunkResponseWire | null {
  return platformParseData<BotTaskExportChunkResponseWire>(value, v => {
    const rec = v as Record<string, unknown>;
    const eof = rec?.eof === true;
    if (!platformExact(v, {
      source: exportSource,
      sourceVersion: exportVersion,
      offset: nonNegSafeInt,
      length: l => nonNegSafeInt(l) && (l as number) <= BOT_TASK_EXPORT_CHUNK_BYTES,
      bytes: b => nonNegSafeInt(b) && (b as number) <= BOT_TASK_EXPORT_MAX_BYTES,
      data: d => typeof d === 'string',
      eof: e => typeof e === 'boolean',
      ...(eof ? { digest: isSha256Hex } : {}),
    })) return false;
    const c = v as BotTaskExportChunkResponseWire;
    return c.offset + c.length <= c.bytes && c.eof === (c.offset + c.length === c.bytes) && b64Exact(c.data, c.length);
  });
}

// ---------------------------------------------------------------------------
// P5 fixed-version task file reference target input staging (design 07).
// The node sends bytes only after the reference was issued (preview/attach confirmation) and
// the target task input is explicitly sent. Bridge writes only its own isolated staging area,
// never a workspace, and answers with a verified receipt only after full length + SHA-256.
// ---------------------------------------------------------------------------

// The outer task frame also carries the existing authenticated `scope`; this payload shape is the
// exact method-specific argument set (the caller validates `scope` separately).
export interface BotTaskInputChunkRequestWire {
  readonly taskId: string;
  readonly bindingRevision: number;
  readonly referenceId: string;
  readonly digest: string;
  readonly bytes: number;
  readonly offset: number;
  /** Base64 of exactly the bytes `offset..offset+decodedLength`. */
  readonly data: string;
}
export interface BotTaskInputChunkResponseWire {
  /** Contiguous bytes accepted so far, including idempotent replay. */
  readonly nextOffset: number;
  /** True only when nextOffset === bytes and full-file SHA-256 equals digest. */
  readonly verified: boolean;
  /** Opaque target-side attachment reference; present only with verified=true. Never a path. */
  readonly attachmentRef?: string;
}

export function parseBotTaskInputChunkRequest(value: unknown): BotTaskInputChunkRequestWire | null {
  return platformParseData<BotTaskInputChunkRequestWire>(value, v => {
    if (!platformExact(v, {
      taskId: taskTokenId,
      bindingRevision: positive,
      referenceId: taskTokenId,
      digest: isSha256Hex,
      bytes: b => positive(b) && (b as number) <= BOT_TASK_EXPORT_MAX_BYTES,
      offset: nonNegSafeInt,
      data: d => typeof d === 'string',
    })) return false;
    const req = v as BotTaskInputChunkRequestWire;
    const length = b64DecodedLength(req.data);
    return length !== null && length >= 1 && length <= BOT_TASK_EXPORT_CHUNK_BYTES
      && req.offset < req.bytes && req.offset + length <= req.bytes;
  });
}

export function parseBotTaskInputChunkResponse(value: unknown): BotTaskInputChunkResponseWire | null {
  return platformParseData<BotTaskInputChunkResponseWire>(value, v => {
    const rec = v as Record<string, unknown>;
    const verified = rec?.verified === true;
    if (!platformExact(v, {
      nextOffset: n => nonNegSafeInt(n) && (n as number) <= BOT_TASK_EXPORT_MAX_BYTES,
      verified: x => typeof x === 'boolean',
      ...(verified ? { attachmentRef: taskTokenId } : {}),
    })) return false;
    const res = v as BotTaskInputChunkResponseWire;
    // A verified receipt always carries the opaque attachment reference; an unverified one never does.
    return res.verified === (res.attachmentRef !== undefined);
  });
}

/**
 * One verified target task input attachment. The node places the resolved metadata in the target
 * message command payload after `task/input/chunk` verified that exact attachmentRef; the Bridge
 * host must cross-check it against its own staged record and the task binding before using it.
 * The current Cordis task host proves only text prompt input; host consumption of this entry is
 * not claimed until a file-part path is verified (see implementation notes).
 */
export interface BotTaskInputAttachmentWire {
  readonly referenceId: string;
  readonly attachmentRef: string;
  readonly digest: string;
  readonly bytes: number;
  readonly name: string;
  readonly mime?: string;
}

export function parseBotTaskInputAttachments(value: unknown): readonly BotTaskInputAttachmentWire[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT) return null;
  const out: BotTaskInputAttachmentWire[] = [];
  const seenReference = new Set<string>();
  const seenAttachment = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const raw = item as Record<string, unknown>;
    if (!Object.keys(raw).every(k => ['referenceId', 'attachmentRef', 'digest', 'bytes', 'name', 'mime'].includes(k))) return null;
    if (!taskTokenId(raw.referenceId) || !taskTokenId(raw.attachmentRef)
      || typeof raw.digest !== 'string' || !isSha256Hex(raw.digest)
      || !nonNegSafeInt(raw.bytes) || raw.bytes > BOT_TASK_EXPORT_MAX_BYTES || !exportName(raw.name)
      || (raw.mime !== undefined && !exportMime(raw.mime))) return null;
    if (seenReference.has(raw.referenceId) || seenAttachment.has(raw.attachmentRef)) return null;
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
