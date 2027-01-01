import { type DshWorkObserveRecord, type DshOriginalFilesArgs, type BotDispatchRoute, type BotDshConfigLeasePair, type BotDshConfigLeaseRequest, type DshConfigCatalogArgs, type DshConfigInspectArgs, type DshConfigInspectReply, type DshConfigOpenArgs, type DshConfigOpenReply, type DshConfigSendArgs, type DshConfigSendReply, type DshDispatchChangedEvent, type DshDispatchUnwatchArgs, type DshDispatchWatchArgs, type DshObserveRecord, type PersonalHostRequest, type PersonalHostReply, type KnowledgeHostRequest, type KnowledgeHostReply, type BotDshConnectionRequest, type BotDshConnectionView, type BotDshDispatchReceipt, type BotDshHostSummary, type BotDshLeaseRequest, type BotTaskMethod, type PlatformSigned, type DshTimelineBinding, type DshTimelineObservation, type DispatchCatalog } from "@dsh-mobile/protocol";
import { type BotAdmissionController, type BotSessionActor, type Ed25519KeyPair } from "./admission.ts";
import type { DshDialer } from "./dsh-transport.ts";
import type { BotDshDispatchAttemptRecord, BotLedger } from "./ledger.ts";
import type { BotPlatformSync } from "./platform-sync.ts";
import { type TaskAction, type TaskCandidate, type TaskFilter, type TaskScope } from "./task-context.ts";
/** Keep snippets textual and bounded. Remove common secret formats before truncating. */
export declare function redactDshText(value: unknown, max: number): string;
export type DshReadRequest = {
    action: "list_hosts";
} | {
    action: "preflight_dispatch";
    hostId?: string;
    hostQuery?: string;
    workspaceId?: string;
    workspaceQuery?: string;
    sessionId?: string;
} | {
    action: "list_workspaces";
    hostId: string;
} | {
    action: "list_sessions";
    hostId: string;
    workspaceId?: string;
} | {
    action: "get_session_summary";
    hostId: string;
    sessionId: string;
} | {
    action: "get_timeline_summary";
    hostId: string;
    sessionId: string;
} | {
    action: "get_model_catalog";
    hostId: string;
    workspaceId: string;
    sessionId?: string;
};
export type DshWriteRequest = {
    action: "create_and_send";
    hostId: string;
    workspaceId?: string;
    cwd?: string;
    instruction: string;
    title?: string;
} | {
    action: "send_to_session";
    hostId: string;
    sessionId: string;
    instruction: string;
} | {
    action: "stop";
    hostId: string;
    sessionId: string;
};
export interface DshPreflightEvent {
    readonly hostsMs: number;
    readonly workspacesMs?: number;
    readonly sessionsAndCatalogMs?: number;
    readonly hostCandidates: number;
    readonly workspaceCandidates?: number;
    readonly partial: boolean;
    readonly warnings: readonly string[];
}
export interface DshTimelineReadRequest {
    readonly hostId: string;
    readonly grantEpoch: number;
    readonly switchRevision: number;
    readonly taskId: string;
    readonly attemptId: string;
    readonly sourceRef: string;
    readonly binding: DshTimelineBinding;
}
export interface DshPreparedTarget {
    readonly host: BotDshHostSummary;
    readonly switchRevision: number;
    readonly targetDigest: string;
    readonly workspaceId: string | null;
    readonly workspaceName: string;
    readonly sessionId: string | null;
    readonly sessionName: string | null;
}
export interface DshDispatchWatchHandle {
    watch(args: DshDispatchWatchArgs): Promise<void>;
    unwatch(args: DshDispatchUnwatchArgs): Promise<void>;
    close(): void;
    readonly closed: Promise<void>;
}
type LeaseIssuer = (input: BotDshLeaseRequest, signal: AbortSignal) => Promise<PlatformSigned<"bot-dsh-lease">>;
type ConfigLeasePairIssuer = (input: BotDshConfigLeaseRequest, signal: AbortSignal) => Promise<BotDshConfigLeasePair>;
/** Every method a task write needs, including chunked context upload. Discovery alone never confers execution authority. */
export declare const DSH_TASK_WRITE_METHODS: readonly BotTaskMethod[];
/** Keep host-reported actions only with the node switch on and a signed directory advertising every write method.
 * The result is the ordered intersection with the node's own allowance. Unknown names are dropped. */
export declare function enforceableTaskActions(enabled: boolean, capabilities: readonly string[] | undefined, reported: unknown, allowed?: readonly TaskAction[]): TaskAction[];
export declare class BotDshDispatch {
    #private;
    private readonly options;
    get hasActiveOperation(): boolean;
    constructor(options: {
        canDispatch?: () => boolean;
        admission: BotAdmissionController;
        ledger: BotLedger;
        nodeKeyPair: Ed25519KeyPair;
        issueLease: LeaseIssuer;
        dial: DshDialer;
        issueConfigLeasePair?: ConfigLeasePairIssuer;
        taskSync?: () => BotPlatformSync | null | undefined;
        /** Node configuration only. Never derived from a peer, a phone request or a host report. */
        taskWrites?: boolean;
        /** Actions this node permits for task writes. Defaults to inspect only. */
        taskActions?: readonly TaskAction[];
        /** Runs after every enforcePolicy() (policy apply, login revocation, DSH switch toggle). Errors are ignored. */
        onEnforcePolicy?: () => void;
        /** Authoritative Runtime ledger projection. Missing authority denies Timeline reads. */
        timelineProjection?: (session: BotSessionActor, request: DshTimelineReadRequest) => boolean;
    });
    discoverTasks(session: BotSessionActor, scope: TaskScope, filter: TaskFilter, authorize: () => void, parentSignal?: AbortSignal): Promise<{
        hostId: string;
        projectId: string;
        versionFamily: string;
        workspaceId: string;
        title: string;
        registered: boolean;
        archived: boolean;
        online: boolean;
        environmentRevision: number;
        catalogRevision: number;
        grantEpoch: number;
        policyRevision: number;
        switchRevision: number;
        enforceableActions: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[];
        skillIds: string[];
        connectorRevisions: Record<string, number>;
        sessionId?: string | undefined;
        skillDigest?: string | undefined;
        running?: boolean | undefined;
        updatedAt?: number | undefined;
        expiresAt?: number | undefined;
    }[]>;
    private hosts;
    usable(session: BotSessionActor): boolean;
    /**
     * Resolve the authoritative Timeline space scope for this authenticated Bot session.
     * Requires an approved, enabled DSH dispatch connection (`usable(session)`).
     * Explicit `managedSkillSpaceId` takes precedence; otherwise an exclusive personal Bot
     * derives a deterministic private space strictly for DSH task/attempt/timeline isolation
     * without granting any managed-skills or cross-Bot access.
     */
    resolveTimelineSpaceId(session: BotSessionActor): string | undefined;
    /** Local policy snapshot only. Never dial a host to decide whether to expose a tool. */
    turnGrant(session: BotSessionActor): {
        revision: number;
        hosts: {
            hostId: string;
            grantEpoch: number;
        }[];
    } | undefined;
    canSee(session: BotSessionActor, hostId: unknown): boolean;
    /** Return the currently authorized grant epoch for `hostId`, or undefined if revoked/unavailable. */
    grantEpochForHost(session: BotSessionActor, hostId: string): number | undefined;
    /**
     * Synchronous cached reachability for `hostId` from the last `list_hosts` probe. Never dials.
     * Returns undefined when no unexpired probe exists for the current grant, endpoint and TLS key,
     * so a host is never reported offline without a probe.
     */
    cachedHostOnline(session: BotSessionActor, hostId: string): boolean | undefined;
    /**
     * Track an in-flight managed task operation (`bot/task/send` or `bot/task/status`) so
     * `enforcePolicy()`, switch toggles, revocation, or shutdown immediately abort its TLS channel.
     */
    trackTaskOperation<T>(authorize: () => void, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
    /** Synchronously verify that the private task scope, host grant epoch, and trusted target window still hold. */
    matchesAuthorizedTarget(session: BotSessionActor, target: Pick<TaskCandidate, "hostId" | "grantEpoch" | "switchRevision" | "expiresAt">): boolean;
    private settings;
    private target;
    personalEpoch(session: BotSessionActor, hostId: string): string;
    personal(session: BotSessionActor, hostId: string, request: PersonalHostRequest, signal: AbortSignal, expected?: string): Promise<PersonalHostReply>;
    /** The node binds the preview to its connection. Re-check the signed space and host grants at every socket fence. */
    knowledgeHost(session: BotSessionActor, hostId: string, request: KnowledgeHostRequest, signal?: AbortSignal, check?: () => void): Promise<KnowledgeHostReply>;
    enforcePolicy(): void;
    close(): void;
    status(session: BotSessionActor): {
        enabled: boolean;
        count: number;
    };
    connection(session: BotSessionActor, request: BotDshConnectionRequest, signal: AbortSignal): Promise<BotDshConnectionView>;
    private listHosts;
    get supportsDispatchConfig(): boolean;
    /** Synchronously return authorized hosts for CET-055 option enumeration (never dials). */
    authorizedHosts(session: BotSessionActor): readonly BotDshHostSummary[];
    /** Current switch revision for CET-055 preview binding (never dials). */
    switchRevision(session: BotSessionActor): {
        enabled: boolean;
        revision: number;
    };
    /** Read-only catalog call over `dispatch/config-v1` (never wakes cold sessions). */
    configCatalog(session: BotSessionActor, args: DshConfigCatalogArgs, signal: AbortSignal, expectedGrantEpoch?: number, expectedSwitchRevision?: number): Promise<{
        catalog: DispatchCatalog;
        policyRevision: number;
        grantEpoch: number;
        switchRevision: number;
    }>;
    /** Durable session creation over `dispatch/config-v1` (caller MUST persist reservation before calling). */
    configOpen(session: BotSessionActor, args: DshConfigOpenArgs, signal: AbortSignal, expectedGrantEpoch?: number, expectedSwitchRevision?: number): Promise<DshConfigOpenReply>;
    /** Configure + single `prompt(mode:'queue')` over `dispatch/config-v1`. */
    configSend(session: BotSessionActor, args: DshConfigSendArgs, signal: AbortSignal, expectedGrantEpoch?: number, expectedSwitchRevision?: number, queue?: boolean): Promise<DshConfigSendReply>;
    originalFiles(session: BotSessionActor, hostId: string, args: DshOriginalFilesArgs, signal: AbortSignal): Promise<import("@dsh-mobile/protocol").DshOriginalFilesReply>;
    /** Pure read-only inspection & evidence pagination over `dispatch/config-v1`. */
    configInspect(session: BotSessionActor, hostId: string, route: BotDispatchRoute, args: DshConfigInspectArgs, signal: AbortSignal, queue?: boolean): Promise<DshConfigInspectReply>;
    private withHost;
    /**
     * Open a bounded, lease-fenced watch socket for zero-content `dispatch/changed` hints.
     * Returns `null` when the peer Bridge does not advertise `dispatch/watch-v1` (caller falls back to polling).
     */
    openDispatchWatch(session: BotSessionActor, hostId: string, route: BotDispatchRoute, parentSignal: AbortSignal, onEvent: (event: DshDispatchChangedEvent) => void): Promise<DshDispatchWatchHandle | null>;
    observe(session: BotSessionActor, target: {
        hostId: string;
        grantEpoch: number;
        switchRevision: number;
        sessionId: string;
        requestId: string;
    }, signal: AbortSignal, allowed?: ReadonlySet<string>): Promise<DshObserveRecord | null>;
    /** Upgrade only a read of an existing ordinary dispatch. Never retry after a denial. */
    observeWork(session: BotSessionActor, target: {
        hostId: string;
        grantEpoch: number;
        switchRevision: number;
        sessionId: string;
        requestId: string;
        workspaceId?: string;
    }, signal: AbortSignal, allowed?: ReadonlySet<string>): Promise<DshWorkObserveRecord | null>;
    private observeRequest;
    readTimelineSummary(session: BotSessionActor, request: DshTimelineReadRequest, signal: AbortSignal): Promise<DshTimelineObservation>;
    /**
     * Persist a real, independent `taskId` + `attemptId` for an accepted Bot DSH dispatch.
     * Never fabricates a space, thread, workspace or session coordinate.
     */
    recordDispatchAttempt(session: BotSessionActor, target: DshPreparedTarget, sessionId: string, requestId: string): BotDshDispatchAttemptRecord | null;
    /**
     * Discover the host session's real active Timeline tree via Bridge `session/timeline/locate`
     * and atomically register the verified projection in BotLedger. Fails closed if the Gateway
     * lease omits `policyRevision`, the Bridge rejects the capability/binding, or the session has
     * no active Timeline tree.
     */
    locateAndRegisterTimelineProjection(session: BotSessionActor, attempt: BotDshDispatchAttemptRecord, signal: AbortSignal, allowed?: ReadonlySet<string>): Promise<{
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    }>;
    /**
     * Read the real DSH Timeline summary for a session previously bound by a real Bot dispatch in this
     * authenticated scope. Never fabricates taskId, attemptId, treeId, or projection records.
     */
    observeSessionTimeline(session: BotSessionActor, hostId: string, sessionId: string, signal: AbortSignal, allowed?: ReadonlySet<string>): Promise<DshTimelineObservation>;
    private preflight;
    read(session: BotSessionActor, request: DshReadRequest, signal: AbortSignal, allowed?: ReadonlySet<string>, internal?: boolean, dispatchOptions?: boolean, onPreflight?: (event: DshPreflightEvent) => void): Promise<unknown>;
    private listWorkspaces;
    private workspaces;
    private pending;
    private sessions;
    private session;
    private sessionSummary;
    private resolveTarget;
    prepare(session: BotSessionActor, request: DshWriteRequest, signal: AbortSignal, allowed?: ReadonlySet<string>, stopText?: string): Promise<DshPreparedTarget>;
    execute(session: BotSessionActor, request: DshWriteRequest, target: DshPreparedTarget, signal: AbortSignal, consumeApproval: () => void, allowed?: ReadonlySet<string>, onCreated?: (receipt: BotDshDispatchReceipt) => void, sendRequestId?: string): Promise<BotDshDispatchReceipt | {
        accepted: true;
        sessionId: string;
    }>;
}
export {};
