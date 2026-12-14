import type { BotDshLeaseRequest } from './bot-dsh.ts';
import { type BotDshLease } from './platform.ts';
import type { SkillVerifyContext } from './skill-sign.ts';
export declare const BOT_TASK_PATH = "/mobile/bot-v2";
export declare const PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH = "/api/v1/bot-nodes/task-directory";
export declare const PLATFORM_BOT_NODE_TASK_LEASES_PATH = "/api/v1/bot-nodes/task-leases";
export declare const BOT_TASK_METHODS: readonly ["task/discover", "task/bind", "task/context/put", "task/submit", "task/status"];
export type BotTaskMethod = typeof BOT_TASK_METHODS[number];
export type BotTaskDirectoryRequest = BotDshLeaseRequest;
interface TaskTarget {
    tailnetEndpoint: string;
    tlsSpkiSha256B64: string;
    policyRevision: number;
}
type TaskScope = {
    scopeDigest: string;
    requestedCaps: readonly BotTaskMethod[];
} & ({
    purpose: 'discover';
    taskId?: never;
} | {
    purpose: 'task';
    taskId: string;
});
export type BotTaskLeaseRequest = BotTaskDirectoryRequest & TaskTarget & TaskScope;
export type BotTaskDirectory = Omit<BotDshLease, 'leaseId'> & TaskTarget & {
    capabilities: readonly BotTaskMethod[];
};
export type BotTaskLease = BotTaskDirectory & TaskScope & {
    leaseId: string;
};
type Envelope = {
    schemaVersion: 1;
    issuer: string;
    kid: string;
    signature: string;
};
export type BotTaskSignedDirectory = Envelope & {
    purpose: 'bot-task-directory';
    audience: {
        kind: 'node';
        nodeId: string;
    };
    payload: BotTaskDirectory;
};
export type BotTaskSignedLease = Envelope & {
    purpose: 'bot-task-lease';
    audience: {
        kind: 'host';
        hostId: string;
    };
    payload: BotTaskLease;
};
export type BotTaskUnsigned = Omit<BotTaskSignedLease, 'signature'> | Omit<BotTaskSignedDirectory, 'signature'>;
export interface BotTaskOffer {
    t: 'platform/task-offer';
    schemaVersion: 2;
    lease: BotTaskSignedLease;
    connectionNonce: string;
}
export interface BotTaskChallenge {
    t: 'platform/task-challenge';
    schemaVersion: 2;
    nonce: string;
    hostProof: string;
}
export interface BotTaskHello {
    t: 'platform/task-hello';
    schemaVersion: 2;
    botNodeProof: string;
}
export declare function parseBotTaskEndpoint(v: unknown): string | null;
export declare function isBotTaskCapabilities(v: unknown): v is BotTaskMethod[];
export declare const parseBotTaskDirectoryRequest: (v: unknown) => BotDshLeaseRequest | null;
export declare const parseBotTaskLeaseRequest: (v: unknown) => BotTaskLeaseRequest | null;
export declare const parseBotTaskSignedLease: (v: unknown) => BotTaskSignedLease | null;
export declare const parseBotTaskSignedDirectory: (v: unknown) => BotTaskSignedDirectory | null;
export declare function botTaskSigningBytes(input: BotTaskUnsigned): Uint8Array;
type VerifyContext = SkillVerifyContext & {
    hostId: string;
    accountId?: string;
    nodeId?: string;
    nodeKeyFingerprint?: string;
    grantEpoch?: number;
};
export declare function verifyBotTaskDirectory(input: unknown, ctx: VerifyContext & {
    nodeId: string;
}): BotTaskDirectory | null;
export declare function verifyBotTaskLease(input: unknown, ctx: VerifyContext): BotTaskLease | null;
export declare const parseBotTaskOffer: (v: unknown) => BotTaskOffer | null;
export declare const parseBotTaskChallenge: (v: unknown) => BotTaskChallenge | null;
export declare const parseBotTaskHello: (v: unknown) => BotTaskHello | null;
export declare function botTaskProofSigningBytes(role: 'host-proof' | 'bot-node-proof', offerDigest: string, hostNonce: string): Uint8Array;
export {};
