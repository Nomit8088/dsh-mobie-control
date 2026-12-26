/** Gateway authority and group-scoped connection contracts for multi-account Bot groups. */
import { type BotSharedGroupPolicy } from "./bot-contracts.ts";
import { type BotGroupBotView } from "./bot-groups.ts";
export declare const BOT_SHARED_GROUP_INVITE_MAX_USES = 20;
export declare const BOT_SHARED_GROUP_INVITE_TTL_MS = 86400000;
export declare const PLATFORM_APP_BOT_GROUPS_PATH = "/api/v1/app/bot-groups";
export declare const PLATFORM_BOT_GROUP_CONNECT_PATH = "/api/v1/bot-group-connect";
export interface BotSharedGroupView extends BotSharedGroupPolicy {
    readonly nodeId: string;
    readonly revision: number;
    readonly bots: readonly BotGroupBotView[];
}
export interface AppBotGroupsResponse {
    readonly schemaVersion: 1;
    readonly canCreate: boolean;
    readonly canJoin: boolean;
    readonly groups: readonly BotSharedGroupView[];
}
export interface BotSharedGroupInvite {
    readonly inviteId: string;
    readonly maxUses: number;
    readonly usedCount: number;
    readonly expiresAt: number;
    readonly status: "active" | "revoked" | "expired";
}
export interface BotSharedGroupInvitesResponse {
    readonly revision: number;
    readonly invites: readonly BotSharedGroupInvite[];
    readonly token?: string;
}
export interface BotSharedGroupConnectRequest {
    readonly groupId: string;
    readonly registrationId: string;
}
export declare const isBotSharedGroupInviteToken: (value: unknown) => value is string;
export declare const isBotSharedGroupInviteId: (value: unknown) => value is string;
export declare const parseAppBotGroupsResponse: (value: unknown) => AppBotGroupsResponse | null;
export declare const parseBotSharedGroupResult: (value: unknown) => {
    readonly group: BotSharedGroupView;
} | null;
export declare const parseBotSharedGroupRetired: (value: unknown) => {
    readonly groupId: string;
    readonly retired: true;
} | null;
export declare const parseBotSharedGroupInvitesResponse: (value: unknown) => BotSharedGroupInvitesResponse | null;
export declare const parseBotSharedGroupConnectRequest: (value: unknown) => BotSharedGroupConnectRequest | null;
