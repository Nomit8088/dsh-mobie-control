import { type SkillRequestMap, type SkillSummary } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import { PlatformSkills } from './platform-skills.ts';
export type Management = 'list' | 'diff' | 'preview' | 'configure' | 'review';
export declare class PlatformSkillReview extends PlatformSkills {
    private installs;
    private page;
    private compare;
    private change;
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
            };
        };
    }>;
}
