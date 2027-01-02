import { platformDataSnapshot } from './platform-data.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { isPlatformBase64url, platformExact } from './platform.ts';
import { bool, literal, positiveInt } from './bot-fields.ts';
import { trustSha256Hex } from './trust-keys.ts';
import { utf8 } from './util.ts';
import { isPersonalId, isPersonalKey, isPersonalKind, isPersonalName, isPersonalResourceId, personalHash,
  PERSONAL_PATH, type PersonalIdentity, type PersonalInvite, type PersonalKind } from './personal-access.ts';

export const PERSONAL_ERRORS = [
  'pair/expired', 'pair/busy', 'pair/invalid', 'pair/denied', 'pair/cancelled', 'auth/invalid',
  'auth/binding-revoked', 'auth/expired', 'protocol/incompatible', 'protocol/bad-frame', 'protocol/args-invalid',
  'permission/denied', 'capability/unavailable', 'storage/unavailable', 'operation/conflict', 'operation/unknown',
  'file/conflict', 'turn/model-not-allowed', 'quota/exceeded', 'rate/limited', 'authority/unavailable',
  'terminal/unavailable', 'terminal/limit-reached', 'terminal/control-unavailable',
] as const;
export type PersonalErrorCode = typeof PERSONAL_ERRORS[number];
export const isPersonalError = (v: unknown): v is PersonalErrorCode => (PERSONAL_ERRORS as readonly unknown[]).includes(v);
export type PersonalDecision = 'allow' | 'deny';
export interface PersonalPairOpen {
  t: 'pair/open'; v: 1; kind: PersonalKind; targetId: string; inviteId: string; secret: string;
  deviceKey: string; deviceName: string; phoneNonce: string;
}
export interface PersonalPairChallenge {
  t: 'pair/challenge'; bindingId: string; targetNonce: string; bootId: string; scopeHash: string; expiresAt: number; proof: string;
}
export interface PersonalPairAccepted { t: 'pair/accepted'; bindingId: string; grantRev: number; scopeHash: string; proof: string }
export interface PersonalConnectOpen {
  t: 'connect/open'; v: 1; kind: PersonalKind; targetId: string; bindingId: string; phoneNonce: string; caps: string[];
}
export interface PersonalConnectChallenge {
  t: 'connect/challenge'; bootId: string; connectionId: string; targetNonce: string; grantRev: number; caps: string[]; proof: string;
}
export type PersonalContext = {
  targetId: string; ownerRef: string; limits: { maxFrameBytes: number }; validUntil?: number;
} & ({ kind: 'workbench'; workspaceIds: string[] } | {
  kind: 'bot'; botId: string; definitionRev: number; policyRev: number; activeThreadId: string;
  features: { threadsSummary: boolean; turnStatus: boolean; recentHistory: boolean; modelOptions: boolean };
});
export interface PersonalConnectAccepted {
  t: 'connect/accepted'; connectionId: string; grantRev: number; caps: string[]; scopeHash: string; context: PersonalContext; proof: string;
}
export type PersonalHandshake = PersonalPairOpen | PersonalPairChallenge | PersonalPairAccepted
  | { t: 'pair/confirm'; bindingId: string; decision: PersonalDecision; proof: string }
  | PersonalConnectOpen | PersonalConnectChallenge | PersonalConnectAccepted
  | { t: 'connect/prove'; connectionId: string; proof: string }
  | { t: 'pair/rejected' | 'connect/rejected'; code: PersonalErrorCode }
  | { t: 'connect/rejected'; code: 'auth/binding-revoked'; revokedProof: string };

const proof = (v: unknown) => isPlatformBase64url(v, 64);
const caps = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 64 && new Set(v).size === v.length
  && v.every(c => typeof c === 'string' && /^[a-z][a-z0-9/-]{0,95}$/.test(c));
const common = { v: literal(1), kind: isPersonalKind, targetId: isPersonalId, phoneNonce: isPersonalKey };
const nonce = { targetNonce: isPersonalKey, bootId: isPersonalId, proof };
const binding = { bindingId: isPersonalId };
const connection = { connectionId: isPersonalId, grantRev: positiveInt, caps };
function context(value: unknown): boolean {
  const ctx = value as PersonalContext;
  const fields = { targetId: isPersonalId, ownerRef: isPersonalId,
    limits: (v: unknown) => platformExact(v, { maxFrameBytes: n => positiveInt(n) && n >= 1024 && n <= 1_048_576 }),
    ...(Object.hasOwn(ctx, 'validUntil') ? { validUntil: positiveInt } : {}) };
  return ctx.kind === 'workbench'
    ? platformExact(ctx, { ...fields, kind: literal('workbench'), workspaceIds: ids => Array.isArray(ids)
      && ids.length <= 256 && new Set(ids).size === ids.length && ids.every(isPersonalResourceId) })
    : platformExact(ctx, { ...fields, kind: literal('bot'), botId: isPersonalResourceId, activeThreadId: isPersonalResourceId,
      definitionRev: positiveInt, policyRev: positiveInt, features: v => platformExact(v, {
        threadsSummary: bool, turnStatus: bool, recentHistory: bool, modelOptions: bool,
      }) });
}

/** Shape only. A peer is untrusted until the expected stage, transcript, key and effective grant all match. */
export function parsePersonalHandshake(value: unknown): PersonalHandshake | null {
  try {
    const frame = platformDataSnapshot(value) as PersonalHandshake;
    const exact = (fields: Record<string, (v: unknown) => boolean>) =>
      platformExact(frame, { t: literal(frame.t), ...fields }) ? frame : null;
    switch (frame.t) {
      case 'pair/open': return exact({ ...common, inviteId: isPersonalId, secret: isPersonalKey, deviceKey: isPersonalKey, deviceName: isPersonalName });
      case 'pair/challenge': return exact({ ...binding, ...nonce, scopeHash: isPersonalKey, expiresAt: positiveInt });
      case 'pair/confirm': return exact({ ...binding, decision: v => v === 'allow' || v === 'deny', proof });
      case 'pair/accepted': return exact({ ...binding, grantRev: literal(1), scopeHash: isPersonalKey, proof });
      case 'connect/open': return exact({ ...common, ...binding, caps });
      case 'connect/challenge': return exact({ ...nonce, ...connection });
      case 'connect/prove': return exact({ connectionId: isPersonalId, proof });
      case 'connect/accepted': return exact({ ...connection, context, scopeHash: isPersonalKey, proof });
      case 'pair/rejected': return exact({ code: isPersonalError });
      case 'connect/rejected': return Object.hasOwn(frame, 'revokedProof')
        ? exact({ code: literal('auth/binding-revoked'), revokedProof: proof }) : exact({ code: isPersonalError });
      default: return null;
    }
  } catch { return null; }
}

export function personalPairTranscript(invite: PersonalInvite, open: PersonalPairOpen, challenge: Omit<PersonalPairChallenge, 'proof'>) {
  if (open.targetId !== invite.targetId || open.kind !== invite.kind || open.inviteId !== invite.inviteId
    || open.secret !== invite.secret || challenge.scopeHash !== invite.scopeHash || challenge.expiresAt !== invite.expiresAt) {
    throw new TypeError('pair/invalid');
  }
  return { flow: 'pair' as const, v: 1, path: PERSONAL_PATH.pair, kind: invite.kind, targetId: invite.targetId,
    signKey: invite.signKey, pin: invite.pin, name: invite.name, inviteHash: personalHash(invite), inviteId: invite.inviteId,
    deviceKey: open.deviceKey, deviceName: open.deviceName, phoneNonce: open.phoneNonce, targetNonce: challenge.targetNonce,
    bootId: challenge.bootId, bindingId: challenge.bindingId, scopeHash: challenge.scopeHash, expiresAt: challenge.expiresAt };
}

export function personalConnectTranscript(identity: PersonalIdentity, deviceKey: string, open: PersonalConnectOpen,
  challenge: Omit<PersonalConnectChallenge, 'proof'>) {
  if (open.kind !== identity.kind || open.targetId !== identity.targetId || challenge.caps.some(c => !open.caps.includes(c))) {
    throw new TypeError('auth/invalid');
  }
  return { flow: 'connect' as const, v: 1, path: PERSONAL_PATH[identity.kind], kind: identity.kind, targetId: identity.targetId,
    signKey: identity.signKey, pin: identity.pin, deviceKey, bindingId: open.bindingId, phoneNonce: open.phoneNonce,
    targetNonce: challenge.targetNonce, bootId: challenge.bootId, connectionId: challenge.connectionId,
    grantRev: challenge.grantRev, requested: open.caps, caps: challenge.caps };
}

type Transcript = ReturnType<typeof personalPairTranscript> | ReturnType<typeof personalConnectTranscript>;
type Decision = { targetProof: string; decision: PersonalDecision };
type Acceptance = { deviceProof: string; result: Omit<PersonalPairAccepted, 'proof'> | Omit<PersonalConnectAccepted, 'proof'> };
/** UTF-8 domain + LF + canonical JSON. Each successive proof includes both earlier signed messages. */
export function personalProofText(transcript: Transcript, decision?: Decision, acceptance?: Acceptance): string {
  if (acceptance && (!decision || decision.decision !== 'allow' || acceptance.result.t !== `${transcript.flow}/accepted`)) {
    throw new TypeError('auth/invalid');
  }
  const role = acceptance ? 'accepted' : decision ? 'device' : 'target';
  return `cetus/personal/v1/${transcript.flow}/${role}\n` + platformCanonicalJson({ transcript, ...decision, ...acceptance });
}

export function personalShortCode(transcript: ReturnType<typeof personalPairTranscript>): string {
  const hex = trustSha256Hex(utf8(personalProofText(transcript)));
  return (parseInt(hex.slice(0, 8), 16) % 1_000_000).toString().padStart(6, '0');
}

/** Only a committed tombstone is eligible. A socket close or an ordinary rejection never authorizes deletion. */
export function personalRevocationText(identity: PersonalIdentity, bindingId: string, phoneNonce: string) {
  const { kind, pin, signKey, targetId } = identity;
  if (!isPersonalId(bindingId) || !isPersonalKey(phoneNonce)) throw new TypeError('auth/invalid');
  return 'cetus/personal/v1/revoked\n' + platformCanonicalJson({ bindingId, kind, phoneNonce, pin, signKey, targetId });
}
