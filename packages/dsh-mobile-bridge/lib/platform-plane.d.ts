/**
 * Bridge platform plane: wires the five consumer modules (trust, authority,
 * control, handshake, admission) into a single object the Bridge starts when a
 * trusted platform origin is configured.
 *
 * Responsibilities kept here (and nowhere else):
 *   - Bootstrap trust from the *configured HTTPS origin only* (never a lease
 *     kid or arbitrary URL), then load the durable authority file.
 *   - Provide a trusted-time provider derived from a persisted anchor; refresh
 *     it online via `POST /api/v1/trust/time`.
 *   - Own the poll → durable-commit → ACK control loop.
 *   - Hand the transport a handshake-session factory and an admission gate.
 *
 * This object is deliberately side-effect light so it can be exercised in
 * isolation against a real in-process gateway control plane.
 */
import { type UpgradeObservation, type SkillLibraryHealthReport, type IrohEndpointDescriptor, type HostPolicySnapshot, type PlatformTime, type PlatformVerify } from "@dsh-mobile/protocol";
import type { SkillConsumerOptions } from '@dsh-mobile/protocol/skill-consumer';
import type { SkillUploadRequest } from './platform-skill-sync.ts';
import type { SkillLibraryRequest } from './platform-skill-library.ts';
import { AuthorityStore } from "./platform-authority.ts";
import { PlatformTrustStore } from "./platform-trust.ts";
import { PlatformControlClient, type WireControlPoll } from "./platform-control.ts";
import type { PlatformNasFiles } from "./platform-nas.ts";
import { PlatformSessionService, type PlatformSessionTestAdapter } from "./platform-session-service.ts";
import { BridgePushReporter } from "./push.ts";
import { PlatformAdmissionGate } from "./platform-admission.ts";
import { PlatformHandshakeSession, type LocalBinding, type PlatformHandshakeDeps } from "./platform-handshake.ts";
import { type PlatformHttpTransport } from "./platform-http.ts";
export interface PlatformClockSample {
    bootId: string;
    monotonicMs: number;
    wallClockMs: number;
}
export interface PlatformPlaneOptions {
    taskDiscovery?: boolean;
    taskWrites?: boolean;
    taskInteractions?: boolean;
    /** P4-D read-only deliverable export (`task/export/list`, `task/export/chunk`); default off. */
    taskExports?: boolean;
    /** CET-055 mandatory paired dispatch-config enforcement; default off. */
    dispatchConfigMandatory?: boolean;
    /** Optional strict route pin matching Bridge personalBot configuration. */
    dispatchConfigRoute?: "ordinary" | "personal";
    hostId: string;
    hostName: string;
    hostIdentity: {
        publicKey: Uint8Array;
        privateKey: Uint8Array;
    };
    origin: string;
    platformId: string;
    dataDir: string;
    /** Local, revocable evidence of backend identity only. */
    provider?: PlatformVerifiedProvider;
    /** Optional recovery hook to re-bind a lost or late-mounted provider. */
    rebindProvider?: () => Promise<PlatformVerifiedProvider | undefined>;
    /** Optional diagnostic logger for catalog/poll/recovery events. */
    log?: (level: "info" | "warn" | "error", message: string) => void;
    /** Direct test composition only. The plugin never resolves these from host configuration. */
    coordinatedTest?: {
        adapter: PlatformSessionTestAdapter;
        sessionRoot: string;
    };
    onRecipientRetired?: (sessionId: string, accountId: string) => void;
    endpoint?: {
        socketUrl: string;
        tlsSpkiSha256B64: string;
    };
    dshVersion: string;
    bridgeVersion: string;
    /** Injected for tests; defaults to a real node HTTPS transport to `origin`. */
    transport?: PlatformHttpTransport;
    /** Injected for tests; defaults to a wall+monotonic sample with a stable boot id. */
    clock?: () => PlatformClockSample;
    verify?: PlatformVerify;
    now?: () => number;
}
import type { PlatformVerifiedProvider } from "./platform-provider.ts";
import { BotDshHandshake } from "./bot-dsh-transport.ts";
export interface PlatformBusinessAvailabilityDiagnostics {
    available: boolean;
    reason: string;
    subConditions: {
        healthy: boolean;
        trustHalted: boolean;
        stopped: boolean;
        coordinatedTest: boolean;
        providerIdentity: boolean;
        domain: boolean;
        claim: boolean;
        policy: boolean;
        policyExclusive: boolean;
        policyDomainMatch: boolean;
        policyOwnerMatch: boolean;
        checkpoint: boolean;
        checkpointFresh: boolean;
        checkpointAgeMs: number | null;
        checkpointDomainMatch: boolean;
        checkpointOwnerMatch: boolean;
        checkpointCursorMatch: boolean;
        checkpointRevisionMatch: boolean;
        floorMatch: boolean;
    };
    catalogRevision: number | undefined;
    lastCatalogError: string | undefined;
    lastPollError: string | undefined;
    controlLoop: {
        mode: 'off' | 'normal' | 'recovery';
        inFlight: boolean;
        consecutiveFailures: number;
        retryInMs: number | null;
        lastRoundMs: number | null;
        lastRecoveryMs: number | null;
    };
    stream: PlatformControlClient['streamDiagnostics'];
    phoneBindingsCount: number;
}
export interface PlatformPlaneDurabilityReport {
    authority: AuthorityStore["durability"];
    trust: AuthorityStore["durability"];
}
/**
 * The Bridge-facing platform runtime. Construct, then `start()`.
 */
export declare class PlatformPlane {
    readonly trust: PlatformTrustStore;
    readonly authority: AuthorityStore;
    readonly control: PlatformControlClient;
    readonly sessions: PlatformSessionService;
    readonly admission: PlatformAdmissionGate;
    readonly origin: string;
    readonly platformId: string;
    private readonly hostId;
    private readonly hostName;
    private readonly dshVersion;
    private readonly bridgeVersion;
    private readonly origin_;
    private readonly transport;
    private readonly ownsTransports;
    private readonly hostSigner;
    private readonly shortRequestTransport;
    private verifiedProvider;
    private readonly rebindProvider;
    private readonly logFn;
    private readonly dataDir;
    private endpoint;
    private taskEndpoint?;
    private readonly taskDiscovery;
    private readonly taskWrites;
    private readonly taskInteractions;
    private taskInteractionsActive;
    private readonly taskExports;
    private taskExportsActive;
    private botDshEndpoint;
    /** True after a host registration was accepted; late endpoints then re-register. */
    private registered;
    private observation?;
    private reportingObservation;
    private refreshRegistration;
    private domain?;
    private claim?;
    private bindings;
    private checkpoint?;
    private checkpointTime;
    private lastPollSuccessMono;
    private catalogRevision;
    private lastRebindAttemptMs;
    private recoveringProvider;
    private lastCatalogError;
    private lastPollError;
    get providerIdentity(): Readonly<import("./platform-provider.ts").ProviderIdentity> | undefined;
    get observedCatalogRevision(): number | undefined;
    /** Monotonic age in ms since the last completed control-plane poll, or null when unavailable/stopped or before the first poll. */
    get controlPollAgeMs(): number | null;
    observeCatalog(): Promise<void>;
    tryRecoverProvider(force?: boolean): Promise<boolean>;
    businessAvailabilityDiagnostics(): PlatformBusinessAvailabilityDiagnostics;
    private hasCoordinatedTestAuthority;
    /** Requires independently implemented domain-wide writer and binding authority. */
    protected hasDomainAuthority(): boolean;
    protected claimProposal(proposal: HostPolicySnapshot | undefined, operationId: string): boolean;
    private readonly verify;
    private readonly clock;
    private readonly now;
    private bootSample;
    private controlTimer;
    private controlWaitMs;
    private quickPoll;
    private pollFailures;
    private retryAt;
    private wakeAfter;
    private recoveryStarted;
    private lastRoundMs;
    private lastRecoveryMs;
    private refreshTimer;
    private nasReportTimer;
    private polling;
    private refreshing;
    private stopped;
    /** In-flight platform work (poll round / refresh round) tracked for the stop drain. */
    private busy;
    private idleWaiters;
    /** True only after `start()` fully succeeded; fail-closed until then. */
    private healthy;
    constructor(options: PlatformPlaneOptions);
    createPushReporter(readyRegistrations: () => ReadonlySet<string>, pendingCurrent: (pendingId: string) => boolean, readyAccounts?: () => ReadonlySet<string>): BridgePushReporter;
    environmentChannel(): import('./platform-environments.ts').EnvironmentChannel;
    private currentBusinessPolicy;
    /**
     * Host skill channel. `library` is personal library mode: Bridge registers no provider there, so Bot v1 prompts
     * cannot reach a managed entry through it and `botHostGrants` no longer closes the channel. Every request then also
     * carries the library header, and the `library` methods are served only by a Gateway that echoes it.
     */
    skillChannel(options?: {
        library?: boolean;
    }): Pick<SkillConsumerOptions, 'targetId' | 'kind' | 'trust' | 'request' | 'authority' | 'capabilities'> & {
        upload: SkillUploadRequest;
        library: SkillLibraryRequest;
        health?(report: SkillLibraryHealthReport): Promise<unknown>;
        accountId(): string | undefined;
    };
    private authorizePush;
    /** Load durable state and, on first boot, bootstrap trust from the origin. */
    start(options?: {
        registerHost?: boolean;
    }): Promise<void>;
    /**
     * Whether the *control loop machinery* is usable: trust chain loaded/healthy
     * and durable authority loaded. This does NOT mean A-05 is satisfied — it only
     * means the poll loop can run. Never treat it as authorization.
     */
    get available(): boolean;
    /**
     * Whether business admission may be granted. Requires BOTH the control
     * machinery to be healthy AND an explicit test-only verified durable provider.
     * In production there is no such provider, so this is always `false` — the
     * mobile/v3 business path stays disabled until A-05 is genuinely verified.
     */
    get businessAvailable(): boolean;
    private bootstrapKeyset;
    /** Perform an online signed-time exchange and persist the resulting anchor. */
    refreshTime(): Promise<PlatformTime>;
    private isRegistrationRejected400;
    registerHost(): Promise<{
        approval: string;
        hostId: string;
    }>;
    /**
     * Report the business endpoint once `transport.start()` has bound a listener
     * (the WS URL only exists after the plane is constructed). The endpoint is
     * held for the next registration; when a fixed-owner host is already
     * registered, its registration is replayed with `fixedOwnerDomainId` +
     * `endpoint` so the gateway can report the fixed domain.
     */
    reportBusinessEndpoint(endpoint: {
        socketUrl: string;
        tlsSpkiSha256B64: string;
        iroh?: IrohEndpointDescriptor;
    }, botDshEndpoint?: string): Promise<void>;
    startObservations(snapshot: (health: UpgradeObservation['health']) => UpgradeObservation): void;
    /** Independent of both control transports. Older platforms reject this path at challenge time. */
    reportObservation(): Promise<void>;
    /** The trusted-time value used by every decision at call time. */
    time(): PlatformTime;
    /**
     * Platform-scoped binding resolution — the ONLY binding source for mobile/v3
     * (handshake AND live re-authorization). Absent an explicit verified provider
     * this resolves nothing, so a legacy `store.devices`/`bindings` entry can never
     * become platform trust.
     */
    protected resolvePlatformBinding(bindingId: string): LocalBinding | undefined;
    /** A fresh proof transcript on the independent Bot socket. Bind refusal is offered only to task writers that can decide. */
    createBotDshHandshake(tasks?: boolean, bindRefusal?: boolean, expectedRoute?: "ordinary" | "personal"): BotDshHandshake;
    /** Shared handshake deps for both legacy v3 and iroh v4 1-RTT auth/renewal. */
    handshakeDeps(): PlatformHandshakeDeps;
    /** A fresh handshake session for one mobile/v3 connection. */
    createHandshakeSession(): PlatformHandshakeSession;
    /** One poll → reconcile outstanding ACKs → apply/commit/ACK deliveries. */
    pollOnce(waitMs?: number): Promise<WireControlPoll>;
    /** Track an in-flight platform round so `stop()` can drain it. */
    private track;
    /** Bounded wait until every tracked platform round finished. */
    drain(): Promise<void>;
    /** The first round shares the loop's single-flight and shutdown fences. */
    startControlLoop(options?: {
        waitMs?: number;
    }): Promise<void>;
    /** A stale mobile upgrade may shorten network backoff, never a server cooldown or an in-flight round. */
    wakeControlLoop(): void;
    private runControlPoll;
    /**
     * Bounded periodic refresh of the signing keyset and the trusted-time anchor.
     *
     * Both are time-limited: the trusted time anchor goes stale within the
     * protocol round-trip bound, and the keyset is rotated on a schedule with a
     * pre-publish window. Without a refresh loop the bridge can only authorize
     * offline for as long as the last anchor stays inside its window. This loop is
     * deliberately bounded (fixed base interval + bounded jitter, unref'd timer,
     * cleared on stop) and never throws out of the timer — a failed round simply
     * leaves `time()` untrusted / trust halted so admission fails closed.
     */
    startRefreshLoop(options?: {
        intervalMs?: number;
        jitterMs?: number;
    }): void;
    /** NAS readiness expires independently of the policy polling and trust refresh cadence. */
    startNasReporting(files: PlatformNasFiles, intervalMs?: number): void;
    private refreshOnce;
    /**
     * Fetch the root-signed trust bundle and apply it. Works even after the local
     * document expired (offline bridge). A same-or-older version is a no-op.
     */
    /** At most one out-of-band refresh per minute, triggered by an unknown lease kid. */
    private lastUnknownKidRefresh;
    private refreshKeysetSoon;
    refreshKeyset(): Promise<void>;
    /**
     * Host-wide stop with the C-03 ordering: stop admission → stop scheduling new
     * rounds → drain the in-flight round (one durable commit/ACK finishes; the
     * authority file is fsynced per commit, so nothing needs a separate flush) →
     * return so the caller can close the listeners/transport last.
     */
    stop(): Promise<void>;
    durabilityReport(): PlatformPlaneDurabilityReport;
}
