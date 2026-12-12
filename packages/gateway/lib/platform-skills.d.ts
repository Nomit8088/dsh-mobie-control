import { type SkillDiff, type SkillManifest, type SkillNew, type SkillOwnerKind, type SkillReport, type SkillRequestMap, type SkillRole, type SkillTarget } from '@dsh-mobile/protocol';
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
type Change = Edit & {
    skillId: string;
} & ({
    action: 'publish' | 'reject';
    candidateId: string;
} | ({
    action: 'configure';
} & Omit<SkillRequestMap['configure'], 'changeDigest' | 'confirmationId'>));
type Item = {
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
type Receipt = {
    skillId: string;
    revision: number;
};
type Operation = {
    skill_id: string;
    parameter_digest: string;
    receipt: string;
};
/** Internal metadata boundary. Callers supply authenticated identities and verified package facts, never package bytes. */
export declare class PlatformSkills {
    protected readonly store: ControlStore;
    private readonly signing;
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
    private record;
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
    protected checkDependencies(who: Subject, skillId: string, manifest: SkillManifest): void;
    private prepare;
    preview(actor: SkillActor, change: Change): {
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
    } | {
        state: "published";
        releaseId: string | null;
        skillId: string;
        revision: number;
    } | {
        state: "rejected";
        skillId: string;
        revision: number;
    };
    private install;
    private current;
    /** Target must be resolved from the enrolled endpoint and its granted projection. */
    plan(target: SkillTarget, sinceRevision: number): import("@dsh-mobile/protocol").SkillSigned[];
    report(target: SkillTarget, report: SkillReport): {
        skillId: string;
        revision: number;
    };
}
export {};
