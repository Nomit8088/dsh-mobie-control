import { type SkillResponseMap } from '@dsh-mobile/protocol';
import { type SkillEndpoint } from './platform-skill-access.ts';
import { PlatformSkills } from './platform-skills.ts';
type Method = 'plan' | 'download' | 'report' | 'status';
export declare class PlatformSkillDelivery extends PlatformSkills {
    private page;
    private lookup;
    pull(actor: SkillEndpoint, method: Method, data: unknown, reauthenticate: () => void): Promise<SkillResponseMap[Method]>;
}
export {};
