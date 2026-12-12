import { type SkillRequestMap, type SkillSummary } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import { PlatformSkillLifecycle, type LifecycleMethod } from './platform-skill-lifecycle.ts';
export type Management = 'list' | 'diff' | 'preview' | 'configure' | 'review' | LifecycleMethod;
export declare class PlatformSkillReview extends PlatformSkillLifecycle {
    private installs;
    private page;
    private compare;
    private change;
    /** Lifecycle requests map to one confirmed change, a preview of it, or a fork that needs no confirmation. */
    private lifecycleInput;
    protected manage(actor: SkillActor, method: Management | 'status', input: SkillRequestMap[Management | 'status'], reauthenticate: () => void): Promise<import("@dsh-mobile/protocol").SkillDiff | {
        revision: number;
    } | {
        items: SkillSummary[];
        nextCursor?: string;
    } | {
        state: string;
        receipt?: undefined;
    } | {
        state: string;
        receipt: {
            operationId: string;
            method: import("@dsh-mobile/protocol").SkillWriteMethod;
            parameterDigest: string;
            result: {
                revision: number;
            } | {
                skillId: string;
                revision: number;
            };
        };
    }>;
}
