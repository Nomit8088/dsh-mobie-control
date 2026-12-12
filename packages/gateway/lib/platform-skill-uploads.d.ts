import { type SkillResponseMap } from '@dsh-mobile/protocol';
import { type SkillActor } from './platform-skill-access.ts';
import { PlatformSkills } from './platform-skills.ts';
import type { PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
type Actor = SkillActor | {
    hostId: string;
    keyFingerprint: string;
};
type Method = 'begin' | 'upload' | 'candidate';
export declare class PlatformSkillUploads extends PlatformSkills {
    private readonly files;
    constructor(store: PlatformStore, signing: PlatformSigning);
    private context;
    private authority;
    private begin;
    private active;
    private reserve;
    private clean;
    execute(actor: Actor, method: Method | 'status', data: unknown, reauthenticate: () => void): Promise<SkillResponseMap[Method | 'status']>;
}
export {};
