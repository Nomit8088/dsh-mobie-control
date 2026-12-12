import { type SkillResponseMap } from '@dsh-mobile/protocol';
import { type SkillEndpoint } from './platform-skill-access.ts';
import { PlatformSkills } from './platform-skills.ts';
type Method = 'plan' | 'download' | 'report' | 'status' | 'inventory';
/** Bot plain-text rule for `SKILL.md`, applied before any byte reaches a node and before a skill may gain the bot executor. */
export declare function isBotSkillBody(body: string): boolean;
export declare class PlatformSkillDelivery extends PlatformSkills {
    private page;
    private lookup;
    /**
     * Library: DSH-only personal skills that recorded this node's Bots, each with the owner's eligible computers and whether
     * they installed it. Status only, no artifact or permit. A Bot target whose delivery authority lapsed is left out.
     */
    private inventory;
    pull(actor: SkillEndpoint, method: Method, data: unknown, reauthenticate: () => void): Promise<SkillResponseMap[Method]>;
}
export {};
