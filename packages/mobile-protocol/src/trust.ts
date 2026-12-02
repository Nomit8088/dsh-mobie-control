/**
 * Root-signed trust documents and the consumer trust state machine.
 *
 * The root key signs only two things: the keyset document and a root rotation
 * statement (old root -> new root). Consumers pin the genesis root on first
 * contact over the authenticated platform origin, then follow the rotation
 * chain. Applying a newer document never depends on the old document still
 * being fresh, so a consumer that was offline for any length of time recovers
 * by itself.
 */
import { platformExact, platformInteger, PLATFORM_REPLAY_RETENTION_MS } from './platform.ts';
import { platformParseData } from './platform-data.ts';
import { platformCanonicalJson, type PlatformVerify } from './platform-sign.ts';
import { parseTrustKeyset, parseTrustRoot, trustRootCheck, TRUST_MAX_KEYS, TRUST_MAX_REVOKED_KEYS,
  type TrustKey, type TrustKeyset, type TrustRoot } from './trust-keys.ts';
import { b64urlDecode, utf8 } from './util.ts';

export const PLATFORM_TRUST_KEYS_PATH = '/api/v1/trust/keys' as const;
export const TRUST_MAX_ROOT_CHAIN = 64;
export const TRUST_STATE_SCHEMA_VERSION = 2 as const;

export interface TrustRootRotation {
  schemaVersion: 1; issuer: string; sequence: number; previous: TrustRoot; next: TrustRoot; issuedAt: number;
}
export interface TrustPayloads { 'trust-keyset': TrustKeyset; 'trust-root-rotation': TrustRootRotation }
export type TrustPurpose = keyof TrustPayloads;
export type TrustSigned<P extends TrustPurpose = TrustPurpose> = P extends TrustPurpose ? {
  schemaVersion: 1; purpose: P; issuer: string; kid: string; payload: TrustPayloads[P]; signature: string;
} : never;
export type TrustUnsigned<P extends TrustPurpose = TrustPurpose> = P extends TrustPurpose ? Omit<TrustSigned<P>, 'signature'> : never;
/** Response of GET /api/v1/trust/keys. `rootChain` runs from the genesis root to `keyset.payload.root`. */
export interface TrustBundle { keyset: TrustSigned<'trust-keyset'>; rootChain: TrustSigned<'trust-root-rotation'>[] }

type Check = (value: unknown) => boolean;
const text: Check = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const b64sig: Check = v => typeof v === 'string' && /^[A-Za-z0-9_-]{86}$/.test(v);
const rotationCheck: Check = v => platformExact(v, { schemaVersion: x => x === 1, issuer: text, sequence: x => platformInteger(x) && (x as number) > 0,
  previous: trustRootCheck, next: trustRootCheck, issuedAt: platformInteger })
  && (v as TrustRootRotation).previous.kid !== (v as TrustRootRotation).next.kid;
const payloadChecks: Record<TrustPurpose, Check> = { 'trust-keyset': v => parseTrustKeyset(v) !== null, 'trust-root-rotation': rotationCheck };
const signedCheck: Check = v => platformExact(v, { schemaVersion: x => x === 1, purpose: x => typeof x === 'string' && Object.hasOwn(payloadChecks, x),
  issuer: text, kid: text, signature: b64sig,
  payload: p => typeof (v as { purpose?: unknown }).purpose === 'string' && Object.hasOwn(payloadChecks, (v as { purpose: string }).purpose)
    && payloadChecks[(v as { purpose: TrustPurpose }).purpose](p) })
  && (v as TrustSigned).payload.issuer === (v as TrustSigned).issuer
  && ((v as TrustSigned).purpose === 'trust-keyset'
    ? (v as TrustSigned<'trust-keyset'>).payload.root.kid === (v as TrustSigned).kid
    : (v as TrustSigned<'trust-root-rotation'>).payload.previous.kid === (v as TrustSigned).kid);
export const parseTrustSigned = (v: unknown) => platformParseData<TrustSigned>(v, signedCheck);
const chainCheck: Check = v => Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && v.length <= TRUST_MAX_ROOT_CHAIN
  && Reflect.ownKeys(v).length === v.length + 1 && v.every(e => signedCheck(e) && (e as TrustSigned).purpose === 'trust-root-rotation');
export const parseTrustBundle = (v: unknown) => platformParseData<TrustBundle>(v, b => platformExact(b, {
  keyset: k => signedCheck(k) && (k as TrustSigned).purpose === 'trust-keyset', rootChain: chainCheck }));

/** Domain-separated: UTF8("dsh-mobile/trust/v1\n" + canonical(envelope without signature)). */
export function trustSigningBytes(value: TrustUnsigned | TrustSigned): Uint8Array {
  const { signature: _ignored, ...unsigned } = value as TrustSigned;
  return utf8(`dsh-mobile/trust/v1\n${platformCanonicalJson(unsigned)}`);
}
function signatureValid(signed: TrustSigned, root: TrustRoot, verify: PlatformVerify): boolean {
  try { return signed.kid === root.kid && verify(b64urlDecode(root.publicKey), trustSigningBytes(signed), b64urlDecode(signed.signature)); }
  catch { return false; }
}

// --- consumer state ---
export interface TrustState {
  schemaVersion: typeof TRUST_STATE_SCHEMA_VERSION; issuer: string;
  genesisRoot: TrustRoot; root: TrustRoot; rootSequence: number;
  keyset: TrustKeyset;
  /** Every kid ever seen as revoked; never pruned. */
  revokedKeys: string[];
  /** Immutable key records seen so far, pruned once they can no longer verify anything. */
  seenKeys: TrustKey[];
}
const seenArray: Check = v => Array.isArray(v) && v.length <= TRUST_MAX_KEYS * 4;
export function parseTrustState(value: unknown): TrustState | null {
  return platformParseData<TrustState>(value, v => {
    if (!platformExact(v, { schemaVersion: x => x === TRUST_STATE_SCHEMA_VERSION, issuer: text, genesisRoot: trustRootCheck, root: trustRootCheck,
      rootSequence: platformInteger, keyset: k => parseTrustKeyset(k) !== null,
      revokedKeys: r => Array.isArray(r) && r.length <= TRUST_MAX_REVOKED_KEYS * 4 && r.every(text), seenKeys: seenArray })) return false;
    const s = v as TrustState;
    return s.keyset.issuer === s.issuer && platformCanonicalJson(s.keyset.root) === platformCanonicalJson(s.root)
      && (s.rootSequence > 0 || platformCanonicalJson(s.root) === platformCanonicalJson(s.genesisRoot))
      && s.seenKeys.every(k => parseTrustKeyset({ ...s.keyset, keys: [k] }) !== null);
  });
}

export type TrustApplyError = 'request/invalid' | 'auth/issuer' | 'trust/signature' | 'trust/rollback' | 'trust/key-conflict';
export type TrustApplyResult = { ok: true; value: TrustState; changed: boolean } | { ok: false; error: TrustApplyError };
export interface TrustApplyContext { issuer: string; verify: PlatformVerify }

/** Follow the rotation chain from `genesis`; returns the final root and its sequence. */
function followChain(chain: readonly TrustSigned<'trust-root-rotation'>[], genesis: TrustRoot, issuer: string, verify: PlatformVerify):
  { ok: true; root: TrustRoot; sequence: number; roots: TrustRoot[] } | { ok: false; error: TrustApplyError } {
  let root = genesis; const roots = [genesis];
  for (let i = 0; i < chain.length; i++) {
    const link = chain[i]!;
    if (link.issuer !== issuer) return { ok: false, error: 'auth/issuer' };
    if (link.payload.sequence !== i + 1 || platformCanonicalJson(link.payload.previous) !== platformCanonicalJson(root)) return { ok: false, error: 'trust/signature' };
    if (!signatureValid(link, root, verify)) return { ok: false, error: 'trust/signature' };
    root = link.payload.next; roots.push(root);
  }
  return { ok: true, root, sequence: chain.length, roots };
}
function verifyKeysetEnvelope(bundle: TrustBundle, root: TrustRoot, issuer: string, verify: PlatformVerify): TrustApplyError | null {
  const ks = bundle.keyset;
  if (ks.issuer !== issuer) return 'auth/issuer';
  // Not signed under the trusted root at all: reject (retryable), never halt on it.
  if (platformCanonicalJson(ks.payload.root) !== platformCanonicalJson(root)) return 'trust/signature';
  return signatureValid(ks, root, verify) ? null : 'trust/signature';
}
function pruneSeen(keys: readonly TrustKey[], at: number): TrustKey[] {
  return keys.filter(k => k.verifyUntil + PLATFORM_REPLAY_RETENTION_MS > at);
}

/**
 * First contact. The caller must have fetched `value` from the configured,
 * hostname-verified platform origin; the genesis root is pinned from it.
 */
export function bootstrapTrust(value: unknown, context: TrustApplyContext): TrustApplyResult {
  const bundle = parseTrustBundle(value);
  if (!bundle) return { ok: false, error: 'request/invalid' };
  const genesis = bundle.rootChain.length > 0 ? bundle.rootChain[0]!.payload.previous : bundle.keyset.payload.root;
  const chain = followChain(bundle.rootChain, genesis, context.issuer, context.verify);
  if (!chain.ok) return chain;
  const error = verifyKeysetEnvelope(bundle, chain.root, context.issuer, context.verify);
  if (error) return { ok: false, error };
  const keyset = bundle.keyset.payload;
  const state: TrustState = { schemaVersion: TRUST_STATE_SCHEMA_VERSION, issuer: context.issuer, genesisRoot: genesis, root: chain.root,
    rootSequence: chain.sequence, keyset, revokedKeys: [...keyset.revokedKeys], seenKeys: pruneSeen(keyset.keys, keyset.issuedAt) };
  const parsed = parseTrustState(state);
  return parsed ? { ok: true, value: parsed, changed: true } : { ok: false, error: 'request/invalid' };
}

/**
 * Apply a fetched bundle. Older or identical documents are a no-op
 * (`changed: false`); a root-signed document that rewrites an existing key or
 * forks the root chain is `trust/key-conflict` (the only state that needs an
 * operator). Freshness is deliberately not required here.
 */
export function applyTrustBundle(current: TrustState, value: unknown, context: Pick<TrustApplyContext, 'verify'>): TrustApplyResult {
  const state = parseTrustState(current);
  const bundle = parseTrustBundle(value);
  if (!state) return { ok: false, error: 'trust/key-conflict' };
  if (!bundle) return { ok: false, error: 'request/invalid' };
  const chain = followChain(bundle.rootChain, state.genesisRoot, state.issuer, context.verify);
  if (!chain.ok) return chain;
  if (chain.sequence < state.rootSequence) return { ok: false, error: 'trust/rollback' };
  if (platformCanonicalJson(chain.roots[state.rootSequence]) !== platformCanonicalJson(state.root)) return { ok: false, error: 'trust/key-conflict' };
  const error = verifyKeysetEnvelope(bundle, chain.root, state.issuer, context.verify);
  if (error) return { ok: false, error };
  const next = bundle.keyset.payload;
  if (next.version < state.keyset.version) return { ok: true, value: state, changed: false };
  if (next.version === state.keyset.version) {
    return platformCanonicalJson(next) === platformCanonicalJson(state.keyset) && chain.sequence === state.rootSequence
      ? { ok: true, value: state, changed: false } : { ok: false, error: 'trust/key-conflict' };
  }
  if (next.issuedAt < state.keyset.issuedAt) return { ok: false, error: 'trust/rollback' };
  const seen = new Map(state.seenKeys.map(k => [k.kid, k]));
  for (const key of next.keys) {
    const prior = seen.get(key.kid);
    if (prior && platformCanonicalJson(prior) !== platformCanonicalJson(key)) return { ok: false, error: 'trust/key-conflict' };
    seen.set(key.kid, key);
  }
  const revoked = [...new Set([...state.revokedKeys, ...next.revokedKeys])];
  const updated: TrustState = { ...state, root: chain.root, rootSequence: chain.sequence, keyset: next,
    revokedKeys: revoked, seenKeys: pruneSeen([...seen.values()], next.issuedAt) };
  const parsed = parseTrustState(updated);
  return parsed ? { ok: true, value: parsed, changed: true } : { ok: false, error: 'trust/key-conflict' };
}

/**
 * The keyset to authorize objects against: the signed document plus every kid
 * this consumer has ever seen revoked (a later document cannot un-revoke).
 */
export function trustEffectiveKeyset(state: TrustState): TrustKeyset {
  const revoked = new Set(state.keyset.revokedKeys);
  for (const kid of state.revokedKeys) if (state.keyset.keys.some(k => k.kid === kid)) revoked.add(kid);
  return { ...state.keyset, keys: state.keyset.keys.map(k => ({ ...k, purposes: [...k.purposes] })), revokedKeys: [...revoked] };
}

/** Root rotation statement signed by the old root (issuer side). */
export function trustRootRotationPayload(issuer: string, sequence: number, previous: TrustRoot, next: TrustRoot, issuedAt: number): TrustRootRotation {
  const p = parseTrustRoot(previous), n = parseTrustRoot(next);
  if (!p || !n || p.kid === n.kid || !platformInteger(sequence) || sequence < 1 || !platformInteger(issuedAt)) throw new TypeError('Invalid root rotation');
  return { schemaVersion: 1, issuer, sequence, previous: p, next: n, issuedAt };
}
