import type { IncomingMessage, ServerResponse } from "node:http";
import { type SessionControllerLike } from "./sessions.ts";
import { type BridgeConfig, type HostDescriptor } from "./types.ts";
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
    private shutdownDisposers;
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
    /**
     * Gateway uplink state for diagnostics. `configured:false` names the missing
     * fields instead of silently omitting the uplink (the P3 deploy trap: an
     * empty worker credential used to surface only as 4003 malformed-hello).
     */
    private gatewayUplinkStatus;
    private adminInfo;
    private adminNewPairing;
    private adminBindings;
    private adminRevoke;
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
    /**
     * Serve the pairing and device pages from the DSH Web server, so the GUI has
     * an entry point a user can actually click (see web-pages.ts for why). Both
     * halves are optional: without a route registry or the browser-session guard
     * the plugin keeps working through the loopback admin listener alone.
     */
    private registerGuiPages;
    stop(): Promise<void>;
}
