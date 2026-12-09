/** Gateway authority and group-scoped connection contracts for multi-account Bot groups. */
import {
  BOT_SHARED_GROUP_MAX_PER_ACCOUNT, checkArray, checkBotSharedGroupPolicy,
  isBotNodeId, isPlainRecord, isRegistrationId, positiveInt, type BotSharedGroupPolicy,
} from "./bot-contracts.ts";
import { BOT_GROUP_MAX_BOTS, isBotGroupId } from "./bot-group-base.ts";
import { isBotGroupBotView, type BotGroupBotView } from "./bot-groups.ts";
import { platformParseData } from "./platform-data.ts";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";

export const BOT_SHARED_GROUP_INVITE_MAX_USES = 20;
export const BOT_SHARED_GROUP_INVITE_TTL_MS = 86_400_000;
export const PLATFORM_APP_BOT_GROUPS_PATH = "/api/v1/app/bot-groups";
export const PLATFORM_BOT_GROUP_CONNECT_PATH = "/api/v1/bot-group-connect";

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

export const isBotSharedGroupInviteToken = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("bgi_") && isPlatformBase64url(value.slice(4), 32);
export const isBotSharedGroupInviteId = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("bgi_") && isPlatformBase64url(value.slice(4), 16);

function checkGroupView(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const { nodeId, revision, bots, ...policy } = value;
  if (!isBotNodeId(nodeId) || !positiveInt(revision) || !checkBotSharedGroupPolicy(policy)
    || !checkArray<BotGroupBotView>(isBotGroupBotView, bot => bot.botId, BOT_GROUP_MAX_BOTS)(bots)) return false;
  const items = bots as BotGroupBotView[];
  return items.length === policy.botIds.length && items.every((bot, i) => bot.botId === policy.botIds[i] && bot.status === "active");
}

function checkInvite(value: unknown): boolean {
  if (!platformExact(value, {
    inviteId: isBotSharedGroupInviteId,
    maxUses: v => positiveInt(v) && (v as number) <= BOT_SHARED_GROUP_INVITE_MAX_USES,
    usedCount: platformInteger, expiresAt: positiveInt,
    status: v => v === "active" || v === "revoked" || v === "expired",
  })) return false;
  const invite = value as BotSharedGroupInvite;
  return invite.usedCount >= 0 && invite.usedCount <= invite.maxUses;
}

export const parseAppBotGroupsResponse = (value: unknown): AppBotGroupsResponse | null =>
  platformParseData(value, v => platformExact(v, {
    schemaVersion: n => n === 1, canCreate: b => typeof b === "boolean", canJoin: b => typeof b === "boolean",
    groups: checkArray<BotSharedGroupView>(checkGroupView, group => group.groupId, BOT_SHARED_GROUP_MAX_PER_ACCOUNT),
  }));
export const parseBotSharedGroupResult = (value: unknown): { readonly group: BotSharedGroupView } | null =>
  platformParseData(value, v => platformExact(v, { group: checkGroupView }));
export const parseBotSharedGroupRetired = (value: unknown): { readonly groupId: string; readonly retired: true } | null =>
  platformParseData(value, v => platformExact(v, { groupId: isBotGroupId, retired: b => b === true }));
export const parseBotSharedGroupInvitesResponse = (value: unknown): BotSharedGroupInvitesResponse | null =>
  platformParseData(value, v => isPlainRecord(v) && platformExact(v, {
    revision: positiveInt, invites: checkArray<BotSharedGroupInvite>(checkInvite, invite => invite.inviteId, 100),
    ...(Object.hasOwn(v, "token") ? { token: isBotSharedGroupInviteToken } : {}),
  }));
export const parseBotSharedGroupConnectRequest = (value: unknown): BotSharedGroupConnectRequest | null =>
  platformParseData(value, v => platformExact(v, { groupId: isBotGroupId, registrationId: isRegistrationId }));
