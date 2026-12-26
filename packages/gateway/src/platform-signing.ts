import { environmentSigningBytes, type EnvironmentPlan, type EnvironmentSigned } from '@dsh-mobile/protocol';
import { ENVIRONMENT_SETUP_PURPOSE, environmentSetupSigningBytes, type EnvironmentSetupDelivery, type EnvironmentSetupSigned } from '@dsh-mobile/protocol';
import { createPublicKey, sign, verify } from 'node:crypto';
import {
  BOT_PERSONAL_COMMAND_LIFETIME_MS, PLATFORM_CHALLENGE_LIFETIME_MS,
  botUpgradeIntentSigningBytes, parseBotUpgradeIntent, type BotUpgradeIntent, type SignedBotUpgradeIntent,
  botTaskSigningBytes, type BotTaskDirectory, type BotTaskLease, type BotTaskUnsigned,
  authorizeTrustKey, botCanonicalJson, botPersonalCommandSigningBytes, botSignedLifetime, botSigningBytes,
  parseBotSigned, parsePlatformSigned, platformCanonicalJson, platformSignedLifetime, platformSigningBytes, trustDomainOf,
  verifyPlatformSigned, skillSigningBytes, verifySkillDelivery, verifySkillRelease, type SkillDelivery, type SkillSigned, type SkillUnsigned,
  type BotLease, type BotLoginRevocation, type BotNodePolicySnapshot,
  type BotPersonalCommand, type BotPersonalSignedCommand, type BotSigned, type BotSignedPayloadMap, type BotUnsigned,
  type PlatformAudience, type PlatformPurpose, type PlatformSigned, type PlatformTimeRequest, type PlatformUnsigned, type PlatformVerify,
  type TrustBundle, type TrustDomain,
} from '@dsh-mobile/protocol';
import { requirePlatform, sha256 } from './platform-common.ts';
import type { PlatformStore } from './platform-store.ts';
import { SigningUnavailableError, TrustAuthority } from './trust-authority.ts';

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const timeContext = (now: number) => ({ now, lastTrustedNow: now, trusted: true });

export const verifyEd25519: PlatformVerify = (publicKey, message, signature) => {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, publicKey]), type: 'spki', format: 'der' });
  return verify(null, message, key, signature);
};

export function ed25519Fingerprint(publicKey: string): string {
  return sha256(Buffer.from(publicKey, 'base64url'));
}

/**
 * Signing facade used by the API/control/bot planes. Every object is signed by
 * the active leaf key of its domain; the operator key is only the trust root.
 */
export class PlatformSigning {
  readonly trust: TrustAuthority;
  private readonly store: PlatformStore;

  constructor(store: PlatformStore, rootPem: string | Buffer) {
    this.store = store;
    this.trust = new TrustAuthority(store, rootPem);
  }

  /** Root key id (also the kid of every keyset document). */
  get kid(): string { return this.trust.root.kid; }

  /** Create the genesis root and leaf keys if needed and execute one planner step. Throws if signing is impossible. */
  initialize(): TrustBundle {
    const result = this.trust.run('local:operator');
    if (result.status.planner.lastError) throw new SigningUnavailableError(
      result.status.planner.lastError.endsWith('root-unavailable') ? 'root-unavailable' : 'keystore');
    return this.trust.bundle();
  }

  bundle(): TrustBundle { return this.trust.bundle(); }

  /** Self-check against the document consumers currently hold: never hand out an object they would reject. */
  private selfCheck(kid: string, purpose: string, lifetime: { issuedAt: number; expiresAt: number }, now: number): void {
    const authorized = authorizeTrustKey(this.trust.currentKeyset(), kid, purpose, lifetime, timeContext(now));
    if (!authorized.ok) throw new SigningUnavailableError('no-active-key');
  }
  private domainOf(purpose: string): TrustDomain {
    const domain = trustDomainOf(purpose);
    requirePlatform(domain, 'request/invalid');
    return domain;
  }

  signTask(payload: BotTaskDirectory | BotTaskLease) {
    return this.store.transaction(now => {
      requirePlatform(payload.issuedAt === now);
      const body = 'leaseId' in payload
        ? { purpose: 'bot-task-lease', audience: { kind: 'host', hostId: payload.hostId }, payload } as const
        : { purpose: 'bot-task-directory', audience: { kind: 'node', nodeId: payload.nodeId }, payload } as const;
      const key = this.trust.signingKey('dsh', now, payload, body.purpose);
      this.selfCheck(key.kid, body.purpose, payload, now);
      const unsigned: BotTaskUnsigned = { ...body, schemaVersion: 1, issuer: this.store.issuer, kid: key.kid };
      return { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), key.privateKey).toString('base64url') };
    });
  }

  signEnvironment(payload: EnvironmentPlan): EnvironmentSigned {
    return this.store.transaction(now => {
      requirePlatform(payload.issuedAt === now);
      const purpose = 'host-environment-config';
      const key = this.trust.signingKey('dsh', now, payload, purpose);
      this.selfCheck(key.kid, purpose, payload, now);
      const unsigned = { schemaVersion: 1, issuer: this.store.issuer, kid: key.kid, purpose, payload } as const;
      return { ...unsigned, signature: sign(null, environmentSigningBytes(unsigned), key.privateKey).toString('base64url') };
    });
  }

  signEnvironmentSetup(payload: EnvironmentSetupDelivery): EnvironmentSetupSigned {
    return this.store.transaction(now => {
      requirePlatform(payload.issuedAt === now);
      const purpose = ENVIRONMENT_SETUP_PURPOSE;
      const key = this.trust.signingKey('dsh', now, payload, purpose);
      this.selfCheck(key.kid, purpose, payload, now);
      const unsigned = { schemaVersion: 1, issuer: this.store.issuer, kid: key.kid, purpose, payload } as const;
      return { ...unsigned, signature: sign(null, environmentSetupSigningBytes(unsigned), key.privateKey).toString('base64url') };
    });
  }

  signSkill(body: Omit<SkillUnsigned, 'issuer' | 'kid' | 'schemaVersion'>): SkillSigned {
    return this.store.transaction(now => {
      const lifetime = 'createdAt' in body.payload
        ? { issuedAt: body.payload.createdAt, expiresAt: body.payload.createdAt } : body.payload;
      requirePlatform(lifetime.issuedAt === now);
      const key = this.trust.signingKey(this.domainOf(body.purpose), now, lifetime, body.purpose);
      this.selfCheck(key.kid, body.purpose, lifetime, now);
      const unsigned = { ...body, schemaVersion: 1, issuer: this.store.issuer, kid: key.kid } as SkillUnsigned;
      return { ...unsigned, signature: sign(null, skillSigningBytes(unsigned), key.privateKey).toString('base64url') };
    });
  }

  private skillContext(now: number) {
    return { issuer: this.store.issuer, keyset: this.trust.currentKeyset(), time: timeContext(now), verify: verifyEd25519 };
  }

  skillRelease(signature: string, expected: SkillDelivery, now: number) {
    const signed: SkillSigned = JSON.parse(signature);
    const release = verifySkillRelease(signed, this.skillContext(now));
    requirePlatform(signed.purpose === 'skill-release' && release.ok && expected.action !== 'remove'
      && release.value.skillId === expected.skillId && release.value.releaseId === expected.releaseId
      && release.value.manifestDigest === expected.manifestDigest && release.value.bundleDigest === expected.bundleDigest
      && release.value.treeDigest === expected.treeDigest && release.value.bytes === expected.bytes, 'auth/invalid');
    return signed;
  }

  checkSkillDelivery(signature: string, expected: SkillDelivery, now: number) {
    const { target, grantEpoch, policyRevision } = expected;
    const result = verifySkillDelivery(JSON.parse(signature), { ...this.skillContext(now), target, grantEpoch, policyRevision });
    requirePlatform(result.ok, !result.ok && result.error === 'auth/expired' ? 'auth/expired' : 'auth/invalid');
    const { issuedAt, expiresAt } = result.value;
    requirePlatform(issuedAt <= now && now < expiresAt && expiresAt <= expected.expiresAt, 'auth/expired');
    requirePlatform(platformCanonicalJson(result.value) === platformCanonicalJson({ ...expected, issuedAt, expiresAt }), 'permission/denied');
  }

  verifyBusinessLease(value: unknown, hostId: string): PlatformSigned<'business-lease'> {
    return this.store.transaction(now => {
      const result = verifyPlatformSigned(value, { purpose: 'business-lease', issuer: this.store.issuer,
        audience: { kind: 'host', hostId }, keyset: this.trust.currentKeyset(), time: timeContext(now), verify: verifyEd25519 });
      requirePlatform(result.ok && result.value.purpose === 'business-lease',
        !result.ok && result.error === 'auth/expired' ? 'auth/expired' : 'auth/invalid');
      return result.value;
    });
  }

  time(request: PlatformTimeRequest): PlatformSigned {
    return this.store.transaction(now => this.issue({ schemaVersion: 1, purpose: 'platform-time', payload: {
      schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + PLATFORM_CHALLENGE_LIFETIME_MS,
    } }, request.audience));
  }

  /** Policies may last up to the protocol maximum; the active key always covers that. */
  hostPolicySigningDeadline(): number { return this.trust.signingDeadline('dsh'); }
  botPolicySigningDeadline(): number { return this.trust.signingDeadline('bot'); }

  cachedDelivery(purpose: 'host-policy' | 'login-revocation' | 'session-share-receipt', stableId: string): PlatformSigned | null {
    const row = this.store.db.prepare('SELECT envelope FROM platform_signed_delivery WHERE purpose=? AND object_id=?').get(purpose, stableId);
    if (!row) return null;
    const parsed = parsePlatformSigned(JSON.parse(String(row.envelope)));
    requirePlatform(parsed?.purpose === purpose, 'trust/key-conflict');
    return parsed;
  }

  issue<T extends Exclude<PlatformPurpose, 'app-proof' | 'host-proof'>>(body: Pick<PlatformSigned<T>, 'schemaVersion' | 'purpose' | 'payload'>,
    audience: PlatformAudience, stableId?: string): PlatformSigned<T> {
    return this.store.transaction(now => {
      if (stableId !== undefined) {
        const cached = this.store.db.prepare('SELECT envelope FROM platform_signed_delivery WHERE purpose=? AND object_id=?')
          .get(body.purpose, stableId);
        if (cached) {
          const envelope = parsePlatformSigned(JSON.parse(String(cached.envelope)));
          requirePlatform(envelope?.purpose === body.purpose && platformCanonicalJson(envelope.payload) === platformCanonicalJson(body.payload)
            && platformCanonicalJson(envelope.audience) === platformCanonicalJson(audience), 'trust/key-conflict');
          return envelope as PlatformSigned<T>;
        }
      }
      const probe = { ...body, issuer: this.store.issuer, kid: '-', audience, signature: '' } as PlatformSigned;
      const lifetime = platformSignedLifetime(probe);
      requirePlatform(lifetime.issuedAt <= now && now < lifetime.expiresAt, 'request/invalid');
      const key = this.trust.signingKey(this.domainOf(body.purpose), now, lifetime, body.purpose, body.purpose === 'login-revocation');
      this.selfCheck(key.kid, body.purpose, lifetime, now);
      const unsigned = { ...body, issuer: this.store.issuer, kid: key.kid, audience } as PlatformUnsigned;
      const signature = sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url');
      const envelope = parsePlatformSigned({ ...unsigned, signature });
      requirePlatform(envelope, 'request/invalid');
      if (stableId !== undefined) this.store.db.prepare('INSERT INTO platform_signed_delivery VALUES (?,?,?)')
        .run(body.purpose, stableId, platformCanonicalJson(envelope));
      requirePlatform(envelope.purpose === body.purpose, 'request/invalid');
      return envelope as PlatformSigned<T>;
    });
  }

  // ---------------------------------------------------------------------------
  // Bot objects: same trust document, bot-domain leaf keys
  // ---------------------------------------------------------------------------

  cachedBotDelivery<T extends 'bot-policy' | 'bot-login-revocation'>(purpose: T, stableId: string): BotSigned<T> | null {
    const row = this.store.db.prepare('SELECT envelope FROM platform_bot_signed_delivery WHERE purpose=? AND object_id=?')
      .get(purpose, stableId);
    if (!row) return null;
    const parsed = parseBotSigned(JSON.parse(String(row.envelope)));
    requirePlatform(parsed?.purpose === purpose, 'trust/key-conflict');
    return parsed as BotSigned<T>;
  }

  private issueBot<T extends 'bot-lease' | 'bot-policy' | 'bot-login-revocation'>(
    purpose: T,
    payload: BotSignedPayloadMap[T],
    nodeId: string,
    stableId?: string,
  ): BotSigned<T> {
    return this.store.transaction(now => {
      const audience = { kind: 'bot-node' as const, nodeId };
      if (stableId !== undefined) {
        const cached = this.store.db.prepare('SELECT envelope FROM platform_bot_signed_delivery WHERE purpose=? AND object_id=?')
          .get(purpose, stableId);
        if (cached) {
          const envelope = parseBotSigned(JSON.parse(String(cached.envelope)));
          requirePlatform(envelope?.purpose === purpose && botCanonicalJson(envelope.payload) === botCanonicalJson(payload)
            && botCanonicalJson(envelope.audience) === botCanonicalJson(audience), 'trust/key-conflict');
          return envelope as BotSigned<T>;
        }
      }
      const lifetime = botSignedLifetime({ schemaVersion: 1, purpose, issuer: this.store.issuer, audience, kid: '-', payload, signature: '' } as BotSigned);
      requirePlatform(lifetime.issuedAt <= now && now < lifetime.expiresAt, 'request/invalid');
      const key = this.trust.signingKey('bot', now, lifetime, purpose, purpose === 'bot-login-revocation');
      this.selfCheck(key.kid, purpose, lifetime, now);
      const unsigned = { schemaVersion: 1 as const, purpose, issuer: this.store.issuer, audience, kid: key.kid, payload } as BotUnsigned<T>;
      const signature = sign(null, botSigningBytes(unsigned), key.privateKey).toString('base64url');
      const envelope = parseBotSigned({ ...unsigned, signature });
      requirePlatform(envelope && envelope.purpose === purpose, 'request/invalid');
      if (stableId !== undefined) {
        this.store.db.prepare('INSERT INTO platform_bot_signed_delivery VALUES (?,?,?)')
          .run(purpose, stableId, botCanonicalJson(envelope));
      }
      return envelope as BotSigned<T>;
    });
  }

  signBotPersonalCommand(command: Omit<BotPersonalCommand, 'issuedAt' | 'expiresAt' | 'platformId'>, now: number): BotPersonalSignedCommand {
    return this.store.transaction(() => {
      const expiresAt = now + BOT_PERSONAL_COMMAND_LIFETIME_MS;
      const key = this.trust.signingKey('bot', now, { issuedAt: now, expiresAt }, 'bot-personal-command');
      const payload = { ...command, platformId: this.store.issuer, issuedAt: now, expiresAt };
      this.selfCheck(key.kid, 'bot-personal-command', payload, now);
      const signature = sign(null, botPersonalCommandSigningBytes(payload), key.privateKey).toString('base64url');
      return { payload, keyId: key.kid, signature };
    });
  }

  signBotUpgradeIntent(input: BotUpgradeIntent): SignedBotUpgradeIntent {
    return this.store.transaction(now => {
      const payload = parseBotUpgradeIntent(input);
      requirePlatform(payload && payload.issuedAt === now, 'request/invalid');
      const purpose = 'bot-upgrade-intent';
      const key = this.trust.signingKey('bot', now, payload, purpose);
      this.selfCheck(key.kid, purpose, payload, now);
      const unsigned = { schemaVersion: 1, issuer: this.store.issuer, kid: key.kid, purpose, payload } as const;
      return { ...unsigned, signature: sign(null, botUpgradeIntentSigningBytes(unsigned), key.privateKey).toString('base64url') };
    });
  }

  signBotLease(lease: BotLease): BotSigned<'bot-lease'> {
    return this.issueBot('bot-lease', lease, lease.nodeId);
  }

  signBotPolicy(snapshot: BotNodePolicySnapshot, stableId?: string): BotSigned<'bot-policy'> {
    return this.issueBot('bot-policy', snapshot, snapshot.nodeId, stableId);
  }

  signBotLoginRevocation(revocation: BotLoginRevocation, stableId?: string): BotSigned<'bot-login-revocation'> {
    return this.issueBot('bot-login-revocation', revocation, revocation.nodeId, stableId);
  }
}
