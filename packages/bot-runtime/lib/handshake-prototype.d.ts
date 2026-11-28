import { createPrivateKey, type KeyObject } from "node:crypto";
import { type PlatformTime } from "@dsh-mobile/protocol";
/**
 * M0 prototype of `/bot/v1` mutual Ed25519 handshake (ADR-1 + §6.1–§6.2).
 * Kept internal to `packages/bot-runtime` until M1 moves wire contracts into
 * `packages/mobile-protocol/src/bot.ts`.
 */
export declare const BOT_PROTOCOL_VERSION: "bot/v1";
export declare const BOT_PROTOCOL_PATH: "/bot/v1";
export type BotPurpose = "bot-lease" | "bot-policy" | "node-proof" | "app-proof";
export type BotAudience = {
    readonly kind: "bot-node";
    readonly nodeId: string;
} | {
    readonly kind: "device";
    readonly deviceId: string;
};
export interface BotAuthEpoch {
    readonly account: number;
    readonly node: number;
    readonly registration: number;
    readonly botGrant: number;
}
export interface BotSubject {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly registrationId: string;
    readonly deviceId: string;
}
export interface BotBinding extends BotSubject {
    readonly schemaVersion: 1;
    readonly platformId: string;
    readonly platformOrigin: string;
    readonly deviceKeyFingerprint: string;
    readonly bindingId: string;
    readonly transport: "public-wss" | "tailnet-wss";
    readonly socketUrl: string;
    readonly tlsSpkiSha256B64: string | null;
    readonly nodePublicKey: string;
    readonly nodeKeyFingerprint: string;
    readonly definitionRevision: number;
    readonly grantEpoch: number;
    readonly leaseId: string;
    readonly expiresAt: number;
}
export interface BotLease extends BotSubject {
    readonly schemaVersion: 1;
    readonly leaseId: string;
    readonly loginSessionId: string;
    readonly deviceKeyFingerprint: string;
    readonly authEpoch: BotAuthEpoch;
    readonly policyRevision: number;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly loginAbsoluteExpiresAt: number;
}
export interface BotGrantEntry {
    readonly botId: string;
    readonly accountId: string;
    readonly role: "manager" | "user";
    readonly status: "enabled" | "disabled" | "revoked";
    readonly grantEpoch: number;
}
export interface BotDefinitionPolicyEntry {
    readonly botId: string;
    readonly status: "enabled" | "disabled";
    readonly definitionRevision: number;
    readonly allowedModels: readonly string[];
}
export interface BotSubjectEpochEntry extends BotSubject {
    readonly devicePublicKey: string;
    readonly deviceKeyFingerprint: string;
    readonly authEpoch: BotAuthEpoch;
    readonly accountStatus: "active" | "disabled";
    readonly registrationStatus: "enabled" | "disabled" | "revoked";
    readonly registrationApproval: "pending" | "approved" | "rejected";
}
export interface BotLoginRevocationEntry {
    readonly nodeId: string;
    readonly accountId: string;
    readonly loginSessionId: string;
    readonly revokedAt: number;
    readonly retainUntil: number;
}
export interface BotNodePolicySnapshot {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly policyRevision: number;
    readonly nodeEpoch: number;
    readonly nodeStatus: "enabled" | "disabled" | "revoked";
    readonly nodeApproval: "pending" | "approved" | "rejected";
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly bots: readonly BotDefinitionPolicyEntry[];
    readonly grants: readonly BotGrantEntry[];
    readonly subjectEpochs: readonly BotSubjectEpochEntry[];
    readonly revokedLoginSessions: readonly BotLoginRevocationEntry[];
}
export interface BotHandshakeChallenge {
    readonly schemaVersion: 1;
    readonly challengeId: string;
    readonly nonce: string;
    readonly purpose: "bot-handshake";
    readonly issuer: string;
    readonly audience: BotAudience;
    readonly subject: BotSubject;
    readonly origin: string;
    readonly path: typeof BOT_PROTOCOL_PATH;
    readonly offerDigest: string;
    readonly connectionNonce: string;
    readonly loginSessionId: string;
    readonly leaseId: string;
    readonly bindingId: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
}
export interface BotProof {
    readonly schemaVersion: 1;
    readonly challenge: BotHandshakeChallenge;
    readonly keyFingerprint: string;
}
export interface BotKey {
    readonly kid: string;
    readonly algorithm: "Ed25519";
    readonly publicKey: string;
    readonly purposes: readonly BotPurpose[];
    readonly notBefore: number;
    readonly expiresAt: number;
}
export interface BotKeyset {
    readonly schemaVersion: 1;
    readonly issuer: string;
    readonly version: number;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly keys: readonly BotKey[];
}
export interface BotSignedPayloadMap {
    "bot-lease": BotLease;
    "bot-policy": BotNodePolicySnapshot;
    "node-proof": BotProof;
    "app-proof": BotProof;
}
export interface BotSignedEnvelope<P extends BotPurpose = BotPurpose> {
    readonly schemaVersion: 1;
    readonly purpose: P;
    readonly issuer: string;
    readonly audience: BotAudience;
    readonly kid: string;
    readonly payload: BotSignedPayloadMap[P];
    readonly signature: string;
}
export interface BotContextV1 {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly registrationId: string;
    readonly deviceId: string;
    readonly leaseId: string;
    readonly bindingId: string;
    readonly threadId: string;
    readonly negotiatedCaps: readonly string[];
    readonly authEpoch: BotAuthEpoch;
    readonly policyRevision: number;
    readonly leaseExpiresAt: number;
    readonly policyExpiresAt: number;
    readonly modelCatalog: readonly string[];
}
export type BotHandshakeRejectCode = "protocol/incompatible" | "auth/invalid" | "auth/expired" | "auth/replay" | "auth/node-key-mismatch" | "permission/denied" | "authority/unavailable";
export type BotHandshakeFrame = {
    readonly t: "bot/offer";
    readonly schemaVersion: 1;
    readonly caps: readonly string[];
    readonly binding: BotBinding;
    readonly connectionNonce: string;
    readonly lease: BotSignedEnvelope<"bot-lease">;
} | {
    readonly t: "bot/challenge";
    readonly proof: BotSignedEnvelope<"node-proof">;
} | {
    readonly t: "bot/hello";
    readonly proof: BotSignedEnvelope<"app-proof">;
} | {
    readonly t: "bot/accepted";
    readonly context: BotContextV1;
} | {
    readonly t: "bot/rejected";
    readonly code: BotHandshakeRejectCode;
};
export interface Ed25519KeyPair {
    readonly publicKeyB64Url: string;
    readonly fingerprint: string;
    readonly privateKey: KeyObject;
    readonly publicKey: KeyObject;
}
export declare function sha256Hex(data: string | Uint8Array): string;
export declare function generateEd25519KeyPair(): Ed25519KeyPair;
export declare function ed25519PublicKeyFromRawB64Url(rawB64Url: string): KeyObject | null;
export declare function signEnvelope<P extends BotPurpose>(unsigned: Omit<BotSignedEnvelope<P>, "signature">, privateKey: KeyObject): BotSignedEnvelope<P>;
export declare function verifyEnvelopeSignature<P extends BotPurpose>(envelope: BotSignedEnvelope<P>, rawPublicKeyB64Url: string): boolean;
export declare function deriveBotBindingId(input: {
    platformId: string;
    platformOrigin: string;
    nodeId: string;
    botId: string;
    accountId: string;
    registrationId: string;
    deviceId: string;
    deviceKeyFingerprint: string;
}): string;
export declare function isValidBotSocketUrl(socketUrl: string, transport: "public-wss" | "tailnet-wss"): boolean;
export declare function botEpochsEqual(a: BotAuthEpoch, b: BotAuthEpoch): boolean;
export declare function verifyGatewaySigned<P extends "bot-lease" | "bot-policy">(envelope: BotSignedEnvelope<P>, context: {
    readonly purpose: P;
    readonly issuer: string;
    readonly audience: BotAudience;
    readonly keyset: BotKeyset;
    readonly time: PlatformTime;
}): {
    ok: true;
    payload: BotSignedPayloadMap[P];
} | {
    ok: false;
    code: BotHandshakeRejectCode;
};
export interface BotNodeHandshakeDeps {
    readonly nodeId: string;
    readonly nodeKeyPair: Ed25519KeyPair;
    readonly platformId: string;
    readonly platformOrigin: string;
    readonly keyset: BotKeyset;
    readonly getSignedPolicy: () => BotSignedEnvelope<"bot-policy"> | null;
    readonly time: () => PlatformTime;
    readonly consumedChallengeIds: Set<string>;
}
export type BotNodeHandshakeStep = {
    readonly ok: true;
    readonly state: "awaiting-hello";
    readonly frame: Extract<BotHandshakeFrame, {
        t: "bot/challenge";
    }>;
} | {
    readonly ok: true;
    readonly state: "accepted";
    readonly frame: Extract<BotHandshakeFrame, {
        t: "bot/accepted";
    }>;
    readonly context: BotContextV1;
} | {
    readonly ok: false;
    readonly frame: Extract<BotHandshakeFrame, {
        t: "bot/rejected";
    }>;
    readonly code: BotHandshakeRejectCode;
};
/**
 * Node side of the `/bot/v1` 4-step mutual Ed25519 handshake.
 */
export declare class BotNodeHandshakeSession {
    #private;
    constructor(deps: BotNodeHandshakeDeps);
    private loadVerifiedFreshPolicy;
    private evaluatePolicyAdmission;
    handleOffer(offer: Extract<BotHandshakeFrame, {
        t: "bot/offer";
    }>): BotNodeHandshakeStep;
    handleHello(hello: Extract<BotHandshakeFrame, {
        t: "bot/hello";
    }>): BotNodeHandshakeStep;
}
export interface BotAppHandshakeResult {
    readonly ok: true;
    readonly hello: Extract<BotHandshakeFrame, {
        t: "bot/hello";
    }>;
}
export interface BotAppHandshakeFailure {
    readonly ok: false;
    readonly code: BotHandshakeRejectCode;
}
/**
 * App side of the `/bot/v1` handshake:
 * 1. Builds `bot/offer` with fresh 32-byte `connectionNonce`.
 * 2. Verifies `bot/challenge` (`node-proof`) STRICTLY against `binding.nodePublicKey`
 *    and `binding.nodeKeyFingerprint` (preventing rogue-node / MITM impersonation),
 *    then signs and returns `bot/hello` (`app-proof`).
 */
export declare class BotAppHandshakeClient {
    #private;
    constructor(deps: {
        binding: BotBinding;
        lease: BotSignedEnvelope<"bot-lease">;
        deviceKeyPair: Ed25519KeyPair;
        time: () => PlatformTime;
    });
    createOffer(caps?: readonly string[]): Extract<BotHandshakeFrame, {
        t: "bot/offer";
    }>;
    respondToChallenge(challengeFrame: Extract<BotHandshakeFrame, {
        t: "bot/challenge";
    }>): BotAppHandshakeResult | BotAppHandshakeFailure;
}
export { createPrivateKey };
