import type { BotDshLeaseRequest } from './bot-dsh.ts';
import { type BotDshLease } from './platform.ts';
import type { SkillVerifyContext } from './skill-sign.ts';
export declare const BOT_TASK_PATH = "/mobile/bot-v2";
export declare const PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH = "/api/v1/bot-nodes/task-directory";
export declare const PLATFORM_BOT_NODE_TASK_LEASES_PATH = "/api/v1/bot-nodes/task-leases";
export declare const BOT_TASK_METHODS: readonly ["task/discover", "task/bind", "task/context/put", "task/submit", "task/status", "task/pending", "task/export/list", "task/export/chunk", "task/input/chunk"];
export type BotTaskMethod = typeof BOT_TASK_METHODS[number];
/** Read-only v2 methods: no `command`, allowed with `taskWrites: false`, scoped to one bound task session. */
export declare const BOT_TASK_READ_METHODS: readonly ["task/pending", "task/export/list", "task/export/chunk"];
export type BotTaskReadMethod = typeof BOT_TASK_READ_METHODS[number];
export declare function isBotTaskReadMethod(m: unknown): m is BotTaskReadMethod;
/** Node-to-Bridge target input staging methods. Never read-only: these write isolated staging bytes. */
export declare const BOT_TASK_INPUT_METHODS: readonly ["task/input/chunk"];
export type BotTaskInputMethod = typeof BOT_TASK_INPUT_METHODS[number];
export declare function isBotTaskInputMethod(m: unknown): m is BotTaskInputMethod;
/**
 * Optional host capabilities that an old Gateway may reject at registration (HTTP 400 fallback).
 * This is a registration fallback list, not the read-only allow-list: `BOT_TASK_READ_METHODS` stays
 * read-only and never contains `task/input/chunk`.
 */
export declare const BOT_TASK_OPTIONAL_METHODS: readonly ["task/pending", "task/export/list", "task/export/chunk", "task/input/chunk"];
/** Raw bytes per `task/export/chunk` (base64 stays inside the 256 KiB v2 inbound frame cap). */
export declare const BOT_TASK_EXPORT_CHUNK_BYTES: number;
/** Largest declared file that may be snapshotted. Larger files are listed ineligible (`too_large`), never truncated. */
export declare const BOT_TASK_EXPORT_MAX_BYTES: number;
/** Max export items per list. */
export declare const BOT_TASK_EXPORT_MAX_ITEMS = 50;
/** Allowed extensions → MIME. Anything else is `type_denied`. */
export declare const BOT_TASK_EXPORT_TYPES: Readonly<Record<string, string>>;
/**
 * True when any directory segment of a host display path is a sensitive directory.
 * Bridge-side only (the path never leaves the host); accepts both separators.
 */
export declare function isBotTaskExportSensitivePath(displayPath: string): boolean;
/** Classify a declared file's display name. Returns the MIME or the ineligible reason. */
export declare function classifyBotTaskExportName(name: string): {
    mime: string;
} | {
    reason: 'type_denied';
};
export interface BotTaskExportSource {
    readonly seq: number;
    readonly index: number;
}
export type BotTaskExportIneligibleReasonWire = 'out_of_workspace' | 'unknown_workspace' | 'too_large' | 'type_denied' | 'absent';
export declare const BOT_TASK_EXPORT_INELIGIBLE_REASONS_WIRE: readonly ["out_of_workspace", "unknown_workspace", "too_large", "type_denied", "absent"];
export interface BotTaskExportItemWire {
    readonly source: BotTaskExportSource;
    /** Opaque host version; compared for equality only. Absent when the host cannot version the file (then ineligible). */
    readonly sourceVersion?: string;
    /** Display basename only. */
    readonly name: string;
    readonly bytes: number;
    readonly mime?: string;
    readonly eligible: boolean;
    readonly reason?: BotTaskExportIneligibleReasonWire;
}
export interface BotTaskExportListResponseWire {
    readonly taskId: string;
    readonly sessionId: string;
    readonly items: readonly BotTaskExportItemWire[];
    readonly truncated: boolean;
}
export interface BotTaskExportChunkResponseWire {
    readonly source: BotTaskExportSource;
    readonly sourceVersion: string;
    readonly offset: number;
    readonly length: number;
    readonly bytes: number;
    /** Base64 of exactly `length` bytes. */
    readonly data: string;
    readonly eof: boolean;
    /** Full-content SHA-256 hex; required on the `eof` chunk, absent otherwise. */
    readonly digest?: string;
}
export declare const BOT_TASK_PENDING_STATES: readonly ["open", "continued", "settled", "expired", "cancelled", "revoked"];
export type BotTaskPendingStateWire = typeof BOT_TASK_PENDING_STATES[number];
/** Read-only pending hint projected over `/mobile/bot-v2`. Never carries pendingId, prompts, commandText, diffText, or options. */
export interface BotTaskPendingHintWire {
    readonly taskId: string;
    readonly sessionId: string;
    readonly kind: 'question' | 'approval';
    readonly interactionKey: string;
    readonly state: BotTaskPendingStateWire;
    readonly expiresAt?: number;
}
export interface BotTaskPendingResponseWire {
    readonly taskId: string;
    readonly sessionId: string;
    readonly revision: number;
    readonly hints: readonly BotTaskPendingHintWire[];
}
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
export declare function parseBotTaskPendingResponse(value: unknown): BotTaskPendingResponseWire | null;
export declare function parseBotTaskExportListResponse(value: unknown): BotTaskExportListResponseWire | null;
export declare function parseBotTaskExportChunkResponse(value: unknown): BotTaskExportChunkResponseWire | null;
export interface BotTaskInputChunkRequestWire {
    readonly taskId: string;
    readonly bindingRevision: number;
    readonly referenceId: string;
    readonly digest: string;
    readonly bytes: number;
    readonly offset: number;
    /** Base64 of exactly the bytes `offset..offset+decodedLength`. */
    readonly data: string;
}
export interface BotTaskInputChunkResponseWire {
    /** Contiguous bytes accepted so far, including idempotent replay. */
    readonly nextOffset: number;
    /** True only when nextOffset === bytes and full-file SHA-256 equals digest. */
    readonly verified: boolean;
    /** Opaque target-side attachment reference; present only with verified=true. Never a path. */
    readonly attachmentRef?: string;
}
export declare function parseBotTaskInputChunkRequest(value: unknown): BotTaskInputChunkRequestWire | null;
export declare function parseBotTaskInputChunkResponse(value: unknown): BotTaskInputChunkResponseWire | null;
/**
 * One verified target task input attachment. The node places the resolved metadata in the target
 * message command payload after `task/input/chunk` verified that exact attachmentRef; the Bridge
 * host must cross-check it against its own staged record and the task binding before using it.
 * The current Cordis task host proves only text prompt input; host consumption of this entry is
 * not claimed until a file-part path is verified (see implementation notes).
 */
export interface BotTaskInputAttachmentWire {
    readonly referenceId: string;
    readonly attachmentRef: string;
    readonly digest: string;
    readonly bytes: number;
    readonly name: string;
    readonly mime?: string;
}
export declare function parseBotTaskInputAttachments(value: unknown): readonly BotTaskInputAttachmentWire[] | null;
export {};
