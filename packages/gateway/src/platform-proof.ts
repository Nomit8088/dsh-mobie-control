import { randomBytes } from 'node:crypto';
import {
  PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_REPLAY_RETENTION_MS, parsePlatformChallenge,
  platformCanonicalJson, verifyPlatformProof, type PlatformChallenge, type PlatformProofPurpose, type PlatformSubject,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform } from './platform-common.ts';
import { ed25519Fingerprint, verifyEd25519 } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';

export type ProofIdentity = { issuer: string; publicKey: string; keyFingerprint: string; loginSessionId: string | null;
  subject: PlatformSubject | null; registrationId?: string | undefined };
export type ProofRequest = { method: 'POST' | 'GET'; path: string; bodyDigest: string; purpose: PlatformProofPurpose; host: boolean };

export class PlatformProofs {
  private readonly store: PlatformStore;

  constructor(store: PlatformStore) { this.store = store; }

  private challenge(now: number, id: string, nonce: string, request: ProofRequest, identity: ProofIdentity): PlatformChallenge {
    const parsed = parsePlatformChallenge({ schemaVersion: 1, challengeId: id, nonce, purpose: request.purpose,
      issuer: identity.issuer, audience: { kind: 'platform', platformId: this.store.issuer }, subject: identity.subject,
      origin: this.store.origin, method: request.method, path: request.path, bodyDigest: request.bodyDigest,
      connectionNonce: null, loginSessionId: identity.loginSessionId, leaseId: null, bindingId: null,
      issuedAt: now, expiresAt: now + PLATFORM_CHALLENGE_LIFETIME_MS });
    requirePlatform(parsed);
    return parsed;
  }

  create(request: ProofRequest, identity: () => ProofIdentity): PlatformChallenge {
    return this.store.transaction(now => {
      const current = identity();
      const challenge = this.challenge(now, platformId('ch_'), randomBytes(32).toString('base64url'), request, current);
      this.store.db.prepare('DELETE FROM platform_challenges WHERE retain_until<=?').run(now);
      this.store.db.prepare(`INSERT INTO platform_challenges (id,payload,key_fingerprint,retain_until,registration_id) VALUES (?,?,?,?,?)`)
        .run(challenge.challengeId, platformCanonicalJson(challenge), current.keyFingerprint,
          challenge.expiresAt + PLATFORM_REPLAY_RETENTION_MS, current.registrationId ?? null);
      return challenge;
    });
  }

  private verify(now: number, id: string, proof: unknown, request: ProofRequest, identity: ProofIdentity): void {
    const row = this.store.db.prepare('SELECT payload,key_fingerprint,consumed_at,registration_id FROM platform_challenges WHERE id=?').get(id);
    requirePlatform(row, 'auth/invalid');
    requirePlatform(row.consumed_at === null, 'auth/replay');
    const stored = parsePlatformChallenge(JSON.parse(String(row.payload)));
    requirePlatform(stored && row.key_fingerprint === identity.keyFingerprint
      && (row.registration_id ?? null) === (identity.registrationId ?? null)
      && identity.keyFingerprint === ed25519Fingerprint(identity.publicKey), 'auth/invalid');
    const expected = this.challenge(stored.issuedAt, id, stored.nonce, request, identity);
    requirePlatform(platformCanonicalJson(expected) === platformCanonicalJson(stored), 'auth/invalid');
    const checked = verifyPlatformProof(proof, {
      purpose: request.host ? 'host-proof' : 'app-proof', issuer: identity.issuer, audience: expected.audience,
      publicKey: identity.publicKey, keyFingerprint: identity.keyFingerprint, challenge: expected,
      consumedChallengeIds: [], time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
    });
    requirePlatform(checked.ok, checked.ok ? 'auth/invalid' : checked.error);
  }

  check(id: string, proof: unknown, request: ProofRequest, identity: () => ProofIdentity): void {
    this.store.transaction(now => this.verify(now, id, proof, request, identity()));
  }

  consume<T>(id: string, proof: unknown, request: ProofRequest, identity: () => ProofIdentity, fn: (now: number) => T): T {
    const result = this.store.transaction(now => {
      this.verify(now, id, proof, request, identity());
      const write = this.store.db.prepare('UPDATE platform_challenges SET consumed_at=? WHERE id=? AND consumed_at IS NULL').run(now, id);
      requirePlatform(write.changes === 1, 'auth/replay');
      this.store.db.exec('SAVEPOINT platform_proof_action');
      try {
        const value = fn(now);
        if (value instanceof Promise) throw new Error('platform proof callback must be synchronous');
        this.store.db.exec('RELEASE platform_proof_action');
        return { value } as const;
      } catch (error) {
        if (!(error instanceof PlatformHttpError)) throw error;
        this.store.db.exec('ROLLBACK TO platform_proof_action; RELEASE platform_proof_action');
        return { error } as const;
      }
    });
    if ('error' in result) throw result.error;
    return result.value;
  }
}
