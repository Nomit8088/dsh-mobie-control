import type { IncomingMessage, ServerResponse } from "node:http";
import { type MobileInteractionsService } from "./plugin-interactions.ts";
import { type SessionControllerLike } from "./sessions.ts";
import { type BridgeConfig, type HostDescriptor } from "./types.ts";
import { type PlatformPlaneOptions } from "./platform-plane.ts";
import { platformBusinessEndpointReport, preExecuteAdapter } from "./bridge-rpc-helpers.ts";
export { preExecuteAdapter, platformBusinessEndpointReport };
export interface BridgeContext {
    sessionController: SessionControllerLike;
    userQuestions: {
        answer(agent: unknown, callId: string, answer: unknown): boolean;
    };
    /**
     * The Host's HTTP carrier. `register`/`protocol` are read structurally and
     * stay optional: a headless profile composes a web server with neither, and
     * the in-GUI pages are then simply not registered — the loopback admin
     * listener still works, so nothing becomes unreachable.
     */
    webServer: {
        getOrigin(): string;
        protocol?: "http:" | "https:";
        register?(route: {
            kind: "exact" | "prefix";
            path: string;
            handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
        }): () => void;
    };
    connection: {
        authenticatedUrl(baseUrl: string): string;
        /** Verifies an existing browser session cookie; absent on non-browser hosts. */
        isAuthenticated?(request: IncomingMessage, secure?: boolean): boolean;
        /** Mints/verifies the browser session cookie; absent on non-browser hosts. */
        authorizeIndex?(request: IncomingMessage, response: ServerResponse, secure?: boolean): boolean;
    };
    logger: {
        info(message: string): void;
        warn(message: string): void;
        error(message: string): void;
    };
    /** Cordis event listener: `dispose` for lifecycle, `tools/pre-execute` for the DSH approval hook. */
    on(event: string, handler: (...args: never[]) => unknown, prepend?: boolean): void;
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
    private readonly sessionReferences;
    private readonly goals;
    private readonly schedules;
    private readonly pluginInteractions;
    private pluginInteractionsProvided;
    private readonly pluginSessionAgents;
    private readonly ctx;
    private readonly config;
    private readonly dataDir;
    private store;
    private sessions;
    /** Cold-title recovery for historical sessions without a cached projection. */
    private titleSummaries;
    private attachments;
    private files;
    private filePreviews;
    private deviceTools;
    private deviceControl;
    private notifications;
    private push;
    private pendingFreshness;
    private owner;
    private pending;
    private workspaces;
    private controls;
    private commandCatalog;
    private transport;
    private platformPlane;
    private readonly nas;
    private admin;
    /** Bearer token guarding every /admin/* route (docs/shared/security.md). */
    private adminToken;
    private adminTokenPath;
    private adminTokenCreated;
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
    private readonly turnDiffs;
    private workspaceReview;
    private devPreview;
    private boundBridgePort;
    private boundAdminPort;
    private readonly platformTest;
    constructor(ctx: BridgeContext, config: BridgeConfig, platformTest?: Pick<PlatformPlaneOptions, "coordinatedTest" | "transport" | "clock" | "now">);
    get hostDescriptor(): HostDescriptor;
    start(): Promise<void>;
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
    private canListSessionReferences;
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
    adminDebug(): Record<string, unknown>;
    private adminInfo;
    private log;
    /**
     * Print an operator-facing line to the process stdout.
     *
     * `ctx.logger.info` is invisible in a default `dsh web` run (cordis buffers it
     * and app-boot only surfaces warn/error), so anything the user is expected to
     * read — above all the entry point they cannot otherwise discover — must go
     * through `console.log`, the same way `dsh web:` announces its own URL.
     */
    private announce;
    stop(): Promise<void>;
}
