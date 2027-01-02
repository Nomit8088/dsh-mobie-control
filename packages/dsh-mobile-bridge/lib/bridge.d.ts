import { type OutboundFrame } from "@dsh-mobile/protocol";
import { type DshTimelineBinding, type HostPolicySnapshot } from "@dsh-mobile/protocol";
import { TerminalBridgeService } from "./terminal.ts";
import { type MobileInteractionsService } from "./plugin-interactions.ts";
import { FileService } from "./files.ts";
import { PendingManager } from "./pending.ts";
import { SessionService, type SessionControllerLike } from "./sessions.ts";
import { WorkspaceService } from "./workspaces.ts";
import { type BridgeConfig, type HostDescriptor } from "./types.ts";
import { type BindChannel, type BindProof, type TaskCommand, type TaskReceipt } from "@dsh-mobile/protocol/task-journal";
import { CordisTaskHost } from "./task-cordis-host.ts";
import { type SyntheticTaskResourceAssembly } from "./task-resource-adapter.ts";
import { type PlatformPlaneOptions } from "./platform-plane.ts";
import { platformBusinessEndpointReport, preExecuteAdapter } from "./bridge-rpc-helpers.ts";
export { preExecuteAdapter, platformBusinessEndpointReport };
export interface BridgeTaskCommands {
    run(command: TaskCommand, payload: unknown, statusOnly: boolean, recheck: () => void, actor?: Readonly<Record<string, unknown>>): Promise<TaskReceipt | null>;
    /** Optional negotiated pre-create refusal. Only used when the connection also negotiated task.bindRefusal/v1. */
    runNegotiatedBind?(command: TaskCommand, payload: unknown, statusOnly: boolean, recheck: () => void, actor: Readonly<Record<string, unknown>>, channel: BindChannel): Promise<TaskReceipt | BindProof | null>;
}
type BridgeTestOptions = Pick<PlatformPlaneOptions, "coordinatedTest" | "transport" | "clock" | "now" | "taskWrites"> & {
    taskBindingVerifier?: (actor: Readonly<Record<string, unknown>>, taskId: string, sessionId: string) => boolean;
    timelineBindingVerifier?: (binding: DshTimelineBinding) => boolean;
    /** Synthetic resource adapter, never supplied by the plugin entry. */
    taskResources?: Omit<SyntheticTaskResourceAssembly, "workspaceRegistry" | "host" | "agents">;
};
export declare const TASK_CONTEXT_LIMITS: {
    readonly contexts: 8;
    readonly perAccountNode: 2;
    readonly bytes: number;
    readonly accountNodeBytes: number;
    readonly partBytes: number;
    readonly maxParts: number;
    readonly ttlMs: 120000;
};
interface WebEntry {
    label: string;
    url: string;
    open: boolean;
}
/** Use the same scoped contribution as dsh web. Never log an entry or forward it to another origin. */
export declare function ownerEntry(ctx: BridgeContext, server: object, origin: string): string;
export interface BridgeContext {
    sessionController: SessionControllerLike;
    userQuestions: {
        answer(agent: unknown, callId: string, answer: unknown): boolean;
    };
    /** Host service used by the internal owner event client. */
    webServer: {
        getOrigin(): string;
    };
    connection: object;
    emit(server: object, event: "webserver/entry-url", origin: string, entries: WebEntry[]): void;
    logger: {
        info(message: string): void;
        warn(message: string): void;
        error(message: string): void;
    };
    /** Cordis event listener: `dispose` for lifecycle, `tools/pre-execute` for the DSH approval hook. */
    on(event: string, handler: (...args: never[]) => unknown, options?: {
        prepend?: boolean;
    }): void;
    /**
     * Optional-service lookup (cordis `ctx.get`). Workspace services exist only on
     * hosts composing the web app (implementation-facts.md §L9), so they are
     * resolved lazily by name instead of being declared in `inject` — declaring
     * them would stop the plugin from loading on profiles without them.
     */
    get(name: string): unknown;
    /** Cordis owns this service until its disposer or the bridge fiber unloads. */
    provide?(name: "mobileInteractions", value: MobileInteractionsService): () => void;
}
export declare class Bridge {
    private readonly sessionAttachments;
    private readonly activity;
    private readonly collaboration;
    private readonly sessionReferences;
    private readonly goals;
    private readonly schedules;
    private readonly pluginInteractions;
    private pluginInteractionsProvided;
    private readonly pluginSessionAgents;
    private readonly ctx;
    private readonly controller;
    private readonly config;
    private readonly dataDir;
    private store;
    private sessions;
    /** Cold-title recovery for historical sessions without a cached projection. */
    private titleSummaries;
    private attachments;
    private files;
    private taskExports;
    private filePreviews;
    private deviceTools;
    private deviceControl;
    private notifications;
    private push;
    private pendingFreshness;
    private owner;
    private pending;
    private workspaces;
    private workspaceManagement?;
    private controls;
    private commandCatalog;
    private transport;
    private irohTransport;
    private platformPlane;
    private stopEnvironmentSync?;
    private stopEnvironmentSetup?;
    private stopHostSkills?;
    private skillLibraryResolution?;
    private readonly nas;
    private readonly knowledgeHost;
    private admin;
    private direct?;
    private unregisterDirect?;
    private readonly directPending;
    private localOrigin?;
    /** Bearer token guarding every /admin/* route (docs/shared/security.md). */
    private adminToken;
    private hostIdentity;
    private hostId;
    private hostName;
    private hostBootId;
    private wsUrl;
    private maintenanceTimer;
    private ownerRetryTimer;
    private shutdownDisposers;
    private stopped;
    private started;
    private readonly recentLogs;
    private readonly responseFences;
    private sessionLifetimes;
    private readonly turnDiffs;
    private workspaceReview;
    private devPreview;
    private readonly forge;
    private readonly terminal;
    private boundBridgePort;
    private boundAdminPort;
    private readonly platformTest?;
    private readonly taskCommands?;
    private readonly taskContexts;
    private readonly taskInventory?;
    private cordisTaskHost;
    private taskResourceAdapter;
    constructor(ctx: BridgeContext, config: BridgeConfig, platformTest?: BridgeTestOptions, inventory?: Bridge["taskInventory"], taskCommands?: BridgeTaskCommands);
    get hostDescriptor(): HostDescriptor;
    /** Host-local dependencies only. Admission and every publication still require a live domain and device grant. */
    personalDependencies(): Readonly<{
        ctx: BridgeContext;
        controller: SessionControllerLike;
        sessions: SessionService;
        workspaces: WorkspaceService;
        dataDir: string;
        readonly files: FileService | undefined;
        readonly terminal: TerminalBridgeService | undefined;
        readonly pending: PendingManager | undefined;
        readonly ownerReady: boolean;
        onPending(listener: (frame: OutboundFrame, sessionId: string) => void): () => void;
        enableLocal: () => void;
        disableLocal: () => Promise<void>;
        domain: () => Promise<import("./personal-domain.ts").PersonalDomain>;
    }>;
    start(): Promise<void>;
    private initFiles;
    private initPending;
    private startAdmin;
    private initializeStore;
    private startOwnerWithRetry;
    private bindProviderOnce;
    /**
     * Build and start the platform plane when a trusted public HTTPS origin is
     * configured. Trust bootstrap is best-effort: a network failure halts new
     * platform authorization (the handshake then rejects with
     * `authority/unavailable`); it never prevents the `/mobile/v3` transport
     * from starting (upgrades then answer 503 until a provider is verified).
     */
    private startPlatformPlane;
    private get taskDiscoveryConfigured();
    private get taskDiscoveryEnabled();
    private get taskWritesEnabled();
    private get taskModeActive();
    /** Bind refusal is advertised only when the configured writer can take a negotiated pre-create decision. */
    private get bindRefusalEnabled();
    private runTaskCommand;
    private get activeTaskInventory();
    private handleTaskRequest;
    /** Number of currently buffered chunked task contexts in memory (diagnostics/tests). */
    get activeTaskContextCount(): number;
    /** Active Bridge-native Plan 1 CordisTaskHost when task mode is configured (diagnostics/tests). */
    /**
     * M1-C: compose the P5 resource adapter from the synthetic test injection, adding the in-process DSH observer.
     * Undefined without the injection (the plugin entry never passes one). Throws when the assembly is refused.
     */
    private composeTaskResourceClaims;
    get activeCordisTaskHost(): CordisTaskHost | undefined;
    /** Immediately purge buffered task contexts whose grant or policy revision is no longer active. */
    reconcileTaskContexts(policy?: HostPolicySnapshot | null): number;
    private taskContextKey;
    private dropTaskContext;
    private scheduleTaskContextExpiry;
    private taskTrustedNow;
    /** Remaining lease/policy time on the trusted clock, projected onto the monotonic clock (never local wall clock). */
    private taskContextDeadlines;
    private putTaskContext;
    private takeTaskContext;
    private personalHost?;
    private dispatchConfig?;
    private dispatchWatch?;
    private observations?;
    private observationHost;
    personalAuthorized(scope: string, botId: string): boolean;
    private timelineBindingAllowed;
    private timelineOwnerAllowed;
    private workObservationScope;
    private get dispatchConfigRoute();
    private checkDispatchRoute;
    private dispatchHostDeps;
    private handleBotDshRequest;
    private handleRequest;
    private handleNasRequest;
    private notificationConnectionCurrent;
    private readyRegistrations;
    private readyAccounts;
    private enqueuePush;
    private publishPendingReminder;
    private platformCurrent;
    private platformActor;
    private platformCanRead;
    private platformSessionFence;
    private platformListScope;
    private retireSessionRecipient;
    private registerWorkspaceLifecycle;
    private sessionLifetime;
    /** Pin exactly the host, effective roots and physical directory checked for this operation. */
    private captureLocalScope;
    private forkLocalSession;
    private createLocalSession;
    private canListSessionReferences;
    private canUseForge;
    private canUseTerminal;
    private collaborationRejection;
    private managementMethods;
    private platformCapabilities;
    private handleSharedBusiness;
    /**
     * Look up an optional Host service by name. Returns undefined when the profile
     * does not compose it; never throws (a missing optional service is a normal
     * deployment shape, not an error).
     */
    private optionalService;
    /**
     * Capabilities this host can actually serve. `workspace/list` is conditional
     * (protocol §3.5): a profile without a workspace controller must not advertise
     * it, so the phone falls back to a flat list instead of calling a dead method.
     */
    private deviceConnection;
    private capabilities;
    /**
     * Identity every attachment operation is scoped to (protocol §5.10.2). The
     * transport only calls request handlers on authenticated connections, but the
     * guard keeps an unauthenticated path from reaching the staging
     * area with an empty scope.
     */
    private connectionScope;
    /**
     * Resolve `session/send` content into DSH prompt parts. A host with no
     * attachment service (or before start in tests) still accepts text-only sends,
     * but never an attachment reference it cannot map.
     */
    private resolveSendContent;
    private requireAttachments;
    private onConnectionClosed;
    private initializePluginInteractions;
    private scheduleCapabilityAvailable;
    private interactionGuard;
    private pluginSessionGuard;
    private previewContext;
    private requireFilePreviews;
    private requireFiles;
    /** One export service per FileService, so the bounded digest cache survives across chunk requests. */
    private requireTaskExports;
    private requireDeviceTools;
    private requireCommandCatalog;
    /** A live session and a not-yet-created draft are different skill scopes. */
    private skillListRequest;
    private requireControls;
    private withListInvalidation;
    private requireSessions;
    private requireWorkspaces;
    /**
     * Decide which Workspace a new session joins (protocol §5.9.2), in order:
     *  1. an explicit `workspaceId` from the phone;
     *  2. an explicit `cwd` (the caller opted out of grouping by naming a path);
     *  3. `allowUngrouped:true` — an explicit request to stay ungrouped;
     *  4. the bridge-configured default Workspace;
     *  5. nothing, which lands the session in Ungrouped.
     *
     * Step 4 fails loudly (`workspace/default-unavailable`) rather than silently
     * falling through to Ungrouped: a broken host configuration must not look like
     * normal operation.
     */
    private resolveCreateWorkspace;
    private requirePending;
    /** Redacted personal skill library status for /debug and the owner Web panel (always present, never carries paths/tokens). */
    skillLibraryStatus(): unknown;
    adminDebug(): Record<string, unknown>;
    private adminInfo;
    private log;
    stop(): Promise<void>;
}
