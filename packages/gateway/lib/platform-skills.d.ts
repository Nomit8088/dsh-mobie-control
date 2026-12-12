import { type SkillDiff, type SkillManifest, type SkillNew, type SkillOwnerKind, type SkillReport, type SkillRequestMap, type SkillRole, type SkillTarget } from '@dsh-mobile/protocol';
import { type ControlStore } from './platform-control-helpers.ts';
import { type SkillActor } from './platform-skill-access.ts';
import type { PlatformSigning } from './platform-signing.ts';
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
type Receipt = {
    skillId: string;
    revision: number;
};
/** Internal metadata boundary. Callers supply authenticated identities and verified package facts, never package bytes. */
export declare class PlatformSkills {
    private readonly store;
    private readonly signing;
    constructor(store: ControlStore, signing: PlatformSigning);
    private item;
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
    private operation;
    status(actor: SkillActor, method: string, operationId: string): Receipt | null;
    private checkReceipt;
    private forkSource;
    private record;
    private write;
    private insert;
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
        state: string;
        revision: number;
    };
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
