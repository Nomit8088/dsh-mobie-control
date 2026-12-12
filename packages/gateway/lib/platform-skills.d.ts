import { type SkillDiff, type SkillDelivery, type SkillManifest, type SkillNew, type SkillOwnerKind, type SkillReport, type SkillRequestMap, type SkillRole, type SkillTarget } from '@dsh-mobile/protocol';
import { SkillFiles, type ArtifactFacts } from './platform-skill-files.ts';
import { type ControlStore } from './platform-control-helpers.ts';
import { skillSubject, type SkillActor } from './platform-skill-access.ts';
import type { PlatformSigning } from './platform-signing.ts';
export type Subject = ReturnType<typeof skillSubject>;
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
export type InstallState = 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown';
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
    constructor(store: ControlStore, signing: PlatformSigning);
    protected item(who: Subject, skillId: string, minimum?: SkillRole): Item;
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
        upstreamId?: string | undefined;
        baseReleaseId?: string | undefined;
        skillId: string;
        revision: number;
    };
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
    protected checkDependencies(who: Subject, skillId: string, manifest: SkillManifest): (ArtifactFacts & {
        skill_id: string;
        release_id: string;
        revision: number;
    })[];
    protected prepare(who: Subject, change: Change, now: number): {
        item: Item;
        candidate: CandidateRow | undefined;
        changeDigest: string;
        targets: SkillTarget[];
        authorities: {
            fingerprint: string | number | bigint | NodeJS.NonSharedUint8Array | null;
            endpointEpoch: number;
            grantEpoch: number;
        }[];
        artifacts: ArtifactFacts[];
        baseline: CandidateRow | undefined;
        existing: Record<string, import("node:sqlite").SQLOutputValue>[];
        autoScope: string;
        dependencies: (ArtifactFacts & {
            skill_id: string;
            release_id: string;
            revision: number;
        })[];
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
    private publishChange;
    private install;
    protected current(target: SkillTarget, since: number, now: number): Array<{
        payload: SkillDelivery;
        state: InstallState;
        ownerKind: SkillOwnerKind;
        signature: string;
        selection: string;
        dependencyIds: string[];
        slug: string;
    }>;
    protected issue(subject: string, change: ReturnType<PlatformSkills['current']>[number], now: number): {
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
        release: {
            schemaVersion: 1;
            issuer: string;
            kid: string;
        } & {
            purpose: "skill-release";
            payload: import("@dsh-mobile/protocol").SkillReleaseEvidence;
        } & {
            signature: string;
        };
    };
    protected checkPermit(subject: string, change: ReturnType<PlatformSkills['current']>[number], now: number): void;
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
    protected recordReport(subject: string, report: SkillReport, current: ReturnType<PlatformSkills['current']>[number], now: number): {
        appliedDeliveryId?: string | undefined;
        skillId: string;
        revision: number;
    };
}
export {};
