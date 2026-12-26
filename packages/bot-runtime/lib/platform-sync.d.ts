import { type BotLocalReviewStatus, type BotNodePolicySnapshot, type BotDshConfigLeasePair, type BotDshConfigLeaseRequest, type BotTaskDirectoryRequest, type BotTaskLeaseRequest, type BotGroupPushEventRequest, type BotGroupPushEventResponse, type BotTaskPushCapabilitiesRequest, type BotTaskPushCapabilitiesResponse, type BotDshLeaseRequest, type BotDescriptor, type BotNodeCapabilitiesReport, type UpgradeObservation, type BotNodeControlPollResponse, type BotNodeRegisterResponse, type BotNodeReportResponse, type BotNodeUsageReportResponse, type BotPushEventRequest, type BotPushEventResponse, type PlatformTime, type TrustKeyset } from "@dsh-mobile/protocol";
import { type BotAdmissionController, type BotSessionActor, type Ed25519KeyPair, type PolicyApplyDiff } from "./admission.ts";
import type { BotRuntimeConfig } from "./config.ts";
import { type BotLedger, type PersonalBotDefinition } from "./ledger.ts";
import type { BotModelCatalogManager } from "./model-catalog.ts";
export interface BotPlatformSyncOptions {
    readonly config: BotRuntimeConfig;
    readonly nodeKeyPair: Ed25519KeyPair;
    readonly ledger: BotLedger;
    readonly admission: BotAdmissionController;
    readonly modelCatalog?: BotModelCatalogManager;
    readonly getNodeCapabilities?: () => BotNodeCapabilitiesReport;
    readonly getUpgradeObservation?: () => UpgradeObservation;
    readonly getReviewStatus?: (nodeEpoch: number, sampledAt: number) => BotLocalReviewStatus;
    readonly runtimeVersion?: string;
    readonly pollWaitMs?: number;
    readonly initialRetryMs?: number;
    readonly maxRetryMs?: number;
    readonly trustRefreshIntervalMs?: number;
    /**
     * Optional HTTP loopback target URL (e.g. `http://127.0.0.1:8444`) used when
     * communicating with a local Gateway listener behind loopback while preserving
     * the canonical `Host` header of `config.platformOrigin`.
     */
    readonly gatewayLoopbackUrl?: string;
    readonly getWallClockMs?: () => number;
    readonly getMonotonicMs?: () => number;
    readonly onPolicyApplied?: (diff: PolicyApplyDiff) => Promise<void> | void;
    readonly onLoginRevoked?: (revocation: {
        readonly loginSessionId: string;
        readonly accountId: string;
        readonly operationId: string;
    }) => Promise<void> | void;
    readonly onPersonalDefinition?: (definition: PersonalBotDefinition) => Promise<BotDescriptor | null> | BotDescriptor | null;
    readonly onSyncError?: (error: unknown, phase: string) => void;
}
export declare class PlatformSyncHttpError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message?: string);
}
/**
 * Gateway control-plane synchronizer for a standalone `bot-runtime` node:
 * - Follows the unified root-signed trust bundle (`GET /api/v1/trust/keys`) and signed time
 *   (`POST /api/v1/trust/time`).
 * - Registers node identity (`POST /api/v1/bot-nodes/register`) and reports
 *   strictly sanitized Bot catalog (`POST /api/v1/bot-nodes/report`).
 * - Runs persistent long-poll (`GET /api/v1/bot-nodes/control`) and idempotent
 *   ACK (`POST /api/v1/bot-nodes/control-acks`), always persisting policy /
 *   revocations and enforcing runtime cuts BEFORE ACKing Gateway.
 * - Exposes `publishPushEvent` (`POST /api/v1/bot-nodes/push/events`) with the
 *   same single-use challenge Ed25519 proof authentication.
 */
export declare class BotPlatformSync {
    #private;
    get registeredEpoch(): number | null;
    get observationReported(): boolean;
    get hasBackgroundWork(): boolean;
    constructor(options: BotPlatformSyncOptions);
    /** Skills this node's Bots may start on a computer. `unknown` until the Gateway answers, and after any failure. */
    skillInventory(): import("./managed-skills.ts").BotSkillInventory;
    managedSkills(): import("@dsh-mobile/protocol/skill-consumer").ManagedSkill[];
    /** Tombstones of completed removals, used to keep removed names reserved. */
    removedManagedSkills(): import("@dsh-mobile/protocol/skill-consumer").RemovedSkill[];
    syncSkillsOnce(): Promise<void>;
    get isRunning(): boolean;
    get nodeApproved(): boolean;
    private sampleClock;
    /**
     * Computes trusted platform time from the current signed anchor and monotonic clock.
     * Fails closed (`trusted: false`) before bootstrap or on clock rollback.
     */
    getTrustedTime(): PlatformTime;
    private requestJson;
    /**
     * Synchronizes the unified root-signed trust bundle (`GET /api/v1/trust/keys`): DSH leaf keys sign
     * platform time, Bot leaf keys sign Bot leases, policies, revocations and personal commands.
     * No trusted clock is needed, so a node that was offline past its document expiry recovers.
     */
    syncKeysets(signal?: AbortSignal): Promise<{
        keyset: TrustKeyset;
    }>;
    /**
     * Obtains a freshly signed platform timestamp from `POST /api/v1/trust/time`,
     * verifies it against `PlatformKeyset`, updates the monotonic high-water mark
     * in `ledger.sqlite`, and returns trusted time.
     */
    syncTrustedTime(signal?: AbortSignal): Promise<PlatformTime>;
    bootstrapTrust(signal?: AbortSignal): Promise<void>;
    private authenticatedNodeRequest;
    /** Read only Gateway observations. No host connection, dispatch lease or cached fallback. */
    listEnvironments(session: BotSessionActor, input: unknown, signal: AbortSignal): Promise<import("@dsh-mobile/protocol").EnvironmentSummaryList>;
    private taskAuthority;
    taskDirectory(input: BotTaskDirectoryRequest, signal: AbortSignal, reauthorize: () => void): Promise<import("@dsh-mobile/protocol").BotTaskSignedDirectory>;
    issueTaskLease(input: BotTaskLeaseRequest, signal: AbortSignal, reauthorize: () => void): Promise<import("@dsh-mobile/protocol").BotTaskSignedLease>;
    issueDshLease(body: BotDshLeaseRequest, signal: AbortSignal): Promise<{
        schemaVersion: 1;
        purpose: "bot-dsh-lease";
        issuer: string;
        audience: import("@dsh-mobile/protocol").PlatformAudience;
        kid: string;
        payload: import("@dsh-mobile/protocol").BotDshLease;
        signature: string;
    }>;
    /**
     * Request a paired ordinary + config lease in one Gateway authorization snapshot.
     * Both signatures and cross-lease digest bindings are verified before returning.
     */
    issueDshConfigLeasePair(body: BotDshConfigLeaseRequest, signal: AbortSignal): Promise<BotDshConfigLeasePair>;
    registerNode(signal?: AbortSignal): Promise<BotNodeRegisterResponse>;
    private observeRuntime;
    reviewControlCurrent(policy: BotNodePolicySnapshot): boolean;
    triggerReviewReport(): void;
    private reportReviewStatus;
    reportCatalog(signal?: AbortSignal, force?: boolean): Promise<BotNodeReportResponse | null>;
    private reportCatalogOnce;
    /**
     * Notifies the synchronizer that the local model pool or node capabilities changed
     * (for example after a periodic Magpie `/v1/models` refresh) and schedules an immediate re-report.
     */
    triggerCatalogReport(): void;
    /**
     * Reports today's UTC sanitized account usage counters to Gateway for display in the console.
     * Contains strictly numeric counts — zero conversation text, prompts, URLs, or model outputs.
     */
    reportUsage(signal?: AbortSignal, force?: boolean): Promise<BotNodeUsageReportResponse | null>;
    scheduleUsageReport(): void;
    private processDelivery;
    pollOnce(waitMs?: number, signal?: AbortSignal): Promise<BotNodeControlPollResponse>;
    private processPersonalCommand;
    syncPersonalOnce(signal?: AbortSignal): Promise<void>;
    private exchangePersonal;
    taskPushCapabilities(request: BotTaskPushCapabilitiesRequest, signal?: AbortSignal): Promise<BotTaskPushCapabilitiesResponse>;
    publishPushEvent(request: BotPushEventRequest, signal?: AbortSignal): Promise<BotPushEventResponse>;
    publishGroupPushEvent(request: BotGroupPushEventRequest, signal?: AbortSignal): Promise<BotGroupPushEventResponse | null>;
    private sleep;
    start(): void;
    stop(): Promise<void>;
    private runLoop;
}
