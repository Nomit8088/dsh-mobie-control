import { type SkillRequestMap } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import { PlatformSkillKind } from './platform-skill-kind.ts';
import { type LifecycleMethod } from './platform-skill-lifecycle.ts';
export type Management = 'list' | 'diff' | 'preview' | 'configure' | 'review' | 'kind' | LifecycleMethod;
export declare class PlatformSkillReview extends PlatformSkillKind {
    private installs;
    private page;
    private compare;
    private change;
    /** Lifecycle requests map to one confirmed change, a preview of it, or a fork that needs no confirmation. */
    private lifecycleInput;
    protected manage(actor: SkillActor | {
        hostId: string;
        keyFingerprint: string;
        library: true;
    }, method: Management | 'status', input: SkillRequestMap[Management | 'status'], reauthenticate: () => void): Promise<{}>;
}
