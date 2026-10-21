import { type SessionControllerLike } from "./sessions.ts";
import { type BridgeConfig, type HostDescriptor } from "./types.ts";
export interface BridgeContext {
    sessionController: SessionControllerLike;
    userQuestions: {
        answer(agent: unknown, callId: string, answer: unknown): boolean;
    };
    webServer: {
        getOrigin(): string;
    };
    connection: {
        authenticatedUrl(baseUrl: string): string;
    };
    logger: {
        info(message: string): void;
        warn(message: string): void;
        error(message: string): void;
    };
    on(event: "dispose", callback: () => void): void;
    /**
     * Optional-service lookup (cordis `ctx.get`). Workspace services exist only on
     * hosts composing the web app (implementation-facts.md §L9), so they are
     * resolved lazily by name instead of being declared in `inject` — declaring
     * them would stop the plugin from loading on profiles without them.
     */
    get(name: string): unknown;
}
export declare class Bridge {
    private readonly activity;
    private readonly ctx;
    private readonly config;
    private readonly dataDir;
    private store;
    private pairing;
    private sessions;
    private attachments;
    private owner;
    private pending;
    private workspaces;
    private controls;
    private transport;
    private gatewayUplink;
    private admin;
    /** Bearer token guarding every /admin/* route (docs/security.md §17.2). */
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
    private stopped;
    private started;
    private readonly recentLogs;
    constructor(ctx: BridgeContext, config: BridgeConfig);
    get hostDescriptor(): HostDescriptor;
    start(): Promise<void>;
    private initializeStore;
    private startOwnerWithRetry;
    private issuePairing;
    private handlePairClaim;
    private handleRequest;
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
    private capabilities;
    /**
     * Identity every attachment operation is scoped to (protocol §5.10.2). The
     * transport only calls request handlers on authenticated connections, but the
     * guard keeps a future relay/unauthenticated path from reaching the staging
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
    private requireControls;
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
    private adminNewPairing;
    private adminBindings;
    private adminRevoke;
    private log;
    stop(): Promise<void>;
}
