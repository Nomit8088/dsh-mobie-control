import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import {
  BOT_KEYSET_UPGRADE_REQUIRED_CODE,
  PLATFORM_KEYSET_LIFETIME_MS, PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_REPLAY_RETENTION_MS,
  BOT_PERSONAL_COMMAND_LIFETIME_MS,
  bootstrapBotTrust, bootstrapPlatformTrust, botCanonicalJson, botPersonalCommandSigningBytes, botSignedLifetime, botSigningBytes,
  canIssueBotLease, canIssuePlatformLease, parseBotKeyset, parseBotSigned, parseBotTrustState,
  parsePlatformKeyset, parsePlatformSigned, parsePlatformTrustState, platformCanonicalJson,
  platformSignedLifetime, platformSigningBytes, recordBotSignedLifetime, recordPlatformSignedLifetime,
  rotateBotKeyset, rotatePlatformKeyset, verifyPlatformSigned,
  type BotKeyset, type BotLease, type BotLoginRevocation, type BotNodePolicySnapshot,
  type BotPersonalCommand, type BotPersonalSignedCommand, type BotSigned, type BotSignedPayloadMap, type BotTrustState, type BotUnsigned,
  type PlatformAudience, type PlatformKeyset, type PlatformPurpose, type PlatformSigned,
  type PlatformTimeRequest, type PlatformTrustState, type PlatformUnsigned, type PlatformVerify,
} from '@dsh-mobile/protocol';
import { requirePlatform, sha256 } from './platform-common.ts';
import type { PlatformStore } from './platform-store.ts';

const requiredSignaturePurposes = ['business-lease', 'host-policy', 'login-revocation', 'keyset', 'platform-time'] as const;
const signaturePurposes = [...requiredSignaturePurposes, 'session-share-receipt'] as const;
const botSignaturePurposes = ['bot-lease', 'bot-policy', 'bot-login-revocation', 'bot-keyset'] as const;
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

export class PlatformSigning {
  readonly kid: string;
  readonly publicKey: string;
  private readonly privateKey: KeyObject;

  private readonly store: PlatformStore;

  constructor(store: PlatformStore, pem: string | Buffer) {
    this.store = store;
    this.privateKey = createPrivateKey(pem);
    requirePlatform(this.privateKey.asymmetricKeyType === 'ed25519', 'trust/key-conflict');
    const publicDer = createPublicKey(this.privateKey).export({ format: 'der', type: 'spki' });
    requirePlatform(publicDer.length === SPKI_ED25519.length + 32 && publicDer.subarray(0, SPKI_ED25519.length).equals(SPKI_ED25519), 'trust/key-conflict');
    this.publicKey = publicDer.subarray(SPKI_ED25519.length).toString('base64url');
    this.kid = ed25519Fingerprint(this.publicKey);
  }

  private signed(unsigned: PlatformUnsigned): PlatformSigned {
    const signature = sign(null, platformSigningBytes(unsigned), this.privateKey).toString('base64url');
    const envelope = parsePlatformSigned({ ...unsigned, signature });
    requirePlatform(envelope, 'authority/unavailable');
    return envelope;
  }

  private getTrust(): { state: PlatformTrustState; envelope: PlatformSigned<'keyset'> } {
    const row = this.store.db.prepare('SELECT state,envelope FROM platform_trust WHERE singleton=1').get();
    requirePlatform(row, 'authority/unavailable');
    const state = parsePlatformTrustState(JSON.parse(String(row.state)));
    const envelope = parsePlatformSigned(JSON.parse(String(row.envelope)));
    requirePlatform(state?.keyset.issuer === this.store.issuer && envelope?.purpose === 'keyset'
      && platformCanonicalJson(state.keyset) === platformCanonicalJson(envelope.payload), 'trust/key-conflict');
    return { state, envelope };
  }

  private persistKeyset(state: PlatformTrustState, envelope: PlatformSigned<'keyset'>): void {
    this.store.db.prepare('INSERT INTO platform_keysets VALUES (?,?)')
      .run(state.keyset.version, platformCanonicalJson(envelope));
    this.store.db.prepare(`INSERT INTO platform_trust VALUES (1,?,?)
      ON CONFLICT(singleton) DO UPDATE SET state=excluded.state,envelope=excluded.envelope`)
      .run(platformCanonicalJson(state), platformCanonicalJson(envelope));
  }

  private keysetEnvelope(keyset: PlatformKeyset): PlatformSigned<'keyset'> {
    const envelope = this.signed({ schemaVersion: 1, purpose: 'keyset', issuer: this.store.issuer,
      audience: { kind: 'platform', platformId: this.store.issuer }, kid: this.kid, payload: keyset });
    requirePlatform(envelope.purpose === 'keyset', 'authority/unavailable');
    return envelope;
  }

  initialize(): PlatformSigned<'keyset'> {
    return this.store.transaction(now => {
      const existing = this.store.db.prepare('SELECT 1 FROM platform_trust LIMIT 1').get();
      if (existing) {
        const { state, envelope } = this.getTrust();
        const key = state.keyset.keys.find(key => key.kid === this.kid && key.publicKey === this.publicKey);
        requirePlatform(key, 'trust/key-conflict');
        return envelope;
      }
      const expiresAt = now + PLATFORM_KEYSET_LIFETIME_MS;
      const keyset: PlatformKeyset = { schemaVersion: 1, issuer: this.store.issuer, version: 1, issuedAt: now, expiresAt,
        keys: [{ kid: this.kid, publicKey: this.publicKey, notBefore: now, algorithm: 'Ed25519', expiresAt: now + 30 * 86_400_000,
          purposes: [...signaturePurposes] }] };
      const envelope = this.keysetEnvelope(keyset);
      const state = bootstrapPlatformTrust(keyset);
      requirePlatform(state, 'authority/unavailable');
      this.persistKeyset(state, envelope);
      this.store.audit(now, 'keyset.initialized', 'local:operator', this.kid);
      return envelope;
    });
  }

  /** Local operator publishes a complete next set. The currently configured old key authorizes the transition. */
  publish(candidate: unknown): PlatformSigned<'keyset'> {
    const next = parsePlatformKeyset(candidate);
    requirePlatform(next);
    return this.store.transaction(now => {
      const { state, envelope: current } = this.getTrust();
      if (next.version === state.keyset.version) {
        requirePlatform(platformCanonicalJson(next) === platformCanonicalJson(state.keyset), 'trust/key-conflict');
        return current;
      }
      requirePlatform(next.issuer === this.store.issuer && next.version === state.keyset.version + 1
        && next.issuedAt <= now && next.expiresAt > now, 'trust/key-conflict');
      // Rotation must preserve the coverage reserved for a future logout of a live lease.
      // The signature high-water only includes objects that already exist.
      const leaseMaximum = this.store.db.prepare(`SELECT max(expires_at) AS expires_at
        FROM platform_control_lease_max WHERE expires_at>?`).get(now)?.expires_at;
      if (typeof leaseMaximum === 'number') {
        const reservedUntil = leaseMaximum + PLATFORM_REPLAY_RETENTION_MS;
        requirePlatform(Number.isSafeInteger(reservedUntil) && next.expiresAt >= reservedUntil, 'trust/key-conflict');
      }
      for (const key of next.keys) {
        requirePlatform(key.kid === ed25519Fingerprint(key.publicKey) && key.purposes.every(p => signaturePurposes.some(allowed => p === allowed)), 'trust/key-conflict');
        const wasPublished = state.keyHistory.some(old => old.kid === key.kid);
        if (wasPublished) {
          requirePlatform(state.keyset.keys.some(old => old.kid === key.kid), 'trust/key-conflict');
        } else {
          // Do not let a backdated publication skip the real pre-distribution window.
          requirePlatform(key.notBefore >= now + 86_400_000, 'trust/key-conflict');
        }
      }
      const envelope = this.keysetEnvelope(next);
      const rotated = rotatePlatformKeyset(state, envelope, { issuer: this.store.issuer,
        audience: { kind: 'platform', platformId: this.store.issuer }, time: timeContext(now), verify: verifyEd25519 });
      requirePlatform(rotated.ok, rotated.ok ? 'authority/unavailable' : rotated.error);
      this.persistKeyset(rotated.value, envelope);
      this.store.audit(now, 'keyset.published', 'local:operator', this.kid, String(next.version));
      return envelope;
    });
  }

  assertActive(): void {
    this.store.transaction(now => {
      const { state } = this.getTrust();
      const key = state.keyset.keys.find(candidate => candidate.kid === this.kid && candidate.publicKey === this.publicKey);
      requirePlatform(key && key.notBefore <= now && now < key.expiresAt && state.keyset.issuedAt <= now && now < state.keyset.expiresAt
        && requiredSignaturePurposes.every(purpose => key.purposes.includes(purpose)), 'authority/unavailable');
    });
  }

  verifyBusinessLease(value: unknown, hostId: string): PlatformSigned<'business-lease'> {
    return this.store.transaction(now => {
      const { state } = this.getTrust();
      const result = verifyPlatformSigned(value, { purpose: 'business-lease', issuer: this.store.issuer,
        audience: { kind: 'host', hostId }, keyset: state.keyset, time: timeContext(now), verify: verifyEd25519 });
      requirePlatform(result.ok && result.value.purpose === 'business-lease',
        !result.ok && result.error === 'auth/expired' ? 'auth/expired' : 'auth/invalid');
      return result.value;
    });
  }

  keyset(afterVersion?: number): { latestVersion: number; keyset: PlatformSigned<'keyset'> } {
    return this.store.transaction(now => {
      const { state, envelope } = this.getTrust();
      requirePlatform(state.keyset.expiresAt > now, 'authority/unavailable');
      requirePlatform(afterVersion === undefined || afterVersion <= state.keyset.version, 'trust/rollback');
      if (afterVersion === undefined || afterVersion === state.keyset.version) return { latestVersion: state.keyset.version, keyset: envelope };
      const row = this.store.db.prepare('SELECT envelope FROM platform_keysets WHERE version=?').get(afterVersion + 1);
      const next = row ? parsePlatformSigned(JSON.parse(String(row.envelope))) : null;
      requirePlatform(next?.purpose === 'keyset' && next.payload.expiresAt > now, 'authority/unavailable');
      return { latestVersion: state.keyset.version, keyset: next };
    });
  }

  time(request: PlatformTimeRequest): PlatformSigned {
    return this.store.transaction(now => this.issue({ schemaVersion: 1, purpose: 'platform-time', payload: {
      schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + PLATFORM_CHALLENGE_LIFETIME_MS,
    } }, request.audience));
  }

  hostPolicySigningDeadline(): number {
    const { state } = this.getTrust();
    const key = state.keyset.keys.find(candidate => candidate.kid === this.kid && candidate.publicKey === this.publicKey);
    requirePlatform(key && key.purposes.includes('host-policy'), 'authority/unavailable');
    return Math.min(state.keyset.expiresAt, key.expiresAt);
  }

  cachedDelivery(purpose: 'host-policy' | 'login-revocation' | 'session-share-receipt', stableId: string): PlatformSigned | null {
    const row = this.store.db.prepare('SELECT envelope FROM platform_signed_delivery WHERE purpose=? AND object_id=?').get(purpose, stableId);
    if (!row) return null;
    const parsed = parsePlatformSigned(JSON.parse(String(row.envelope)));
    requirePlatform(parsed?.purpose === purpose, 'trust/key-conflict');
    return parsed;
  }

  issue<T extends Exclude<PlatformPurpose, 'keyset' | 'app-proof' | 'host-proof'>>(body: Pick<PlatformSigned<T>, 'schemaVersion' | 'purpose' | 'payload'>,
    audience: PlatformAudience, stableId?: string): PlatformSigned {
    return this.store.transaction(now => {
      const { state } = this.getTrust();
      const unsigned = { ...body, issuer: this.store.issuer, kid: this.kid, audience } as PlatformUnsigned;
      if (stableId !== undefined) {
        const cached = this.store.db.prepare('SELECT envelope FROM platform_signed_delivery WHERE purpose=? AND object_id=?')
          .get(body.purpose, stableId);
        if (cached) {
          const envelope = parsePlatformSigned(JSON.parse(String(cached.envelope)));
          requirePlatform(envelope?.purpose === body.purpose && platformCanonicalJson(envelope.payload) === platformCanonicalJson(body.payload)
            && platformCanonicalJson(envelope.audience) === platformCanonicalJson(audience), 'trust/key-conflict');
          return envelope;
        }
      }
      const key = state.keyset.keys.find(candidate => candidate.kid === this.kid && candidate.publicKey === this.publicKey);
      requirePlatform(key && key.purposes.includes(body.purpose) && state.keyset.issuedAt <= now, 'authority/unavailable');
      const lifetime = platformSignedLifetime({ ...unsigned, signature: '' } as PlatformSigned);
      requirePlatform(key.notBefore <= lifetime.issuedAt && lifetime.issuedAt <= now && now < lifetime.expiresAt
        && key.expiresAt >= lifetime.expiresAt && state.keyset.expiresAt >= lifetime.expiresAt, 'authority/unavailable');
      if (body.purpose === 'business-lease') {
        const safetyEnd = lifetime.expiresAt + PLATFORM_REPLAY_RETENTION_MS;
        requirePlatform(canIssuePlatformLease(key, state.keyset, lifetime.issuedAt) && Number.isSafeInteger(safetyEnd)
          && key.expiresAt >= safetyEnd && state.keyset.expiresAt >= safetyEnd
          && key.purposes.includes('login-revocation'), 'authority/unavailable');
      }
      const envelope = this.signed(unsigned);
      const recorded = recordPlatformSignedLifetime(state, envelope);
      requirePlatform(recorded, 'trust/key-conflict');
      this.store.db.prepare('UPDATE platform_trust SET state=? WHERE singleton=1').run(platformCanonicalJson(recorded));
      if (stableId !== undefined) this.store.db.prepare('INSERT INTO platform_signed_delivery VALUES (?,?,?)')
        .run(body.purpose, stableId, platformCanonicalJson(envelope));
      return envelope;
    });
  }

  // ---------------------------------------------------------------------------
  // Standalone Bot keyset management & signing (isolated from DSH PlatformKeyset)
  // ---------------------------------------------------------------------------

  hasBotKeyset(): boolean {
    return this.store.db.prepare('SELECT 1 FROM platform_bot_trust WHERE singleton=1').get() !== undefined;
  }

  private signedBot<P extends 'bot-lease' | 'bot-policy' | 'bot-login-revocation' | 'bot-keyset'>(
    unsigned: BotUnsigned<P>,
  ): BotSigned<P> {
    const signature = sign(null, botSigningBytes(unsigned), this.privateKey).toString('base64url');
    const envelope = parseBotSigned({ ...unsigned, signature });
    requirePlatform(envelope && envelope.purpose === unsigned.purpose, 'authority/unavailable');
    return envelope as BotSigned<P>;
  }

  private getBotTrust(): { state: BotTrustState; envelope: BotSigned<'bot-keyset'> } {
    const row = this.store.db.prepare('SELECT state,envelope FROM platform_bot_trust WHERE singleton=1').get();
    requirePlatform(row, BOT_KEYSET_UPGRADE_REQUIRED_CODE);
    const state = parseBotTrustState(JSON.parse(String(row.state)));
    const envelope = parseBotSigned(JSON.parse(String(row.envelope)));
    requirePlatform(state?.keyset.issuer === this.store.issuer && envelope?.purpose === 'bot-keyset'
      && botCanonicalJson(state.keyset) === botCanonicalJson(envelope.payload), 'trust/key-conflict');
    return { state, envelope };
  }

  private persistBotKeyset(state: BotTrustState, envelope: BotSigned<'bot-keyset'>): void {
    this.store.db.prepare('INSERT INTO platform_bot_keysets VALUES (?,?)')
      .run(state.keyset.version, botCanonicalJson(envelope));
    this.store.db.prepare(`INSERT INTO platform_bot_trust VALUES (1,?,?)
      ON CONFLICT(singleton) DO UPDATE SET state=excluded.state,envelope=excluded.envelope`)
      .run(botCanonicalJson(state), botCanonicalJson(envelope));
  }

  private botKeysetEnvelope(keyset: BotKeyset): BotSigned<'bot-keyset'> {
    return this.signedBot<'bot-keyset'>({
      schemaVersion: 1,
      purpose: 'bot-keyset',
      issuer: this.store.issuer,
      audience: { kind: 'platform', platformId: this.store.issuer },
      kid: this.kid,
      payload: keyset,
    });
  }

  initializeBotKeyset(options: { recordAudit?: boolean } = {}): BotSigned<'bot-keyset'> {
    return this.store.transaction(now => {
      const existing = this.store.db.prepare('SELECT 1 FROM platform_bot_trust LIMIT 1').get();
      if (existing) {
        const { state, envelope } = this.getBotTrust();
        const key = state.keyset.keys.find(key => key.kid === this.kid && key.publicKey === this.publicKey);
        requirePlatform(key, 'trust/key-conflict');
        return envelope;
      }
      const expiresAt = now + PLATFORM_KEYSET_LIFETIME_MS;
      const keyset: BotKeyset = {
        schemaVersion: 1,
        issuer: this.store.issuer,
        version: 1,
        issuedAt: now,
        expiresAt,
        keys: [{
          kid: this.kid,
          publicKey: this.publicKey,
          algorithm: 'Ed25519',
          notBefore: now,
          expiresAt: now + 30 * 86_400_000,
          purposes: [...botSignaturePurposes],
        }],
      };
      const envelope = this.botKeysetEnvelope(keyset);
      const state = bootstrapBotTrust(keyset);
      requirePlatform(state, 'authority/unavailable');
      this.persistBotKeyset(state, envelope);
      if (options.recordAudit !== false) {
        this.store.audit(now, 'bot-keyset.initialized', 'local:operator', this.kid);
      }
      return envelope;
    });
  }

  publishBotKeyset(candidate: unknown): BotSigned<'bot-keyset'> {
    const next = parseBotKeyset(candidate);
    requirePlatform(next);
    return this.store.transaction(now => {
      const { state, envelope: current } = this.getBotTrust();
      if (next.version === state.keyset.version) {
        requirePlatform(botCanonicalJson(next) === botCanonicalJson(state.keyset), 'trust/key-conflict');
        return current;
      }
      requirePlatform(next.issuer === this.store.issuer && next.version === state.keyset.version + 1
        && next.issuedAt <= now && next.expiresAt > now, 'trust/key-conflict');
      const leaseMaximum = this.store.db.prepare(`SELECT max(expires_at) AS expires_at
        FROM platform_bot_lease_max WHERE expires_at>?`).get(now)?.expires_at;
      if (typeof leaseMaximum === 'number') {
        const reservedUntil = leaseMaximum + PLATFORM_REPLAY_RETENTION_MS;
        requirePlatform(Number.isSafeInteger(reservedUntil) && next.expiresAt >= reservedUntil, 'trust/key-conflict');
      }
      for (const key of next.keys) {
        requirePlatform(key.kid === ed25519Fingerprint(key.publicKey)
          && key.purposes.every(p => botSignaturePurposes.some(allowed => p === allowed)), 'trust/key-conflict');
        const wasPublished = state.keyHistory.some(old => old.kid === key.kid);
        if (wasPublished) {
          requirePlatform(state.keyset.keys.some(old => old.kid === key.kid), 'trust/key-conflict');
        } else {
          requirePlatform(key.notBefore >= now + 86_400_000, 'trust/key-conflict');
        }
      }
      const envelope = this.botKeysetEnvelope(next);
      const rotated = rotateBotKeyset(state, envelope, {
        issuer: this.store.issuer,
        audience: { kind: 'platform', platformId: this.store.issuer },
        time: timeContext(now),
        verify: verifyEd25519,
      });
      requirePlatform(rotated.ok, 'trust/key-conflict');
      this.persistBotKeyset(rotated.value, envelope);
      this.store.audit(now, 'bot-keyset.published', 'local:operator', this.kid, String(next.version));
      return envelope;
    });
  }

  botKeyset(afterVersion?: number): { latestVersion: number; keyset: BotSigned<'bot-keyset'> } {
    return this.store.transaction(now => {
      const { state, envelope } = this.getBotTrust();
      requirePlatform(state.keyset.expiresAt > now, 'authority/unavailable');
      requirePlatform(afterVersion === undefined || afterVersion <= state.keyset.version, 'trust/rollback');
      if (afterVersion === undefined || afterVersion === state.keyset.version) {
        return { latestVersion: state.keyset.version, keyset: envelope };
      }
      const row = this.store.db.prepare('SELECT envelope FROM platform_bot_keysets WHERE version=?').get(afterVersion + 1);
      const next = row ? parseBotSigned(JSON.parse(String(row.envelope))) : null;
      requirePlatform(next?.purpose === 'bot-keyset' && next.payload.expiresAt > now, 'authority/unavailable');
      return { latestVersion: state.keyset.version, keyset: next };
    });
  }

  botPolicySigningDeadline(): number {
    const { state } = this.getBotTrust();
    const key = state.keyset.keys.find(candidate => candidate.kid === this.kid && candidate.publicKey === this.publicKey);
    requirePlatform(key && key.purposes.includes('bot-policy'), 'authority/unavailable');
    return Math.min(state.keyset.expiresAt, key.expiresAt);
  }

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
      const { state } = this.getBotTrust();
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
      const key = state.keyset.keys.find(candidate => candidate.kid === this.kid && candidate.publicKey === this.publicKey);
      requirePlatform(key && key.purposes.includes(purpose) && state.keyset.issuedAt <= now, 'authority/unavailable');
      const unsigned = { schemaVersion: 1 as const, purpose, issuer: this.store.issuer, audience, kid: this.kid, payload } as BotUnsigned<T>;
      const lifetime = botSignedLifetime({ ...unsigned, signature: '' } as BotSigned);
      requirePlatform(key.notBefore <= lifetime.issuedAt && lifetime.issuedAt <= now && now < lifetime.expiresAt
        && key.expiresAt >= lifetime.expiresAt && state.keyset.expiresAt >= lifetime.expiresAt, 'authority/unavailable');
      if (purpose === 'bot-lease') {
        const safetyEnd = lifetime.expiresAt + PLATFORM_REPLAY_RETENTION_MS;
        requirePlatform(canIssueBotLease(key, state.keyset, lifetime.issuedAt) && Number.isSafeInteger(safetyEnd)
          && key.expiresAt >= safetyEnd && state.keyset.expiresAt >= safetyEnd
          && key.purposes.includes('bot-login-revocation'), 'authority/unavailable');
      }
      const envelope = this.signedBot<T>(unsigned);
      const recorded = recordBotSignedLifetime(state, envelope);
      requirePlatform(recorded, 'trust/key-conflict');
      this.store.db.prepare('UPDATE platform_bot_trust SET state=? WHERE singleton=1').run(botCanonicalJson(recorded));
      if (stableId !== undefined) {
        this.store.db.prepare('INSERT INTO platform_bot_signed_delivery VALUES (?,?,?)')
          .run(purpose, stableId, botCanonicalJson(envelope));
      }
      return envelope;
    });
  }

  signBotPersonalCommand(command: Omit<BotPersonalCommand, 'issuedAt' | 'expiresAt' | 'platformId'>, now: number): BotPersonalSignedCommand {
    const { state } = this.getBotTrust();
    const key = state.keyset.keys.find(candidate => candidate.kid === this.kid && candidate.publicKey === this.publicKey);
    const expiresAt = Math.min(now + BOT_PERSONAL_COMMAND_LIFETIME_MS, key?.expiresAt ?? 0, state.keyset.expiresAt);
    requirePlatform(key?.purposes.includes('bot-policy') && key.notBefore <= now && state.keyset.issuedAt <= now
      && expiresAt > now, 'authority/unavailable');
    const payload = { ...command, platformId: this.store.issuer, issuedAt: now, expiresAt };
    const signature = sign(null, botPersonalCommandSigningBytes(payload), this.privateKey).toString('base64url');
    return { payload, keyId: this.kid, signature };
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
