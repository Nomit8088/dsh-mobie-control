import { type PlatformSigned } from "./platform.ts";
import { BOT_CAP_DSH_TIMELINE_READ } from "./bot-dsh-timeline.ts";
import { BOT_DSH_CONFIG } from "./bot-dispatch-config.ts";
import { type DshWorkPending } from './work-pending.ts';
import { type DshWorkSettlement } from './work-observation.ts';
export declare const BOT_DSH_PATH: "/mobile/bot-v1";
export declare const BOT_CAP_DSH_DISPATCH: "bot/v1/dsh-dispatch";
export declare const PLATFORM_APP_BOT_DSH_HOSTS_PATH: "/api/v1/app/bot-dsh/hosts";
export declare const PLATFORM_APP_BOT_DSH_GRANTS_PATH: "/api/v1/app/bot-dsh/grants";
export declare const PLATFORM_BOT_NODE_DSH_LEASES_PATH: "/api/v1/bot-nodes/dsh-leases";
export declare const BOT_DSH_MAX_HOSTS = 256;
export declare const BOT_DSH_MAX_RECEIPTS_PER_TURN = 8;
export declare const BOT_DSH_OBSERVE: "coord/observe-v1";
export declare const BOT_DSH_OBSERVE_HEADER: "x-cetus-observe";
export declare const BOT_DSH_WORK_OBSERVE: "coord/work-observe-v1";
export declare const BOT_DSH_WORK_OBSERVE_HEADER: "x-cetus-work-observe";
export declare const BOT_DSH_WORK_DETAIL = "work/detail-v1";
export declare const BOT_DSH_WORK_DETAIL_HEADER = "x-cetus-work-detail";
export declare const BOT_DSH_TIMELINE_HEADER: "x-cetus-dsh-timeline-read";
export declare const BOT_DSH_KNOWLEDGE: "knowledge/host-v1";
export declare const BOT_DSH_KNOWLEDGE_HEADER: "x-cetus-knowledge-host";
export declare const BOT_DSH_KNOWLEDGE_METHOD: "knowledge/host";
export declare const BOT_DSH_METHODS: readonly ["workspace/list", "session/list", "session/list/page", "session/search", "session/history", "session/activity", "session/settings/get", "pending/snapshot", "session/create", "session/send", "session/stop", "personal/control", "coord/observe", "session/timeline/summary", "session/timeline/locate"];
export type BotDshMethod = typeof BOT_DSH_METHODS[number];
interface HostLabel {
    readonly hostId: string;
    readonly displayName: string;
    readonly displayAlias: string | null;
}
export interface BotDshHostSummary extends HostLabel {
    readonly grantEpoch: number;
    readonly tailnetEndpoint: string;
    /** Unpadded base64url encoding of the 32-byte SHA-256 digest. */
    readonly tlsSpkiSha256B64: string;
}
export interface BotDshHostGrantView extends HostLabel {
    readonly status: "enabled" | "revoked";
    readonly grantEpoch: number;
    readonly revision: number;
}
export interface BotDshHostsDirectory {
    readonly nodeId: string;
    readonly hosts: readonly BotDshHostGrantView[];
}
export interface BotDshGrantRequest {
    readonly nodeId: string;
    readonly hostId: string;
    readonly enabled: boolean;
    readonly expectedRevision: number;
    readonly registrationId: string;
}
export interface BotDshLeaseRequest {
    readonly accountId: string;
    readonly hostId: string;
    readonly grantEpoch: number;
}
export interface BotDshOffer {
    readonly t: "platform/bot-offer";
    readonly schemaVersion: 1;
    readonly lease: PlatformSigned<"bot-dsh-lease">;
    readonly connectionNonce: string;
    /** Present only after discovery on this pinned socket. Both proofs cover the complete offer. */
    readonly observe?: {
        capability: typeof BOT_DSH_OBSERVE;
        scopeDigest: string;
    };
    readonly timeline?: {
        capability: typeof BOT_CAP_DSH_TIMELINE_READ;
        scopeDigest: string;
    };
    readonly knowledge?: {
        capability: typeof BOT_DSH_KNOWLEDGE;
        scopeDigest: string;
    };
    readonly config?: {
        capability: typeof BOT_DSH_CONFIG;
        configLease: PlatformSigned<"bot-dsh-config-lease">;
        scopeDigest: string;
    };
}
export interface BotDshChallenge {
    readonly t: "platform/bot-challenge";
    readonly schemaVersion: 1;
    readonly nonce: string;
    readonly hostProof: string;
}
export interface BotDshHello {
    readonly t: "platform/bot-hello";
    readonly schemaVersion: 1;
    readonly botNodeProof: string;
}
export type BotDshBridgeReply = BotDshChallenge | {
    readonly t: "platform/bot-accepted";
    readonly schemaVersion: 1;
    readonly observe?: typeof BOT_DSH_OBSERVE;
    readonly timeline?: typeof BOT_CAP_DSH_TIMELINE_READ;
    readonly config?: typeof BOT_DSH_CONFIG;
    readonly knowledge?: typeof BOT_DSH_KNOWLEDGE;
} | {
    readonly t: "platform/bot-rejected";
    readonly schemaVersion: 1;
    readonly code: string;
};
export interface BotDshOnlineHost extends HostLabel {
    readonly online: boolean;
}
export type BotDshConnectionRequest = {
    readonly action: "list";
} | {
    readonly action: "toggle";
    readonly botEnabled: boolean;
};
export interface BotDshConnectionView {
    readonly botEnabled: boolean;
    readonly hosts: readonly BotDshOnlineHost[];
}
export interface BotDshDispatchReceipt {
    readonly hostId: string;
    readonly hostName: string;
    readonly sessionId: string;
    readonly workspaceName: string;
}
/** Canonical pinned Bridge target. Relay mode adds a DNS-only constraint at the dialer. */
export declare function parseBotDshEndpoint(value: unknown): string | null;
export declare const checkBotDshHostSummary: (v: unknown) => boolean;
export declare const parseBotDshHostGrantView: (v: unknown) => BotDshHostGrantView | null;
export declare const parseBotDshHostsDirectory: (v: unknown) => BotDshHostsDirectory | null;
export declare const parseBotDshGrantRequest: (v: unknown) => BotDshGrantRequest | null;
export declare const parseBotDshLeaseRequest: (v: unknown) => BotDshLeaseRequest | null;
export declare function parseBotDshSignedLease(v: unknown): PlatformSigned<"bot-dsh-lease"> | null;
export declare const parseBotDshOffer: (v: unknown) => BotDshOffer | null;
export declare function isBotDshAccepted(v: unknown, observe: boolean, timeline?: boolean, config?: boolean, knowledge?: boolean): boolean;
/** One exact request has one current snapshot. No event history or continuation cursor is exposed. */
export interface DshObserveRequest {
    sessionId: string;
    requestId: string;
}
export interface DshObserveRecord {
    sourceId: string;
    requestId: string;
    runId: string;
    revision: number;
    at: number;
    kind: 'bound' | 'running' | 'turn_end' | 'failed' | 'cancelled';
}
export interface DshObserveReply {
    records: [DshObserveRecord];
    resetRequired: false;
}
export declare const parseDshObserveRequest: (v: unknown) => DshObserveRequest | null;
/** Optional on a socket which admitted both observation and Timeline. No file or task text. */
export interface DshWorkObserveRequest extends DshObserveRequest {
    work: {
        botId: string;
        spaceId: string;
        threadId: string;
        workspaceId: string;
        botGrantEpoch: number;
        switchRevision: number;
        detail?: true;
    };
}
export interface DshWorkObserveRecord extends DshObserveRecord {
    checklist?: {
        passed: number;
        total: number;
        truncated: false;
    };
    pending?: DshWorkPending[];
    settlement?: DshWorkSettlement;
}
export declare const parseDshWorkObserveRequest: (v: unknown) => DshWorkObserveRequest | null;
export declare const parseDshObserveReply: (v: unknown) => DshObserveReply | null;
export declare const parseDshWorkObserveReply: (v: unknown, detail?: boolean) => {
    records: [DshWorkObserveRecord];
    resetRequired: false;
} | null;
export declare const parseBotDshChallenge: (v: unknown) => BotDshChallenge | null;
export declare const parseBotDshHello: (v: unknown) => BotDshHello | null;
/** Bind each proof to its direction, the exact lease and client nonce in the offer, and a fresh host nonce. */
export declare function botDshProofSigningBytes(role: "host-proof" | "bot-node-proof", offerDigest: string, hostNonce: string): Uint8Array;
export declare function parseBotDshConnectionRequest(v: unknown): BotDshConnectionRequest | null;
export declare const parseBotDshConnectionView: (v: unknown) => BotDshConnectionView | null;
export declare const checkBotDshDispatchReceipt: (v: unknown) => boolean;
export declare const parseBotDshDispatches: (v: unknown) => readonly BotDshDispatchReceipt[] | null;
export {};
