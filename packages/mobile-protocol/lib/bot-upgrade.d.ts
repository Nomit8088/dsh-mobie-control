import { type PlatformVerify } from './platform-sign.ts';
import { type UpgradeObservation } from './platform-version.ts';
import { type SignedReleaseManifest } from './release-manifest.ts';
import { type TrustKeyset, type TrustTime } from './trust-keys.ts';
export declare const UPGRADE_AGENT_CHALLENGE_PATH = "/api/v1/upgrade-agents/challenges";
export declare const UPGRADE_AGENT_REGISTER_PATH = "/api/v1/upgrade-agents/register";
export declare const UPGRADE_AGENT_PULL_PATH = "/api/v1/upgrade-agents/intents";
export declare const UPGRADE_AGENT_PROOF_HEADER = "x-upgrade-agent-proof";
export declare const upgradeAgentAcceptPath: (operationId: string) => string;
export declare const upgradeAgentReportPath: (operationId: string) => string;
export declare const BOT_UPGRADE_INTENT_LIFETIME_MS = 900000;
export interface UpgradeAgentRegister {
    executorId: string;
    targetId: string;
    publicKey: string;
}
export interface UpgradeAgentPull {
    currentVersion: string;
    currentReference: string;
    buildReference: string;
}
export type UpgradeAgentProofPurpose = 'upgrade-agent-register' | 'upgrade-agent-control' | 'upgrade-agent-report';
export interface UpgradeAgentChallengeRequest {
    path: string;
    bodyDigest: string;
    executorId: string;
    targetId: string;
    publicKey: string | null;
    pull: UpgradeAgentPull | null;
}
export interface UpgradeAgentChallenge extends UpgradeAgentChallengeRequest {
    schemaVersion: 1;
    challengeId: string;
    nonce: string;
    purpose: UpgradeAgentProofPurpose;
    platformId: string;
    origin: string;
    method: 'GET' | 'POST';
    issuedAt: number;
    expiresAt: number;
}
export interface UpgradeAgentProof {
    challenge: UpgradeAgentChallenge;
    signature: string;
}
export interface UpgradeAgentAccept {
    operationId: string;
    executorId: string;
    targetId: string;
    releaseId: string;
    expectedAuthEpoch: number;
    targetVersion: string;
    targetReference: string;
    targetSha256: string;
}
export interface BotUpgradeIntent extends UpgradeAgentAccept, UpgradeAgentPull {
    targetProduct: 'bot-runtime';
    issuedAt: number;
    expiresAt: number;
}
export interface SignedBotUpgradeIntent {
    schemaVersion: 1;
    purpose: 'bot-upgrade-intent';
    issuer: string;
    kid: string;
    payload: BotUpgradeIntent;
    signature: string;
}
export type UpgradeAgentPullResult = {
    intent: SignedBotUpgradeIntent;
    manifest: SignedReleaseManifest;
    cancel: null;
} | {
    intent: null;
    manifest: null;
    cancel: UpgradeAgentAccept | null;
};
export interface UpgradeAgentReport extends UpgradeAgentAccept {
    seq: number;
    reportedAt: number;
    phase: 'draining' | 'running' | 'verifying' | 'reconciled' | 'failed' | 'rolled-back' | 'cancelled' | 'unknown';
    executionStarted: boolean;
    actualVersion: string | null;
    actualReference: string | null;
    buildReference: string | null;
    health: UpgradeObservation['health'];
    rollbackReference: string | null;
    rollbackEvidence: 'verified' | null;
    resultDigest: string | null;
    errorCode: string | null;
}
export declare const isUpgradeOperationId: (x: unknown) => x is string;
export declare const isUpgradeAgentId: (x: unknown) => x is string;
export declare function isBotUpgradeReference(x: unknown): x is string;
export declare const parseUpgradeAgentRegister: (v: unknown) => UpgradeAgentRegister | null;
export declare const parseUpgradeAgentPull: (v: unknown) => UpgradeAgentPull | null;
export declare const parseUpgradeAgentAccept: (v: unknown) => UpgradeAgentAccept | null;
export declare function upgradeAgentProofPurpose(path: string): UpgradeAgentProofPurpose | null;
export declare const parseUpgradeAgentChallengeRequest: (v: unknown) => UpgradeAgentChallengeRequest | null;
export declare const parseUpgradeAgentChallenge: (v: unknown) => UpgradeAgentChallenge | null;
export declare const parseUpgradeAgentProof: (v: unknown) => UpgradeAgentProof | null;
export declare function upgradeAgentProofSigningBytes(challenge: UpgradeAgentChallenge): Uint8Array;
export declare function verifyUpgradeAgentProof(value: unknown, context: {
    expectedChallenge: UpgradeAgentChallenge;
    publicKey: string;
    now: number;
    verify: PlatformVerify;
}): boolean;
export declare const parseBotUpgradeIntent: (v: unknown) => BotUpgradeIntent | null;
export declare const parseSignedBotUpgradeIntent: (v: unknown) => SignedBotUpgradeIntent | null;
export declare function botUpgradeIntentSigningBytes(input: Omit<SignedBotUpgradeIntent, 'signature'>): Uint8Array;
/** The caller authenticates the root-signed keyset and independently verifies the offline manifest. */
export declare function verifyBotUpgradeIntent(value: unknown, context: UpgradeAgentPull & {
    issuer: string;
    keyset: TrustKeyset;
    time: TrustTime;
    verify: PlatformVerify;
    targetId: string;
    executorId: string;
    expectedAuthEpoch: number;
}): BotUpgradeIntent | null;
export declare function parseUpgradeAgentPullResult(value: unknown): UpgradeAgentPullResult | null;
export declare function isBotUpgradeCompatible(manifest: unknown, observation: unknown): boolean;
/** Compare when settling, so a conflicting receipt can be recorded as unknown. */
export declare function upgradeAgentResultDigest(report: UpgradeAgentReport): string;
/** Gateway must retain attributable contradictions, but never settle them as a clean abort. */
export declare function classifyUpgradeAgentReport(value: unknown): {
    report: UpgradeAgentReport;
    conflict: boolean;
} | null;
export declare function parseUpgradeAgentReport(value: unknown): UpgradeAgentReport | null;
