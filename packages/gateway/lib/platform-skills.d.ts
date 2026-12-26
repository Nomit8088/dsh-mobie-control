import { type SkillDiff, type SkillDelivery, type SkillLibraryHealthReport, type SkillLibraryHostHealth, type SkillManifest, type SkillNew, type SkillOwnerKind, type SkillReport, type SkillRequestMap, type SkillRole, type SkillTarget } from '@dsh-mobile/protocol';
import { SkillFiles, type ArtifactFacts } from './platform-skill-files.ts';
import { type ControlStore } from './platform-control-helpers.ts';
import { skillSubject, type SkillActor } from './platform-skill-access.ts';
import type { PlatformSigning } from './platform-signing.ts';
/** `library` marks the personal-library host identity: it may only touch its owner's personal skills. */
export type Subject = ReturnType<typeof skillSubject> & {
    library?: boolean;
};
export type SkillLibraryOptions = {
    library?: boolean;
};
type Edit = {
    operationId: string;
    expectedRevision: number;
};
type Candidate = Edit & {
    skillId: string;
    baseReleaseId?: string;
    manifest: SkillManifest;
    bundleDigest: string;
    treeDigest: string;
    bytes: number;
};
export type Change = Edit & {
    skillId: string;
} & ({
    action: 'publish' | 'reject';
    candidateId: string;
} | ({
    action: 'configure';
} & Omit<SkillRequestMap['configure'], 'changeDigest' | 'confirmationId'>));
export type Item = {
    skill_id: string;
    slug: string;
    name: string;
    description: string;
    owner_kind: SkillOwnerKind;
    owner_id: string;
    upstream_id: string | null;
    base_release_id: string | null;
    current_release_id: string | null;
    revision: number;
    targets: string;
    publish_mode: 'auto' | 'confirm';
    role: SkillRole | null;
    allow_fork: number | null;
    retired_revision: number | null;
    ignored_upstream_release_id: string | null;
};
type CandidateRow = {
    author_id: string;
    candidate_id: string;
    manifest: string;
    manifest_digest: string;
    bundle_digest: string;
    tree_digest: string;
    bytes: number;
    base_release_id: string | null;
    state: string;
};
type Receipt = {
    skillId: string;
    revision: number;
};
export type InstallState = 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown' | 'removed';
type CurrentChange = {
    payload: SkillDelivery;
    state: InstallState;
    ownerKind: SkillOwnerKind;
    signature: string;
    selection: string;
    dependencyIds: string[];
    slug: string;
};
export declare function manifestDiff(before: SkillManifest | null, after: SkillManifest): SkillDiff;
type Operation = {
    skill_id: string;
    parameter_digest: string;
    receipt: string;
};
export declare const selectItem = "SELECT s.*,a.role,a.allow_fork FROM platform_skills s LEFT JOIN platform_skill_access a\n  ON a.skill_id=s.skill_id AND a.subject_id=?";
export declare function access(who: Subject, item: Item): SkillRole | null;
/** Internal metadata boundary. Callers supply authenticated identities and verified package facts, never package bytes. */
export declare class PlatformSkills {
    protected readonly store: ControlStore;
    protected readonly files: SkillFiles;
    protected readonly signing: PlatformSigning;
    /** Personal library mode (Gateway switch `skillLibrary`). Off keeps every P1 rule unchanged. */
    protected readonly library: boolean;
    constructor(store: ControlStore, signing: PlatformSigning, options?: SkillLibraryOptions);
    protected item(who: Subject, skillId: string, minimum?: SkillRole): Item;
    /** In library mode the owner's personal skills publish automatically to all of the owner's eligible computers. */
    protected libraryOwned(who: Pick<Subject, 'accountId'>, item: Pick<Item, 'owner_kind' | 'owner_id'>): boolean;
    /**
     * The owner's host identity in library mode: exclusive, owner member enabled and policy applied, as for a delivery.
     * The subject binds only stable fields, so routine policy renewal keeps previews and receipts valid.
     */
    protected librarySubject(actor: {
        hostId: string;
        keyFingerprint: string;
    }, now: number): Subject;
    /** Delivery authority, or null for a library target that is not authorized right now. */
    protected bindings(targets: SkillTarget[], now: number, lenient: boolean): ({
        fingerprint: string | number | bigint | NodeJS.NonSharedUint8Array | null;
        endpointEpoch: number;
        grantEpoch: number;
    } | null)[];
    /**
     * Library targets: every host the owner holds by fixed claim that is eligible now or already targeted, sorted, then the
     * recorded node targets. Unauthorized entries stay recorded but receive nothing until they are eligible again.
     */
    protected libraryTargets(item: Pick<Item, 'owner_id' | 'targets'>, now: number): SkillTarget[];
    /** Run one target's writes atomically, skipping it on a refusal. Library distribution must not let one host block the rest. */
    protected attempt(run: () => void): boolean;
    /**
     * Library mode: bring one host up to date with every live personal skill of its owner. Called after the host's policy
     * ACK and on each of its plans. Retired skills and local uninstalls are left alone. Never throws for one skill.
     */
    syncLibraryHost(hostId: string, now: number): void;
    /** Content ignoring the version, i.e. the manifest fields and every file except `manifest.yaml` itself. */
    protected contentKey(manifest: SkillManifest): string;
    /** Record a redacted personal-library health heartbeat for an eligible exclusive host, stamping server time. */
    reportLibraryHealth(actor: {
        hostId: string;
        keyFingerprint: string;
    }, report: SkillLibraryHealthReport): {
        ok: true;
        reportedAt: number;
    };
    /** Query redacted personal-library health snapshots for hosts still exclusively claimed by `accountId`. */
    protected queryLibraryHostsHealth(accountId: string, now: number): SkillLibraryHostHealth[];
    /** Read redacted per-host personal-library health snapshots for an authenticated app or admin caller. */
    listLibraryHostsHealth(actor: SkillActor, reauthenticate?: () => void): SkillLibraryHostHealth[];
    list(actor: SkillActor): {
        skillId: string;
        slug: string;
        name: string;
        description: string;
        ownerKind: SkillOwnerKind;
        ownerId: string;
        revision: number;
        role: SkillRole | null;
        releaseId: string | null;
    }[];
    protected operation(subject: string, method: string, operationId: string): Operation | undefined;
    status(actor: SkillActor, method: string, operationId: string): Receipt | null;
    private checkReceipt;
    private forkSource;
    protected record<T extends Receipt>(subject: string, method: string, request: {
        operationId: string;
    }, now: number, run: () => T, check: (skillId: string) => void): T;
    private write;
    protected insert(input: SkillNew, upstreamId?: string, baseReleaseId?: string): {
        upstreamId?: string | undefined;
        baseReleaseId?: string | undefined;
        skillId: string;
        revision: number;
    };
    create(actor: SkillActor, request: Edit & {
        newSkill: SkillNew;
    }): {
        upstreamId?: string | undefined;
        baseReleaseId?: string | undefined;
        skillId: string;
        revision: number;
    };
    fork(actor: SkillActor, request: SkillRequestMap['fork']): {
        skillId: string;
        revision: number;
        baseReleaseId: string;
    };
    /**
     * A fork is a new personal skill whose first release reuses the exact upstream artifact. Upstream access is
     * checked now and on every later difference request. The copy is never installed until its owner chooses targets.
     */
    protected forkCopy(who: Subject, request: SkillRequestMap['fork'], now: number): {
        artifacts: (ArtifactFacts & {
            manifest: string;
            version: string;
            candidate_id: string;
        })[];
        skillId: string;
        commit: () => {
            skillId: string;
            revision: number;
            baseReleaseId: string;
        };
    };
    /** New immutable release of `skillId` that reuses an already verified artifact, e.g. a fork or a fast-forward. */
    protected copyRelease(who: Subject, skillId: string, baseReleaseId: string, source: ArtifactFacts & {
        manifest: string;
        version: string;
    }, now: number): string;
    candidate(actor: SkillActor, request: Candidate): {
        skillId: string;
        candidateId: string;
        state: "pending" | "conflict";
        revision: number;
    };
    protected insertCandidate(who: Subject, request: Candidate): {
        skillId: string;
        candidateId: string;
        state: "pending" | "conflict";
        revision: number;
    };
    /**
     * Library: a candidate whose content equals the current release, whatever its baseline, is already in sync. It is kept
     * as a published record of that release, no version is created and no other candidate changes state.
     */
    protected syncedCandidate(who: Subject, request: Candidate): {
        skillId: string;
        candidateId: string;
        state: "published";
        revision: number;
        releaseId: string;
    } | undefined;
    protected checkDependencies(subject: Subject, skillId: string, manifest: SkillManifest): (ArtifactFacts & {
        skill_id: string;
        release_id: string;
        revision: number;
    })[];
    protected prepare(who: Subject, change: Change, now: number): {
        item: Item;
        candidate: CandidateRow | undefined;
        changeDigest: string;
        targets: SkillTarget[];
        authorities: ({
            fingerprint: string | number | bigint | NodeJS.NonSharedUint8Array | null;
            endpointEpoch: number;
            grantEpoch: number;
        } | null)[];
        artifacts: ArtifactFacts[];
        baseline: CandidateRow | undefined;
        existing: Record<string, import("node:sqlite").SQLOutputValue>[];
        autoScope: string;
        dependencies: (ArtifactFacts & {
            skill_id: string;
            release_id: string;
            revision: number;
        })[];
        library: boolean;
    };
    preview(actor: SkillActor, change: Change): {
        skillId: string;
        revision: number;
        diff: SkillDiff;
        confirmationId: string;
        changeDigest: string;
        expiresAt: number;
    };
    protected issueConfirmation(who: Subject, change: Change, now: number): {
        skillId: string;
        revision: number;
        diff: SkillDiff;
        confirmationId: string;
        changeDigest: string;
        expiresAt: number;
    };
    /** Manifest of any release by ID. Internal lineage only: callers check visibility of upstream releases. */
    protected releaseManifest(releaseId: string): SkillManifest;
    /** Scopes with an active local uninstall. Maintainer configuration never reinstalls them. */
    protected localRemovals(skillId: string): string[];
    commit(actor: SkillActor, change: Change & {
        confirmationId: string;
        changeDigest: string;
    }): {
        skillId: string;
        revision: number;
        state: "published";
        releaseId: string;
    } | {
        skillId: string;
        revision: number;
        state: "rejected";
        releaseId?: undefined;
    } | {
        skillId: string;
        revision: number;
        state?: undefined;
        releaseId?: undefined;
    };
    protected apply(who: Subject, change: Change & {
        confirmationId: string;
        changeDigest: string;
    }, now: number): {
        skillId: string;
        revision: number;
        state: "published";
        releaseId: string;
    } | {
        skillId: string;
        revision: number;
        state: "rejected";
        releaseId?: undefined;
    } | {
        skillId: string;
        revision: number;
        state?: undefined;
        releaseId?: undefined;
    };
    protected autoPublish(who: Subject, change: Change, now: number): {
        skillId: string;
        revision: number;
        state: "published";
        releaseId: string;
    } | {
        skillId: string;
        revision: number;
        state: "rejected";
        releaseId?: undefined;
    } | {
        skillId: string;
        revision: number;
        state?: undefined;
        releaseId?: undefined;
    } | undefined;
    /**
     * Library: the owner's candidate on the current baseline (or the first import) publishes once its dependencies resolve.
     * Host origin, scripts, names, the configured scope and unknown installs elsewhere do not hold it back.
     */
    private autoPublishLibrary;
    private publishChange;
    /**
     * Point each target at `releaseId` with a higher target revision. `kept` lists previous targets whose unchanged
     * install stays as is. A locally uninstalled scope gets nothing until its owner restores it.
     */
    protected distribute(item: Pick<Item, 'skill_id' | 'slug'>, releaseId: string, targets: SkillTarget[], authorities: unknown[], now: number, kept?: SkillTarget[], action?: 'install' | 'rollback'): void;
    /** Library distribution: each target independently, so a busy name slot on one computer does not block the others. */
    protected distributeLibrary(item: Pick<Item, 'skill_id' | 'slug'>, releaseId: string, targets: SkillTarget[], authorities: unknown[], now: number, kept?: SkillTarget[], action?: 'install' | 'rollback'): void;
    protected slotOf(target: SkillTarget): string;
    protected nextRevision(target: SkillTarget): number;
    /**
     * Replace this skill's install on one scope by a removal with a higher target revision. The slot stays owned by
     * the skill until the endpoint reports removed, so a same-name skill never displaces an unconfirmed one.
     */
    protected removeFrom(item: Pick<Item, 'skill_id' | 'slug'>, target: SkillTarget, now: number): boolean;
    private install;
    protected current(target: SkillTarget, since: number, now: number): CurrentChange[];
    protected issue(subject: string, change: CurrentChange, now: number): {
        signed: {
            schemaVersion: 1;
            issuer: string;
            kid: string;
        } & {
            purpose: "host-skill-delivery" | "bot-skill-delivery";
            payload: SkillDelivery;
        } & {
            signature: string;
        };
        release: ({
            schemaVersion: 1;
            issuer: string;
            kid: string;
        } & {
            purpose: "skill-release";
            payload: import("@dsh-mobile/protocol").SkillReleaseEvidence;
        } & {
            signature: string;
        }) | undefined;
    };
    protected checkPermit(subject: string, change: CurrentChange, now: number): void;
    /** Target must be resolved from the enrolled endpoint and its granted projection. */
    plan(target: SkillTarget, sinceRevision: number): ({
        schemaVersion: 1;
        issuer: string;
        kid: string;
    } & {
        purpose: "host-skill-delivery" | "bot-skill-delivery";
        payload: SkillDelivery;
    } & {
        signature: string;
    })[];
    report(target: SkillTarget, report: SkillReport): {
        appliedDeliveryId?: string | undefined;
        skillId: string;
        revision: number;
    };
    protected recordReport(subject: string, report: SkillReport, current: CurrentChange, now: number): {
        appliedDeliveryId?: string | undefined;
        skillId: string;
        revision: number;
    };
}
export {};
