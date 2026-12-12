import { type SkillMethod } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import { PlatformSkillReview } from './platform-skill-review.ts';
type Actor = SkillActor | {
    hostId: string;
    keyFingerprint: string;
};
export declare class PlatformSkillUploads extends PlatformSkillReview {
    private context;
    private authority;
    private begin;
    private active;
    private reserve;
    private clean;
    execute(actor: Actor | {
        nodeId: string;
        keyFingerprint: string;
    }, method: SkillMethod, data: unknown, reauthenticate: () => void): Promise<any>;
}
export {};
