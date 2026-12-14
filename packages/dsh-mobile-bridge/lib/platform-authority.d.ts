import { type HostPolicySnapshot, type LoginRevocation, type PlatformSigned } from "@dsh-mobile/protocol";
import { type PlatformSessionState } from "./platform-session-state.ts";
export declare const AUTHORITY_SCHEMA_VERSION = 1;
export type AuthorityOperationStatus = "applied" | "blocked" | "failed" | "unknown";
/** A durable record of a control operation's original result (never re-derived). */
export interface AuthorityOperationResult {
    operationId: string;
    type: string;
    status: AuthorityOperationStatus;
    /** Set only when `applied` — the original target revision. */
    resultRevision: number | null;
    /** Durable consumed control cursor at the moment of the commit. */
    controlCursor: number;
    error: string | null;
    /** SHA-256 of the ACK result fields; replay must reproduce this exactly. */
    resultDigest: string;
    desiredRevision: number;
    at: number;
    /**
     * Optional SHA-256 of the original delivery content (policy/revocation/operation)
     * this result was derived from. Lets a reconciliation re-validate that the real
     * control-plane delivery still matches what was committed before installing a
     * snapshot. Absent on results written before this field existed (migration-safe).
     */
    deliveryDigest?: string;
    /** Digest of the exact signed proposal committed for a mode or owner assignment. */
    frozenPolicyDigest?: string;
    /** A terminal replacement for a consumed unknown ACK is awaiting confirmation. */
    reconcilesUnknown?: true;
}
export interface AuthorityAuditEntry {
    at: number;
    event: string;
    operationId?: string;
    detail?: unknown;
}
export interface AuthoritySnapshot {
    schemaVersion: typeof AUTHORITY_SCHEMA_VERSION;
    hostId: string;
    /** Current verified signed policy, or `null` before the first install. */
    policy: HostPolicySnapshot | null;
    policyRevision: number;
    /** Accumulated per-login revocations with retain-until high-water. */
    revokedLoginSessions: LoginRevocation[];
    /** Highest control cursor durably consumed. */
    controlCursor: number;
    /** Centre-confirmed restriction that still fences business admission. */
    pendingRestrictionRevision?: number;
    operationResults: Record<string, AuthorityOperationResult>;
    audit: AuthorityAuditEntry[];
    /**
     * Optional locally verified signed host-policy envelope that produced
     * `policy`/`policyRevision` (C-02). Persisting the exact signed bytes beside
     * the parsed payload lets a committed result bind to the immutable signed
     * pre-ACK snapshot, so an ACK can never reference a policy the host did not
     * durably record. Absent on stores written before this field existed
     * (migration-safe: old files load unchanged).
     */
    signedPolicy?: PlatformSigned<"host-policy">;
    /** Optional until the session catalog is first written by a coordinated runtime. */
    sessions?: PlatformSessionState;
}
export interface AuthorityDurability {
    fileFsync: boolean;
    atomicRename: boolean;
    dirFsync: boolean;
}
/** Rollback witness persisted beside the snapshot (see the file header). */
export interface AuthorityWitness {
    schemaVersion: 1;
    hostId: string;
    /** Monotonic commit generation (advances on every successful commit). */
    generation: number;
    /** SHA-256 (lowercase hex) of the exact serialized snapshot bytes. */
    digest: string;
}
export declare class AuthoritySchemaError extends Error {
    constructor(message: string);
}
export declare class AuthorityCommitError extends Error {
    constructor(message: string, options?: {
        cause?: unknown;
    });
}
/**
 * Durable JSON write shared by the authority and trust stores.
 *
 * temp file → fsync(file) → atomic rename → fsync(parent dir). Returns which
 * guarantees actually held on this platform (see the file header for why
 * `dirFsync` is `false` on Windows and why temp+rename alone is not durable).
 */
export declare function durableWriteFile(filePath: string, serialized: string, fault?: AuthorityFaultPoints): AuthorityDurability;
/** Fault injection used only by tests to simulate crashes between steps. */
export interface AuthorityFaultPoints {
    afterFileFsync?: () => void;
    beforeRename?: () => void;
    afterRename?: () => void;
    beforeDirFsync?: () => void;
}
export interface AuthorityStoreOptions {
    filePath: string;
    /** Rollback-witness path; defaults to `<filePath>.witness`. */
    witnessPath?: string;
    hostId: string;
    /** Latest authenticated floor from an independent, rollback-resistant source for this host.
     * The caller owns freshness and provenance. This store only consumes the value. */
    reserveGeneration?: (previous: number, next: number) => void;
    minimumGeneration?: Readonly<{
        hostId: string;
        generation: number;
    }>;
    /** Audit trail ring size. */
    maxAudit?: number;
    fault?: AuthorityFaultPoints;
    now?: () => number;
}
/**
 * Durable, single-commit authority store backed by one JSON file plus a rollback
 * witness.
 *
 * The in-memory `current` is only ever replaced *after* the durable write (and
 * witness write) succeeds. A failure before the atomic rename leaves both the
 * previous `current` and the previous on-disk file untouched; a failure after the
 * rename is detected by the witness on the next load and refused (see the file
 * header), so no caller can observe or ACK un-persisted state.
 */
export declare class AuthorityStore {
    readonly filePath: string;
    readonly witnessPath: string;
    durability: AuthorityDurability;
    private readonly hostId;
    private readonly maxAudit;
    private readonly fault;
    private readonly now;
    private data;
    private loaded;
    /** Monotonic commit generation mirrored in the rollback witness. */
    private generation;
    get commitGeneration(): number;
    private readonly reserveGeneration;
    private readonly policyListeners;
    onPolicyChange(listener: () => void): () => void;
    private notifyPolicyChange;
    /** Set by `load()` when the snapshot + witness were both absent (first boot). */
    freshBoot: boolean;
    /**
     * Set when the last durable commit failed. The on-disk state may be torn
     * (e.g. the snapshot renamed but the witness not advanced) or the process may
     * only hold a pre-commit view; either way continuing to authorize from the
     * stale in-memory authority is unsafe. Subsequent authorization (admission /
     * handshake) MUST fail closed while this is set, until an explicit reload
     * proves the persisted state is again consistent.
     */
    private unavailableReason;
    constructor(options: AuthorityStoreOptions);
    get isLoaded(): boolean;
    get current(): AuthoritySnapshot;
    /**
     * Non-undefined when the last durable commit failed. Consumers that gate
     * authorization (admission gate, handshake) MUST treat this as
     * `authority/unavailable` rather than reading `current`/`effectivePolicy` and
     * authorizing from stale state. Cleared only by a successful `load()`/`reload()`.
     */
    get unavailable(): string | undefined;
    /**
     * Load (or create) the authority file + rollback witness.
     *
     * A *future* schema version is rejected **before any write**, leaving the file
     * untouched. A missing/corrupt/partial snapshot, a missing or mismatched
     * witness, or a hostId mismatch is a hard error — never a silent fresh
     * bootstrap. An empty store is only created when BOTH the snapshot and the
     * witness are absent (genuine first boot), and the witness is persisted
     * immediately so a later absence is detectable.
     */
    load(options?: {
        freshOk?: boolean;
    }): void;
    /**
     * Strict full-shape validation. A snapshot that merely *looks* like the right
     * object (e.g. has a schemaVersion but is missing `operationResults`, or a
     * policy of the wrong shape) is rejected, so a truncated/partial file can never
     * be treated as a loaded authority.
     */
    private validateSnapshot;
    private validateOperationResult;
    private validateAuditEntry;
    /** Read the rollback witness, or `undefined` when it does not exist. */
    private readWitness;
    /** Ensure a fresh, empty authority file exists (first boot). */
    initializeFresh(): void;
    /**
     * All-or-nothing commit. `mutator` receives a *draft* clone; whatever it
     * mutates (or a replacement it returns) becomes the next snapshot only if the
     * durable write succeeds. On any failure the current state is unchanged and
     * the error propagates so the caller does **not** publish or ACK.
     */
    mutate(mutator: (draft: AuthoritySnapshot) => AuthoritySnapshot | void): AuthoritySnapshot;
    private writeSnapshot;
    operationResult(operationId: string): AuthorityOperationResult | undefined;
    /** True when a still-possibly-valid revocation matches this login session. */
    loginRevoked(loginSessionId: string): boolean;
    /**
     * The *effective* policy for an authorization decision: the last verified
     * signed snapshot with the separate accumulated revocation overlay folded in.
     *
     * The persisted `policy` stays exactly the last verified signed payload —
     * `decidePlatformPolicyInstall` must compare signed-to-signed, so we never
     * mutate the signed snapshot's `revokedLoginSessions` in place. Independent
     * login-revocation deliveries (and revocations carried by a snapshot) live in
     * `revokedLoginSessions`; folding them in here keeps offline handshake /
     * admission able to see a revocation immediately without corrupting the
     * same-revision install comparison.
     */
    effectivePolicy(): HostPolicySnapshot | null;
    /** A copy of the durability descriptor for reporting. */
    durabilityReport(): AuthorityDurability;
    /** Testing helper: force a reload from disk (crash/restart simulation). */
    reload(): void;
    private options;
}
