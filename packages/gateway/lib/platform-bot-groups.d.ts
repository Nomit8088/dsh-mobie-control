import { type AppBotGroupsResponse, type BotSharedGroupInvitesResponse, type BotSharedGroupPolicy, type BotSharedGroupView } from '@dsh-mobile/protocol';
import type { PlatformStore } from './platform-store.ts';
export declare const appBotGroupPaths: {
    readonly create: "/api/v1/app/bot-groups";
    readonly update: "/api/v1/app/bot-groups/update";
    readonly join: "/api/v1/app/bot-groups/join";
    readonly leave: "/api/v1/app/bot-groups/leave";
    readonly dissolve: "/api/v1/app/bot-groups/dissolve";
    readonly remove: "/api/v1/app/bot-groups/members/remove";
    readonly invites: "/api/v1/app/bot-groups/invites";
};
export declare const adminBotGroupDissolvePath = "/api/v1/admin/bot-groups/dissolve";
export declare const consoleBotGroupDissolvePath = "/console/bots/groups/dissolve";
type GroupPath = typeof appBotGroupPaths[keyof typeof appBotGroupPaths];
type GroupResult = {
    group: BotSharedGroupView;
};
type RetiredResult = {
    groupId: string;
    retired: true;
};
/** Gateway is the only writer of group membership. Call mutations within the authority transaction. */
export declare class PlatformBotGroups {
    private readonly store;
    private readonly project;
    onMembershipRevoked?: (groupId: string, accountIds: readonly string[], now: number) => void;
    constructor(store: PlatformStore, project: (now: number, nodeId: string, restrictive: boolean) => void);
    private get;
    private all;
    private run;
    private group;
    private eligibleMembers;
    /** True when both accounts are active members of the same active shared group. */
    sharesActiveGroup(accountId: string, otherAccountId: string): boolean;
    private membershipGroups;
    memberNodes(accountId: string): string[];
    private accountNode;
    private nodeAvailable;
    private owner;
    private checkRevision;
    private selectedBots;
    private botViews;
    private checkedBots;
    private policy;
    private view;
    private result;
    directory(accountId: string): AppBotGroupsResponse;
    private nodeGroups;
    policies(nodeId: string, permanentlyRevoked: boolean): BotSharedGroupPolicy[] | undefined;
    activeOnNode(nodeId: string): boolean;
    scope(accountId: string, groupId: string): {
        nodeId: string;
        groupScope: {
            groupId: string;
            groupEpoch: number;
            memberEpoch: number;
        };
    };
    mutate(path: GroupPath, accountId: string, registrationId: string, body: unknown, now: number): GroupResult | RetiredResult | BotSharedGroupInvitesResponse;
    private create;
    private writeBots;
    private update;
    private join;
    private bumpMembership;
    private invalidateGroupPushMember;
    private invalidateGroupPush;
    private invalidateNodeGroupPush;
    private removeMember;
    private leave;
    private remove;
    private retire;
    private dissolve;
    adminDissolve(accountId: string, body: unknown): RetiredResult;
    adminGroups(): {
        groupId: string;
        nodeId: string;
        revision: number;
        memberCount: number;
        botCount: number;
    }[];
    private inviteStatus;
    private invites;
    reconcileAccount(accountId: string, now: number): string[];
    retireNode(nodeId: string, now: number): void;
    removeBot(nodeId: string, botId: string, now: number): boolean;
}
export {};
