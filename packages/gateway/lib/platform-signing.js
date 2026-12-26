import { environmentSigningBytes } from '@dsh-mobile/protocol';
import { ENVIRONMENT_SETUP_PURPOSE, environmentSetupSigningBytes } from '@dsh-mobile/protocol';
import { createPublicKey, sign, verify } from 'node:crypto';
import { BOT_PERSONAL_COMMAND_LIFETIME_MS, PLATFORM_CHALLENGE_LIFETIME_MS, botUpgradeIntentSigningBytes, parseBotUpgradeIntent, botTaskSigningBytes, authorizeTrustKey, botCanonicalJson, botPersonalCommandSigningBytes, botSignedLifetime, botSigningBytes, parseBotSigned, parsePlatformSigned, platformCanonicalJson, platformSignedLifetime, platformSigningBytes, trustDomainOf, verifyPlatformSigned, skillSigningBytes, verifySkillDelivery, verifySkillRelease, } from '@dsh-mobile/protocol';
import { requirePlatform, sha256 } from "./platform-common.js";
import { SigningUnavailableError, TrustAuthority } from "./trust-authority.js";
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const timeContext = (now) => ({ now, lastTrustedNow: now, trusted: true });
export const verifyEd25519 = (publicKey, message, signature) => {
    if (publicKey.length !== 32 || signature.length !== 64)
        return false;
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, publicKey]), type: 'spki', format: 'der' });
    return verify(null, message, key, signature);
};
export function ed25519Fingerprint(publicKey) {
    return sha256(Buffer.from(publicKey, 'base64url'));
}
/**
 * Signing facade used by the API/control/bot planes. Every object is signed by
 * the active leaf key of its domain; the operator key is only the trust root.
 */
export class PlatformSigning {
    trust;
    store;
    constructor(store, rootPem) {
        this.store = store;
        this.trust = new TrustAuthority(store, rootPem);
    }
    /** Root key id (also the kid of every keyset document). */
    get kid() { return this.trust.root.kid; }
    /** Create the genesis root and leaf keys if needed and execute one planner step. Throws if signing is impossible. */
    initialize() {
        const result = this.trust.run('local:operator');
        if (result.status.planner.lastError)
            throw new SigningUnavailableError(result.status.planner.lastError.endsWith('root-unavailable') ? 'root-unavailable' : 'keystore');
        return this.trust.bundle();
    }
    bundle() { return this.trust.bundle(); }
    /** Self-check against the document consumers currently hold: never hand out an object they would reject. */
    selfCheck(kid, purpose, lifetime, now) {
        const authorized = authorizeTrustKey(this.trust.currentKeyset(), kid, purpose, lifetime, timeContext(now));
        if (!authorized.ok)
            throw new SigningUnavailableError('no-active-key');
    }
    domainOf(purpose) {
        const domain = trustDomainOf(purpose);
        requirePlatform(domain, 'request/invalid');
        return domain;
    }
    signTask(payload) {
        return this.store.transaction(now => {
            requirePlatform(payload.issuedAt === now);
            const body = 'leaseId' in payload
                ? { purpose: 'bot-task-lease', audience: { kind: 'host', hostId: payload.hostId }, payload }
                : { purpose: 'bot-task-directory', audience: { kind: 'node', nodeId: payload.nodeId }, payload };
            const key = this.trust.signingKey('dsh', now, payload, body.purpose);
            this.selfCheck(key.kid, body.purpose, payload, now);
            const unsigned = { ...body, schemaVersion: 1, issuer: this.store.issuer, kid: key.kid };
            return { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), key.privateKey).toString('base64url') };
        });
    }
    signEnvironment(payload) {
        return this.store.transaction(now => {
            requirePlatform(payload.issuedAt === now);
            const purpose = 'host-environment-config';
            const key = this.trust.signingKey('dsh', now, payload, purpose);
            this.selfCheck(key.kid, purpose, payload, now);
            const unsigned = { schemaVersion: 1, issuer: this.store.issuer, kid: key.kid, purpose, payload };
            return { ...unsigned, signature: sign(null, environmentSigningBytes(unsigned), key.privateKey).toString('base64url') };
        });
    }
    signEnvironmentSetup(payload) {
        return this.store.transaction(now => {
            requirePlatform(payload.issuedAt === now);
            const purpose = ENVIRONMENT_SETUP_PURPOSE;
            const key = this.trust.signingKey('dsh', now, payload, purpose);
            this.selfCheck(key.kid, purpose, payload, now);
            const unsigned = { schemaVersion: 1, issuer: this.store.issuer, kid: key.kid, purpose, payload };
            return { ...unsigned, signature: sign(null, environmentSetupSigningBytes(unsigned), key.privateKey).toString('base64url') };
        });
    }
    signSkill(body) {
        return this.store.transaction(now => {
            const lifetime = 'createdAt' in body.payload
                ? { issuedAt: body.payload.createdAt, expiresAt: body.payload.createdAt } : body.payload;
            requirePlatform(lifetime.issuedAt === now);
            const key = this.trust.signingKey(this.domainOf(body.purpose), now, lifetime, body.purpose);
            this.selfCheck(key.kid, body.purpose, lifetime, now);
            const unsigned = { ...body, schemaVersion: 1, issuer: this.store.issuer, kid: key.kid };
            return { ...unsigned, signature: sign(null, skillSigningBytes(unsigned), key.privateKey).toString('base64url') };
        });
    }
    skillContext(now) {
        return { issuer: this.store.issuer, keyset: this.trust.currentKeyset(), time: timeContext(now), verify: verifyEd25519 };
    }
    skillRelease(signature, expected, now) {
        const signed = JSON.parse(signature);
        const release = verifySkillRelease(signed, this.skillContext(now));
        requirePlatform(signed.purpose === 'skill-release' && release.ok && expected.action !== 'remove'
            && release.value.skillId === expected.skillId && release.value.releaseId === expected.releaseId
            && release.value.manifestDigest === expected.manifestDigest && release.value.bundleDigest === expected.bundleDigest
            && release.value.treeDigest === expected.treeDigest && release.value.bytes === expected.bytes, 'auth/invalid');
        return signed;
    }
    checkSkillDelivery(signature, expected, now) {
        const { target, grantEpoch, policyRevision } = expected;
        const result = verifySkillDelivery(JSON.parse(signature), { ...this.skillContext(now), target, grantEpoch, policyRevision });
        requirePlatform(result.ok, !result.ok && result.error === 'auth/expired' ? 'auth/expired' : 'auth/invalid');
        const { issuedAt, expiresAt } = result.value;
        requirePlatform(issuedAt <= now && now < expiresAt && expiresAt <= expected.expiresAt, 'auth/expired');
        requirePlatform(platformCanonicalJson(result.value) === platformCanonicalJson({ ...expected, issuedAt, expiresAt }), 'permission/denied');
    }
    verifyBusinessLease(value, hostId) {
        return this.store.transaction(now => {
            const result = verifyPlatformSigned(value, { purpose: 'business-lease', issuer: this.store.issuer,
                audience: { kind: 'host', hostId }, keyset: this.trust.currentKeyset(), time: timeContext(now), verify: verifyEd25519 });
            requirePlatform(result.ok && result.value.purpose === 'business-lease', !result.ok && result.error === 'auth/expired' ? 'auth/expired' : 'auth/invalid');
            return result.value;
        });
    }
    time(request) {
        return this.store.transaction(now => this.issue({ schemaVersion: 1, purpose: 'platform-time', payload: {
                schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + PLATFORM_CHALLENGE_LIFETIME_MS,
            } }, request.audience));
    }
    /** Policies may last up to the protocol maximum; the active key always covers that. */
    hostPolicySigningDeadline() { return this.trust.signingDeadline('dsh'); }
    botPolicySigningDeadline() { return this.trust.signingDeadline('bot'); }
    cachedDelivery(purpose, stableId) {
        const row = this.store.db.prepare('SELECT envelope FROM platform_signed_delivery WHERE purpose=? AND object_id=?').get(purpose, stableId);
        if (!row)
            return null;
        const parsed = parsePlatformSigned(JSON.parse(String(row.envelope)));
        requirePlatform(parsed?.purpose === purpose, 'trust/key-conflict');
        return parsed;
    }
    issue(body, audience, stableId) {
        return this.store.transaction(now => {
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
            const probe = { ...body, issuer: this.store.issuer, kid: '-', audience, signature: '' };
            const lifetime = platformSignedLifetime(probe);
            requirePlatform(lifetime.issuedAt <= now && now < lifetime.expiresAt, 'request/invalid');
            const key = this.trust.signingKey(this.domainOf(body.purpose), now, lifetime, body.purpose, body.purpose === 'login-revocation');
            this.selfCheck(key.kid, body.purpose, lifetime, now);
            const unsigned = { ...body, issuer: this.store.issuer, kid: key.kid, audience };
            const signature = sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url');
            const envelope = parsePlatformSigned({ ...unsigned, signature });
            requirePlatform(envelope, 'request/invalid');
            if (stableId !== undefined)
                this.store.db.prepare('INSERT INTO platform_signed_delivery VALUES (?,?,?)')
                    .run(body.purpose, stableId, platformCanonicalJson(envelope));
            requirePlatform(envelope.purpose === body.purpose, 'request/invalid');
            return envelope;
        });
    }
    // ---------------------------------------------------------------------------
    // Bot objects: same trust document, bot-domain leaf keys
    // ---------------------------------------------------------------------------
    cachedBotDelivery(purpose, stableId) {
        const row = this.store.db.prepare('SELECT envelope FROM platform_bot_signed_delivery WHERE purpose=? AND object_id=?')
            .get(purpose, stableId);
        if (!row)
            return null;
        const parsed = parseBotSigned(JSON.parse(String(row.envelope)));
        requirePlatform(parsed?.purpose === purpose, 'trust/key-conflict');
        return parsed;
    }
    issueBot(purpose, payload, nodeId, stableId) {
        return this.store.transaction(now => {
            const audience = { kind: 'bot-node', nodeId };
            if (stableId !== undefined) {
                const cached = this.store.db.prepare('SELECT envelope FROM platform_bot_signed_delivery WHERE purpose=? AND object_id=?')
                    .get(purpose, stableId);
                if (cached) {
                    const envelope = parseBotSigned(JSON.parse(String(cached.envelope)));
                    requirePlatform(envelope?.purpose === purpose && botCanonicalJson(envelope.payload) === botCanonicalJson(payload)
                        && botCanonicalJson(envelope.audience) === botCanonicalJson(audience), 'trust/key-conflict');
                    return envelope;
                }
            }
            const lifetime = botSignedLifetime({ schemaVersion: 1, purpose, issuer: this.store.issuer, audience, kid: '-', payload, signature: '' });
            requirePlatform(lifetime.issuedAt <= now && now < lifetime.expiresAt, 'request/invalid');
            const key = this.trust.signingKey('bot', now, lifetime, purpose, purpose === 'bot-login-revocation');
            this.selfCheck(key.kid, purpose, lifetime, now);
            const unsigned = { schemaVersion: 1, purpose, issuer: this.store.issuer, audience, kid: key.kid, payload };
            const signature = sign(null, botSigningBytes(unsigned), key.privateKey).toString('base64url');
            const envelope = parseBotSigned({ ...unsigned, signature });
            requirePlatform(envelope && envelope.purpose === purpose, 'request/invalid');
            if (stableId !== undefined) {
                this.store.db.prepare('INSERT INTO platform_bot_signed_delivery VALUES (?,?,?)')
                    .run(purpose, stableId, botCanonicalJson(envelope));
            }
            return envelope;
        });
    }
    signBotPersonalCommand(command, now) {
        return this.store.transaction(() => {
            const expiresAt = now + BOT_PERSONAL_COMMAND_LIFETIME_MS;
            const key = this.trust.signingKey('bot', now, { issuedAt: now, expiresAt }, 'bot-personal-command');
            const payload = { ...command, platformId: this.store.issuer, issuedAt: now, expiresAt };
            this.selfCheck(key.kid, 'bot-personal-command', payload, now);
            const signature = sign(null, botPersonalCommandSigningBytes(payload), key.privateKey).toString('base64url');
            return { payload, keyId: key.kid, signature };
        });
    }
    signBotUpgradeIntent(input) {
        return this.store.transaction(now => {
            const payload = parseBotUpgradeIntent(input);
            requirePlatform(payload && payload.issuedAt === now, 'request/invalid');
            const purpose = 'bot-upgrade-intent';
            const key = this.trust.signingKey('bot', now, payload, purpose);
            this.selfCheck(key.kid, purpose, payload, now);
            const unsigned = { schemaVersion: 1, issuer: this.store.issuer, kid: key.kid, purpose, payload };
            return { ...unsigned, signature: sign(null, botUpgradeIntentSigningBytes(unsigned), key.privateKey).toString('base64url') };
        });
    }
    signBotLease(lease) {
        return this.issueBot('bot-lease', lease, lease.nodeId);
    }
    signBotPolicy(snapshot, stableId) {
        return this.issueBot('bot-policy', snapshot, snapshot.nodeId, stableId);
    }
    signBotLoginRevocation(revocation, stableId) {
        return this.issueBot('bot-login-revocation', revocation, revocation.nodeId, stableId);
    }
}
