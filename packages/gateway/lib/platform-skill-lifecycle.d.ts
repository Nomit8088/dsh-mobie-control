import { type SkillDiff, type SkillRemoval, type SkillRequestMap, type SkillRole, type SkillTrack } from '@dsh-mobile/protocol';
import type { ArtifactFacts } from './platform-skill-files.ts';
import { PlatformSkills, type Item, type Subject } from './platform-skills.ts';
type Edit = {
    operationId: string;
    expectedRevision: number;
};
export type LifecycleChange = Edit & ({
    action: 'rollback';
    skillId: string;
    releaseId: string;
} | ({
    action: 'remove' | 'restore';
} & SkillRemoval) | ({
    action: 'track';
} & SkillTrack));
export type LifecycleMethod = 'fork' | 'rollback' | 'remove' | 'restore' | 'track';
type Receipt = {
    skillId: string;
    revision: number;
    [key: string]: unknown;
};
/** Everything a confirmation binds. `commit` re-runs nothing: callers recompute facts and compare digests first. */
export interface LifecycleFacts {
    skillId: string;
    changeDigest: string;
    diff: SkillDiff;
    artifacts: ArtifactFacts[];
    commit(): Receipt;
}
export declare function lifecycleMethod(action: string): action is 'rollback' | 'remove' | 'restore' | 'track';
/** Minimum role for a lifecycle change. Only the target's own account may uninstall or restore it locally. */
export declare function lifecycleRole(change: Pick<LifecycleChange, 'action'> & {
    mode?: string;
}): SkillRole;
/**
 * Rollback, local uninstall, retirement, restore and upstream tracking. Each change has a server-side digest over
 * every fact it depends on, so a confirmation cannot be replayed after the skill, targets or authority moved on.
 */
export declare class PlatformSkillLifecycle extends PlatformSkills {
    private release;
    /** Install slots of this skill with the scope of their current delivery. */
    private slots;
    private removal;
    /** The caller's own scopes on one endpoint, from desired targets and from existing installs. */
    private ownScopes;
    private bump;
    private authorities;
    /** Desired targets that may receive an install now: not locally uninstalled. */
    private reachable;
    /**
     * Targets of a rollback or restore. Library: all of the owner's eligible computers plus the recorded node targets, with
     * unauthorized ones kept as null authorities. `record` stores the full set, `targets` excludes local uninstalls.
     */
    private redistribution;
    private redistribute;
    forkFacts(who: Subject, request: SkillRequestMap['fork'], now: number): LifecycleFacts;
    lifecycle(who: Subject, change: LifecycleChange, now: number): LifecycleFacts;
    private rollback;
    private local;
    private retire;
    /** Current upstream state for a fork, or undefined when the caller can no longer see the upstream. */
    protected upstreamOf(who: Subject, item: Item): Item | undefined;
    /** Same rule as forking: visible and fork-allowed, owned, or builtin for an administrator. */
    protected forkView(who: Subject, skillId: string): Item;
    /** True when the fork's current tree differs from the upstream release it is based on. */
    protected modified(item: Item): boolean;
    private track;
}
export {};
