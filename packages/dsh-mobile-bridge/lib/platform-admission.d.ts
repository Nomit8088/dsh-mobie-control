import type { BotDshHostGrant, HostPolicySnapshot, PlatformAuthEpoch, PlatformErrorCode, PlatformMode, PlatformSigned, PlatformTime, Principal } from "@dsh-mobile/protocol";
import type { AuthorityStore } from "./platform-authority.ts";
import type { BindingResolver } from "./platform-handshake.ts";
/** The full business-entry inventory that must sit behind object permission + fence. */
export type BusinessEntry = "session.list" | "session.search" | "session.page" | "session.total" | "session.cursor" | "session.history" | "session.follow" | "session.create" | "session.send" | "session.stop" | "session.queue" | "session.target-state" | "session.archive" | "session.pin" | "session.subagent" | "session.job" | "pending.snapshot" | "pending.list" | "pending.update" | "approval.respond" | "question.respond" | "interaction.history" | "notification.send" | "notification.replay" | "notification.subscribe" | "notification.click" | "notification.invalidate" | "file.list" | "file.stat" | "file.read" | "file.download" | "file.preview" | "attachment.begin" | "attachment.commit" | "config.session" | "plan.tasks" | "device.tools" | "device.task";
export declare const BUSINESS_ENTRY_INVENTORY: readonly BusinessEntry[];
export type AdmissionFailureCode = "instance/mode-blocked" | "permission/denied" | "authority/unavailable" | "auth/expired";
/**
 * Everything a live v3 connection must re-prove on each request/publication so
 * an accepted connection cannot outlive its effective authorization (C-01):
 * the full principal, the current binding coordinate, the binding certificate
 * deadline, the lease + login-absolute deadlines, and the policy revision the
 * principal was admitted under. Re-resolved against the live binding provider +
 * durable authority by `PlatformAdmissionGate.recheckConnection`.
 */
export interface PlatformConnectionAuthorization {
    principal: Principal;
    bindingId: string;
    deviceId: string;
    deviceKeyFingerprint: string;
    authEpoch: PlatformAuthEpoch;
    policyRevision: number;
    leaseExpiresAt: number;
    loginAbsoluteExpiresAt: number;
    certificateExpiresAt: number;
    mode?: PlatformMode;
    signedLease?: PlatformSigned<"business-lease">;
}
export interface AdmissionInput {
    /** The applied policy snapshot. `null`/mode null ⇒ initial mode unconfirmed. */
    policy: HostPolicySnapshot | null;
    /** The authenticated principal (from the platform handshake), or null. */
    principal: Principal | null;
    /** Trusted time. Absent/untrusted ⇒ authority unavailable (fail-closed). */
    time?: PlatformTime;
    /** Whether the persistent trust chain is currently halted. */
    trustHalted?: boolean;
    /** Whether the local business inventory (sessions, files, …) finished loading. */
    inventoryComplete?: boolean;
    /** Whether the durable authority / coordination layer is currently available. */
    coordinationAvailable?: boolean;
    /**
     * Whether an explicit, test-only *verified* durable provider (A-05) exists.
     * Absent/false ⇒ authority unavailable. A running control loop is NOT
     * sufficient. Defaults to fail-closed when omitted.
     */
    providerVerified?: boolean;
    /** Supplied only by the shared-capable object authority, never configuration. */
    sharedVerified?: boolean;
}
export type AdmissionDecision = {
    admit: true;
} | {
    admit: false;
    code: AdmissionFailureCode;
};
export type BotDshAdmissionDecision = {
    admit: true;
    expiresInMs: number;
    grant: BotDshHostGrant;
    configMandatory?: boolean;
} | {
    admit: false;
    code: PlatformErrorCode;
};
/**
 * Pure admission decision. "admin has no implicit business permission" is
 * encoded by requiring `principal.accountId === policy.exclusiveOwnerAccountId`
 * with no role bypass. Mirrors the policy checks of `decidePlatformHandshake`
 * against the *current* snapshot so a policy that advanced (owner moved, member
 * disabled, grant revoked, epoch bumped, login revoked, window expired) can no
 * longer admit.
 */
export declare function decideAdmission(input: AdmissionInput): AdmissionDecision;
/**
 * A captured publication scope. `connectionFence` re-checks the live connection
 * generation/binding/epoch (the transport supplies it via
 * `MobileConnection.capturePublicationGuard`); this gate supplies the platform
 * principal/policy/revocation half.
 */
export interface PublicationCapture {
    principal: Principal;
    entry: BusinessEntry;
    connectionFence?: () => void;
}
/**
 * Platform-level fence: re-checks principal/policy/revocation and then the
 * caller's connection fence, right before a content publish or side effect.
 * Throws on any mismatch so a stale continuation cannot leak content.
 */
export declare class PlatformAdmissionGate {
    private readonly authority;
    private readonly hostId;
    private readonly time;
    private readonly halted;
    private readonly verified;
    private readonly resolveBinding;
    private readonly sharedVerified;
    private readonly leaseCurrent;
    private readonly botDsh;
    /** Set by `stopAdmission()`; once stopping, every fresh admit/recheck denies. */
    private stopped;
    constructor(deps: {
        authority: AuthorityStore;
        hostId: string;
        time?: () => PlatformTime;
        halted?: () => boolean;
        /** Returns whether a test-only verified durable provider (A-05) exists. */
        verified?: () => boolean;
        /** Re-resolves the *current* platform binding for live v3 re-authorization. */
        resolveBinding?: BindingResolver;
        sharedVerified?: () => boolean;
        leaseCurrent?: (lease: PlatformSigned<"business-lease">) => boolean;
        botDsh?: PlatformAdmissionGate["botDsh"];
    });
    /**
     * Stop admitting new work. Called first in a host-wide lifecycle stop so the
     * admission→drain→flush→close order can be enforced (C-03). Idempotent.
     */
    stopAdmission(): void;
    /** Current trusted clock in ms, or null if time is untrusted or unavailable. */
    trustedNow(): number | null;
    private authorityUnavailable;
    private evaluate;
    admit(principal: Principal | null, inventoryComplete?: boolean, coordinationAvailable?: boolean): AdmissionDecision;
    /** Re-verify the captured principal against current durable authority state. */
    recheck(principal: Principal): AdmissionDecision;
    /**
     * Full live re-authorization for an accepted v3 connection (C-01). Re-resolves
     * the *current* binding, enforces every deadline (binding certificate, lease,
     * login-absolute) against trusted time with zero grace, then re-runs the durable
     * principal/policy/revocation recheck. Used at each request and immediately
     * before a side effect / content publication so a superseded, revoked, expired
     * or re-bound connection cannot keep acting on its old authorization.
     */
    recheckConnection(authz: PlatformConnectionAuthorization): AdmissionDecision;
    /** Re-authorize the node against the applied exclusive policy and current signing trust. */
    recheckBotDsh(signed: PlatformSigned<"bot-dsh-lease"> | import("@dsh-mobile/protocol").BotTaskSignedLease): BotDshAdmissionDecision;
    private denyBotDsh;
    /** Re-authorize paired ordinary + config leases against applied policy and signing trust (CET-055). */
    recheckBotDshConfig(ordinary: PlatformSigned<"bot-dsh-lease">, configLease: PlatformSigned<"bot-dsh-config-lease">, ordinaryDigestHex: string): BotDshAdmissionDecision;
    /** Capture a fence bound to a principal + entry for later re-checks. */
    fence(capture: PublicationCapture): () => void;
}
export declare class PlatformAdmissionError extends Error {
    readonly code: AdmissionFailureCode;
    constructor(code: AdmissionFailureCode);
}
/**
 * Lifecycle ordering for a platform connection/controller stop:
 *   admission stop → drain in-flight → flush durable state → close.
 * The fence is never released on controller return; it is released only after
 * the drain+flush completes, so a late callback cannot publish after close.
 */
export interface LifecyclePhases {
    stopAdmission: () => void | Promise<void>;
    drain: () => void | Promise<void>;
    flush: () => void | Promise<void>;
    close: () => void | Promise<void>;
}
export declare function runLifecycleStop(phases: LifecyclePhases): Promise<void>;
