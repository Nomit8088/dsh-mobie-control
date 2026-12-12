import { type SkillMethod } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import { PlatformSkillReview } from './platform-skill-review.ts';
type Actor = SkillActor | {
    hostId: string;
    keyFingerprint: string;
};
/** A host calling the personal-library channel. Library mode maps it to its owner. */
export type LibraryActor = {
    hostId: string;
    keyFingerprint: string;
    library: true;
};
export declare class PlatformSkillUploads extends PlatformSkillReview {
    private context;
    private authority;
    private begin;
    private active;
    private reserve;
    private clean;
    execute(actor: Actor | LibraryActor | {
        nodeId: string;
        keyFingerprint: string;
    }, method: SkillMethod, data: unknown, reauthenticate: () => void): Promise<any>;
}
export {};
