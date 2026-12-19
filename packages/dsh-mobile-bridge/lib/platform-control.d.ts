/**
 * Bridge control-plane client (work items 14/15, design §6, review B-01).
 *
 * The client is the bridge's *real* consumer face of the Phase-B control plane:
 *
 *   poll `GET /api/v1/bridge/control` → durably commit the result → ACK
 *   `POST /api/v1/bridge/control-acks` with the exact `resultDigest`.
 *
 * Non-negotiable properties preserved end to end:
 *   - **ACK only after a durable commit.** `applyDelivery` performs the
 *     authority `mutate` (which fsyncs + atomically replaces the file) and only
 *     then does the transport POST. If the commit throws, no ACK is sent, and a
 *     later poll re-fetches the same unconsumed delivery.
 *   - **Reconcile by the original operationId, never a fresh id.** A terminal
 *     stored result is *reused* verbatim (same digest) on redelivery / lost-ACK
 *     recovery; a new operation is never manufactured.
 *   - **B-01 (in-flight mode op + concurrent logout).** An independent
 *     login-revocation delivery is committed on its own, restrictive-progress
 *     path even while a mode operation is still pending; a late mode result never
 *     overrides a higher complete snapshot (`desiredRevision <= policyRevision`
 *     is treated as `unknown` and never applied); `blocked`/`failed` are stored
 *     as terminal and never auto-retried or turned into a success.
 */
import { type NasAuthorization, type NasListResponse, type NasReport, type HostPolicySnapshot, type PlatformSigned, type PlatformTime, type SessionShareAuthorizationRequest, type PlatformVerify } from "@dsh-mobile/protocol";
import type { AuthorityStore } from "./platform-authority.ts";
import { type PlatformSessionService, type PlatformShareReceiptVerification } from "./platform-session-service.ts";
import type { PlatformTrustStore } from "./platform-trust.ts";
import type { PlatformHttpTransport, PlatformProofKey } from "./platform-http.ts";
/** The wire shape of one control delivery (subset the bridge consumes). */
export interface WireControlDelivery {
    cursor: number;
    operationId: string;
    desiredRevision: number;
    baseAppliedRevision: number;
    kind: "operation" | "login-revocation" | "policy";
    operation?: unknown;
    revocation?: unknown;
    snapshot?: unknown;
}
export interface WireControlPoll {
    desiredRevision: number;
    appliedRevision: number;
    controlCursor: number;
    /** Optional when talking to a Gateway predating restrictive queue fences. */
    restrictionPendingRevision?: number | null;
    fixedOwnerCheckpoint?: {
        domainId: string;
        ownerId: string;
        policyRevision: number;
        controlCursor: number;
    };
    phoneBindings?: {
        bindingId: string;
        accountId: string;
        registrationId: string;
        deviceId: string;
        publicKey: string;
    }[];
    deliveries: WireControlDelivery[];
    reconciliation: Array<{
        delivery: WireControlDelivery;
        ack: unknown;
        operation: unknown;
    }>;
}
export interface ControlAckBody {
    operationId: string;
    status: "applied" | "blocked" | "failed" | "unknown";
    resultRevision: number | null;
    controlCursor: number;
    resultDigest: string;
    error: string | null;
}
export interface ControlAckResponse {
    delivery: {
        snapshot?: unknown;
        revocation?: unknown;
    } | null;
    ack: ControlAckBody;
    operation: unknown;
}
export interface ControlClientOptions {
    hostId: string;
    transport: PlatformHttpTransport;
    nasTransport?: PlatformHttpTransport;
    signer: PlatformProofKey;
    authority: AuthorityStore;
    trust: PlatformTrustStore;
    /** Trusted time provider; the trust store owns the anchor, this reads it. */
    time: () => PlatformTime;
    verify?: PlatformVerify;
    /**
     * Whether the host can *durably* apply an `instance.mode.set` (mode change
     * that grants/adjusts business admission). Defaults to `false`: absent an
     * explicit, test-only verified durable provider (A-05), a mode change is
     * ACKed as `blocked` and never silently applied. This is the fail-closed
     * default — a running poll loop is NOT evidence of A-05.
     *
     * `proposal` is `undefined` when the delivery carries no verifiable signed
     * target snapshot. The host-availability decision is still made first: a bare
     * revision bump must be classified as `authority/unavailable` (cannot apply a
     * mode change at all) before it is classified as `revision/conflict`.
     */
    canApplyMode?: (proposal: HostPolicySnapshot | undefined, operationId: string) => boolean;
    /** Only an explicitly injected, same-root coordinated test runtime can apply D transitions. */
    sessions?: PlatformSessionService;
}
/**
 * `resultDigest = SHA-256(canonical({hostId, desiredRevision, operationId,
 * status, resultRevision, controlCursor, error}))` — identical to the gateway's
 * `controlAckResultDigest`, so an origin-authenticated ACK body matches.
 */
export declare function controlAckResultDigest(hostId: string, delivery: Pick<WireControlDelivery, "operationId" | "cursor" | "desiredRevision">, result: Omit<ControlAckBody, "resultDigest">): string;
export declare class PlatformControlClient {
    private readonly stream;
    get streamDiagnostics(): {
        negotiated: boolean;
        connected: boolean;
        fallbacks: number;
        lastFailure: "timeout" | "upgrade" | "read" | undefined;
        lastReplyAgeMs: number | null;
        cooldownMs: number;
    };
    closeStream(): void;
    private readonly hostId;
    private readonly transport;
    private readonly nasTransport;
    private readonly signer;
    private readonly authority;
    private readonly trust;
    private readonly time;
    private readonly verify;
    private readonly canApplyMode;
    private readonly sessions;
    /**
     * operationIds that have been durably committed locally but whose ACK the
     * center has not yet confirmed. Passed to the next poll as
     * `reconcileOperationIds` so a lost ACK (center received the result but the
     * response never reached us) can be finalized by the ORIGINAL id instead of a
     * local high-water guess.
     */
    private readonly pendingAcks;
    private lastUnknownCursor;
    constructor(options: ControlClientOptions);
    private get identity();
    /** `POST /api/v1/bridge/registrations` with a host-proof. */
    registerHost(input: {
        displayName: string;
        description: string;
        osVersion: string;
        dshVersion: string;
        bridgeVersion: string;
        fixedOwnerDomainId?: string;
        endpoint?: {
            socketUrl: string;
            tlsSpkiSha256B64: string;
        };
        botDshEndpoint?: string;
        botTaskEndpoint?: string;
        botTaskCapabilities?: readonly import("@dsh-mobile/protocol").BotTaskMethod[];
    }): Promise<{
        approval: string;
        hostId: string;
    }>;
    shareReceiptVerification(): PlatformShareReceiptVerification | null;
    requestShareReceipt(input: SessionShareAuthorizationRequest): Promise<PlatformSigned<"session-share-receipt">>;
    reportUnassigned(): Promise<void>;
    private postSessionControl;
    reportNas(input: NasReport): Promise<boolean>;
    authorizeNas(input: NasAuthorization): Promise<NasListResponse>;
    private postNasControl;
    /** One poll. `waitMs` is bounded by the caller to the gateway's 25_000 ceiling. */
    poll(afterCursor: number, reconcileOperationIds?: string[], waitMs?: number): Promise<WireControlPoll>;
    /** Long-poll convenience: keep polling until a delivery arrives or the budget elapses. */
    pollUntilDelivery(afterCursor: number, options?: {
        waitMs?: number;
        budgetMs?: number;
        now?: () => number;
    }): Promise<WireControlPoll>;
    /** Fence live admission before processing any delivery or waiting for its ACK. */
    observeRestriction(poll: Pick<WireControlPoll, "restrictionPendingRevision" | "desiredRevision" | "controlCursor">): void;
    /**
     * Durably apply one delivery, then ACK it. Returns the ACK body that was
     * posted (or would be re-posted). Throws without ACKing if the durable commit
     * fails — that is the "persist, then ACK" contract.
     */
    applyAndAck(delivery: WireControlDelivery): Promise<{
        ack: ControlAckBody;
        response: ControlAckResponse;
    }>;
    private commitDecision;
    private acknowledge;
    /**
     * operationIds committed-but-not-yet-ACK-confirmed, for the next poll.
     *
     * CRITICAL (crash recovery): this must survive a restart. If the center stored
     * our ACK but the response was lost AND we crashed before `finalizeAfterAck`
     * advanced the durable cursor, the in-memory `pendingAcks` set is empty on the
     * next boot and the op would never be recovered from B. So the primary source
     * is DURABLE state: any committed result whose delivery `controlCursor` is
     * still ahead of the durable consumed `controlCursor` was committed but not
     * finalized. The in-memory set is only a same-process supplement (e.g. a
     * redundant re-ACK of an already-advanced op). Bounded to 16 (B accepts a
     * bounded list), oldest-first so the earliest un-finalized op is recovered
     * first and the rest follow on later polls.
     */
    pendingReconciliations(): string[];
    /**
     * Runtime reconciliation of a lost ACK: the center already holds our result
     * (we just never saw the ACK response). Validate the center's durable ACK
     * against our durable result, then install the signed snapshot carried by the
     * *real* B reconciliation delivery and advance the durable cursor, keyed by the
     * ORIGINAL delivery id. A mismatch is refused — we never advance the cursor or
     * install a snapshot that does not match what we durably committed.
     */
    acceptReconciled(entry: WireControlPoll["reconciliation"][number], retryUnknown?: boolean): Promise<ControlAckResponse>;
    private matchesOriginalUnknown;
    /** Exact match between a center-stored ACK and our durable operation result. */
    private ackMatchesStored;
    /**
     * Post-ACK durable step: advance the consumed cursor and install the signed
     * snapshot the ACK response may carry — in ONE commit unit (single fsync +
     * atomic replace) so the cursor and the applied policy never diverge.
     */
    private finalizeAfterAck;
    private checkDelivery;
    private decide;
    private commitDurable;
    private postAck;
    /** Reconcile a lost ACK by the original operation ID. */
    reconcile(operationId: string, afterCursor: number): Promise<ControlAckResponse | null>;
    private verifyRevocation;
    private verifyPolicy;
}
