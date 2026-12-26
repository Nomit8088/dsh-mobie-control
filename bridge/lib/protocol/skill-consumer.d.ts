import { type SkillBundleRules } from './skill-bundle.ts';
import { type SkillManifest, type SkillOwnerKind, type SkillRequestMap, type SkillTarget } from './skill-resources.ts';
import { type SkillDelivery, type SkillVerifyContext } from './skill-sign.ts';
export type ManagedDelivery = Extract<SkillDelivery, {
    action: 'install' | 'rollback';
}>;
export type RemovalDelivery = Extract<SkillDelivery, {
    action: 'remove';
}>;
/** Tombstone of a completed removal. Older deliveries of the same skill and target never activate again. */
export interface RemovedSkill {
    target: SkillTarget;
    skillId: string;
    slug?: string;
    revision: number;
}
export interface ManagedSkill {
    /** The installed artifact. Binding fields reflect the live permit that currently authorizes it. */
    delivery: ManagedDelivery;
    manifest: SkillManifest;
    ownerKind: SkillOwnerKind;
    body: string;
    /** Verified immutable tree inside the consumer root. Never reported to Gateway. */
    directory: string;
}
export interface SkillConsumerOptions {
    root: string;
    /** False when the root must already exist, e.g. an operator-chosen directory on a removable volume. Default true. */
    createRoot?: boolean;
    /** Package rule relaxations for this consumer. Only a personal library host accepts local paths. Default strict. */
    bundleRules?: SkillBundleRules;
    targetId: string;
    kind: SkillTarget['targetKind'];
    capabilities(): readonly string[];
    trust(): SkillVerifyContext;
    /** Must reject with an error carrying Gateway's `code` when Gateway answered with an error. */
    request<M extends 'plan' | 'download' | 'report' | 'status'>(method: M, data: SkillRequestMap[M]): Promise<unknown>;
    authority(target: SkillTarget): {
        grantEpoch: number;
        policyRevision: number;
    } | undefined;
    /** Local environment: connectors, logical resources, executor permissions. False defers. */
    available(target: SkillTarget, manifest: SkillManifest): boolean;
    /** Content policy for this executor. False fails the delivery as an invalid bundle. */
    validate?(skill: ManagedSkill): boolean;
    /** True only when the host is verifiably idle. Undefined means unknown and defers. */
    idle?(skill: ManagedSkill): Promise<boolean | undefined>;
    /** Make the verified tree current and confirm the host now resolves it. Throwing leaves an unknown result. */
    discover?(skill: ManagedSkill, previous?: ManagedSkill): Promise<boolean>;
    restore?(previous: ManagedSkill | undefined, attempted: ManagedSkill): Promise<void>;
    /** Stop exposing a removed skill. Called before the removal is committed and reported. Errors are ignored. */
    retire?(skill: ManagedSkill): Promise<void> | void;
    /**
     * True only when no host process may still read an inactive release tree. Undefined or false postpones
     * deleting old trees. Without this option and without `idle`, trees are deleted as soon as they are inactive.
     */
    quiet?(): Promise<boolean | undefined>;
}
/** Persisted phases. `applied` means switched locally but not yet acknowledged by Gateway. */
export type SkillInstallPhase = 'downloading' | 'downloaded' | 'verified' | 'waiting' | 'switching' | 'applied' | 'done' | 'failed' | 'unknown' | 'revoked' | 'removing' | 'removed';
export declare class SkillConsumer {
    private state?;
    private base?;
    private flight?;
    private readonly loaded;
    /** In memory only: after a restart nothing is exposed before Gateway re-authorizes it. */
    private readonly leases;
    private readonly presented;
    private readonly options;
    private readonly executor;
    constructor(options: SkillConsumerOptions);
    /** Single flight. Never call from a policy or business handler: it performs network and disk I/O. */
    sync(): Promise<void>;
    /** Drop every lease. Calls fail closed until the next successful sync re-authorizes them. */
    invalidate(): void;
    /** Live view: lease time, local authority and environment are checked on every call. */
    active(): ManagedSkill[];
    /** Local phase for diagnostics and tests. Contains no host paths. */
    phase(deliveryId: string): SkillInstallPhase | undefined;
    /** Completed removals. A projection keeps their names reserved so a same-name fallback cannot appear. */
    removed(): RemovedSkill[];
    private run;
    private pending;
    private path;
    private load;
    private save;
    /** Re-derive every fact from disk. The repacked bytes must equal the signed transport bundle. */
    private read;
    private now;
    /** Verify both signatures locally. Never trust HTTPS success or Gateway's description of the change. */
    private verify;
    private same;
    private call;
    /** Fresh permit for one known delivery. Its lease authorizes that skill on that exact target. */
    private inspect;
    private revoke;
    /** Local binding plus permit lifetime. Refresh near expiry rather than letting a download fail mid-way. */
    private authorize;
    private pull;
    /** Keep the installed version authorized by the newest permit for the same skill and target. */
    private renew;
    private advance;
    private fail;
    private download;
    /** Same-volume staging below the consumer root. Files are written, never executed. */
    private stage;
    private activeKey;
    private dependencies;
    private activate;
    private defer;
    /**
     * Stop exposing the skill on this exact target, commit a tombstone, then report. Older entries of the same
     * skill are superseded. Trees are deleted later by `cleanup`, only below this consumer's own root.
     */
    private remove;
    /** Delete inactive trees that a newer success or removal superseded. Revoked and unknown entries stay for inspection. */
    private cleanup;
    /** Remove only `releases/<deliveryId>` and the staging files named after that delivery. */
    private discard;
    /** Re-register recovered versions after a restart, once Gateway has re-authorized them. */
    private present;
    private queue;
    private flushReports;
    /** Same operationId and body until confirmed. An ambiguous result is resolved through `status`, never by reinstalling. */
    private send;
}
