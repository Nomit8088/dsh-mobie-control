/** Bot node registration, HTTP proof, and control polling. */
import { type BotApprovalStatus, type BotHandshakeRejectCode, type BotModelMetadata, type BotNodeCapabilitiesReport, type BotNodeStatus, type BotResult, type BotSigned, type BotTransportKind, type BotVerify } from "./bot-contracts.ts";
import { type PlatformTime } from "./platform-sign.ts";
export declare const PLATFORM_BOT_NODE_CHALLENGES_PATH: "/api/v1/bot-nodes/challenges";
export declare const PLATFORM_BOT_NODE_REGISTER_PATH: "/api/v1/bot-nodes/register";
export declare const PLATFORM_BOT_NODE_REPORT_PATH: "/api/v1/bot-nodes/report";
export declare const PLATFORM_BOT_NODE_USAGE_PATH: "/api/v1/bot-nodes/usage";
export declare const PLATFORM_BOT_NODE_CONTROL_PATH: "/api/v1/bot-nodes/control";
export declare const PLATFORM_BOT_NODE_CONTROL_ACKS_PATH: "/api/v1/bot-nodes/control-acks";
export declare const BOT_CONTROL_MAX_WAIT_MS: 25000;
export declare const BOT_NODE_PROOF_HEADER: "x-bot-node-proof";
export declare const BOT_NODE_IDENTITY_HEADER: "x-bot-node-identity";
export declare const BOT_NODE_POLL_HEADER: "x-bot-node-poll";
export declare const BOT_NODE_PROOF_PURPOSES: readonly ["bot-node-register", "bot-node-control", "bot-node-control-ack", "bot-node-push"];
export type BotNodeProofPurpose = (typeof BOT_NODE_PROOF_PURPOSES)[number];
export interface BotNodeChallengeRequest {
    readonly path: string;
    readonly bodyDigest: string;
    readonly nodeId: string;
    readonly publicKey: string | null;
}
export interface BotNodeHttpChallenge {
    readonly schemaVersion: 1;
    readonly challengeId: string;
    readonly nonce: string;
    readonly purpose: BotNodeProofPurpose;
    readonly issuer: string;
    readonly audience: {
        readonly kind: "platform";
        readonly platformId: string;
    };
    readonly origin: string;
    readonly method: "POST" | "GET";
    readonly path: string;
    readonly bodyDigest: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
}
export interface BotNodeHttpProofPayload {
    readonly schemaVersion: 1;
    readonly challenge: BotNodeHttpChallenge;
    readonly keyFingerprint: string;
}
export interface BotNodeHttpSignedProof {
    readonly schemaVersion: 1;
    readonly purpose: "bot-node-http-proof";
    readonly issuer: string;
    readonly audience: {
        readonly kind: "platform";
        readonly platformId: string;
    };
    readonly kid: string;
    readonly payload: BotNodeHttpProofPayload;
    readonly signature: string;
}
export declare const parseBotNodeChallengeRequest: (v: unknown) => BotNodeChallengeRequest | null;
export declare const parseBotNodeHttpChallenge: (v: unknown) => BotNodeHttpChallenge | null;
export declare const parseBotNodeHttpSignedProof: (v: unknown) => BotNodeHttpSignedProof | null;
export declare function botNodeHttpProofSigningBytes(value: Omit<BotNodeHttpSignedProof, "signature"> | BotNodeHttpSignedProof): Uint8Array;
export interface BotNodeHttpProofVerifyContext {
    readonly nodeId: string;
    readonly publicKey: string;
    readonly keyFingerprint: string;
    readonly expectedChallenge: BotNodeHttpChallenge;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
}
export declare function verifyBotNodeHttpProof(value: unknown, context: BotNodeHttpProofVerifyContext): BotResult<BotNodeHttpSignedProof, BotHandshakeRejectCode>;
export interface BotNodeRegisterRequest {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly publicKey: string;
    readonly displayName: string;
    readonly transport: BotTransportKind;
    readonly endpoint: string;
    readonly tlsSpkiSha256B64: string | null;
    readonly runtimeVersion: string;
}
export interface BotNodeRegisterResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly publicKey: string;
    readonly keyFingerprint: string;
    readonly displayName: string;
    readonly transport: BotTransportKind;
    readonly endpoint: string;
    readonly tlsSpkiSha256B64: string | null;
    readonly approval: BotApprovalStatus;
    readonly status: BotNodeStatus;
    readonly nodeEpoch: number;
    readonly desiredRevision: number;
    readonly appliedRevision: number;
    readonly runtimeVersion: string;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export declare function parseBotNodeRegisterRequest(value: unknown): BotNodeRegisterRequest | null;
export declare function parseBotNodeRegisterResponse(value: unknown): BotNodeRegisterResponse | null;
export interface BotNodeReportRequest {
    readonly schemaVersion: 1;
    readonly reportRevision: number;
    readonly capabilities: BotNodeCapabilitiesReport;
    readonly models: readonly BotModelMetadata[];
}
export interface BotNodeReportResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly reportRevision: number;
    readonly acceptedCount: number;
    readonly reportedAt: number;
}
export declare function parseBotNodeReportRequest(value: unknown): BotNodeReportRequest | null;
export declare function parseBotNodeReportResponse(value: unknown): BotNodeReportResponse | null;
export declare function isUtcDayKey(value: unknown): value is string;
export interface BotAccountUsageItem {
    readonly accountId: string;
    readonly turnsCount: number;
    readonly tokensUsed: number;
    readonly searchCalls: number;
    readonly browserPages: number;
    readonly activeSchedules: number;
    readonly updatedAt: number;
}
export interface BotNodeUsageReportRequest {
    readonly schemaVersion: 1;
    readonly dayKey: string;
    readonly accounts: readonly BotAccountUsageItem[];
}
export interface BotNodeUsageReportResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly dayKey: string;
    readonly acceptedCount: number;
    readonly reportedAt: number;
}
export declare function parseBotNodeUsageReportRequest(value: unknown): BotNodeUsageReportRequest | null;
export declare function parseBotNodeUsageReportResponse(value: unknown): BotNodeUsageReportResponse | null;
export interface BotNodeControlPollRequest {
    readonly afterCursor: number;
    readonly reconcileOperationIds: readonly string[];
    readonly waitMs: number;
}
export declare function parseBotNodeControlPollRequest(value: unknown): BotNodeControlPollRequest | null;
export declare const BOT_NODE_CONTROL_ACK_STATUSES: readonly ["applied", "failed", "unknown"];
export type BotNodeControlAckStatus = (typeof BOT_NODE_CONTROL_ACK_STATUSES)[number];
export interface BotNodeControlAckRequest {
    readonly operationId: string;
    readonly status: BotNodeControlAckStatus;
    readonly resultRevision: number | null;
    readonly controlCursor: number;
    readonly error: string | null;
    readonly resultDigest: string;
}
export declare const parseBotNodeControlAckRequest: (value: unknown) => BotNodeControlAckRequest | null;
export declare function botNodeControlAckDigestBytes(nodeId: string, desiredRevision: number, result: Omit<BotNodeControlAckRequest, "resultDigest">): Uint8Array;
export type BotNodeControlDeliveryKind = "policy" | "login-revocation" | "operation";
export interface BotNodeControlDelivery {
    readonly cursor: number;
    readonly operationId: string;
    readonly kind: BotNodeControlDeliveryKind;
    readonly desiredRevision: number;
    readonly baseAppliedRevision: number;
    readonly snapshot: BotSigned<"bot-policy"> | null;
    readonly revocation: BotSigned<"bot-login-revocation"> | null;
}
export interface BotNodeControlReconciliation {
    readonly delivery: BotNodeControlDelivery;
    readonly ack: BotNodeControlAckRequest;
}
export interface BotNodeControlPollResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly desiredRevision: number;
    readonly appliedRevision: number;
    readonly controlCursor: number;
    readonly restrictionPendingRevision: number | null;
    readonly deliveries: readonly BotNodeControlDelivery[];
    readonly reconciliation: readonly BotNodeControlReconciliation[];
}
export declare const parseBotNodeControlDelivery: (value: unknown) => BotNodeControlDelivery | null;
export declare function parseBotNodeControlPollResponse(value: unknown): BotNodeControlPollResponse | null;
