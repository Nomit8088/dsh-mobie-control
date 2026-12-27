import { type BotAccountPermissions, type BotAccountSpacePolicy, type PlatformBotSpaceListRequest, type PlatformBotSpaceListResponse, type PlatformBotSpacePolicyRequest, type PlatformBotSpacePolicyResponse } from '@dsh-mobile/protocol';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
/** Upper bound of one account's stored space section, so one account cannot exhaust the signed node policy budget. */
export declare const BOT_SPACE_SECTION_MAX_BYTES: number;
type Projection = (now: number, nodeId: string, restrictive: boolean) => void;
export interface BotSpaceActor {
    readonly accountId: string;
    /** Web console caller: an admin may narrow another account's space (disable only, never widen). */
    readonly console?: boolean;
}
/** Live account scope the signed projection intersects with. */
export interface BotSpaceProjectionScope {
    readonly active: boolean;
    readonly knowledgeHub?: boolean;
    readonly permissions: BotAccountPermissions;
    /** DSH hosts signed in the same account entry. */
    readonly hostIds: ReadonlySet<string>;
}
/**
 * Space policy ledger (design 09). Gateway records the trusted upper bound of each personal Bot space and signs
 * the effective intersection into the node policy; nodes narrow it further with live local state.
 */
export declare class PlatformBotSpaces {
    private readonly store;
    private readonly control;
    private readonly project;
    private readonly supportsKnowledgeHub;
    constructor(store: PlatformStore, control: PlatformControl, project: Projection, supportsKnowledgeHub?: (nodeId: string) => boolean);
    private get;
    private all;
    private run;
    private personal;
    private accountRevision;
    private resources;
    private storedGrant;
    /** Owner view of the stored configuration (not the live intersection), for compare-and-set editing. */
    list(accountId: string, input: PlatformBotSpaceListRequest): PlatformBotSpaceListResponse;
    setPolicy(actor: BotSpaceActor, input: PlatformBotSpacePolicyRequest): PlatformBotSpacePolicyResponse;
    /**
     * Effective signed section for one account on one node, or null when it is omitted. Called while building a
     * node policy inside the enqueuing transaction. Any change of the projected content bumps the space and
     * account revisions unless an owner write already did; a resource that stops being projected gets a new
     * revision so its return is distinguishable.
     */
    projectAccount(nodeId: string, accountId: string, scope: BotSpaceProjectionScope, now: number): BotAccountSpacePolicy | null;
    private setProjected;
    /** Records the projected digest; bumps the revision only when the content changed without an owner write. */
    private reconcile;
}
export {};
