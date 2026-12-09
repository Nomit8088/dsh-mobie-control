/** Gateway authority and group-scoped connection contracts for multi-account Bot groups. */
import { BOT_SHARED_GROUP_MAX_PER_ACCOUNT, checkArray, checkBotSharedGroupPolicy, isBotNodeId, isPlainRecord, isRegistrationId, positiveInt, } from "./bot-contracts.js";
import { BOT_GROUP_MAX_BOTS, isBotGroupId } from "./bot-group-base.js";
import { isBotGroupBotView } from "./bot-groups.js";
import { platformParseData } from "./platform-data.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export const BOT_SHARED_GROUP_INVITE_MAX_USES = 20;
export const BOT_SHARED_GROUP_INVITE_TTL_MS = 86_400_000;
export const PLATFORM_APP_BOT_GROUPS_PATH = "/api/v1/app/bot-groups";
export const PLATFORM_BOT_GROUP_CONNECT_PATH = "/api/v1/bot-group-connect";
export const isBotSharedGroupInviteToken = (value) => typeof value === "string" && value.startsWith("bgi_") && isPlatformBase64url(value.slice(4), 32);
export const isBotSharedGroupInviteId = (value) => typeof value === "string" && value.startsWith("bgi_") && isPlatformBase64url(value.slice(4), 16);
function checkGroupView(value) {
    if (!isPlainRecord(value))
        return false;
    const { nodeId, revision, bots, ...policy } = value;
    if (!isBotNodeId(nodeId) || !positiveInt(revision) || !checkBotSharedGroupPolicy(policy)
        || !checkArray(isBotGroupBotView, bot => bot.botId, BOT_GROUP_MAX_BOTS)(bots))
        return false;
    const items = bots;
    return items.length === policy.botIds.length && items.every((bot, i) => bot.botId === policy.botIds[i] && bot.status === "active");
}
function checkInvite(value) {
    if (!platformExact(value, {
        inviteId: isBotSharedGroupInviteId,
        maxUses: v => positiveInt(v) && v <= BOT_SHARED_GROUP_INVITE_MAX_USES,
        usedCount: platformInteger, expiresAt: positiveInt,
        status: v => v === "active" || v === "revoked" || v === "expired",
    }))
        return false;
    const invite = value;
    return invite.usedCount >= 0 && invite.usedCount <= invite.maxUses;
}
export const parseAppBotGroupsResponse = (value) => platformParseData(value, v => platformExact(v, {
    schemaVersion: n => n === 1, canCreate: b => typeof b === "boolean", canJoin: b => typeof b === "boolean",
    groups: checkArray(checkGroupView, group => group.groupId, BOT_SHARED_GROUP_MAX_PER_ACCOUNT),
}));
export const parseBotSharedGroupResult = (value) => platformParseData(value, v => platformExact(v, { group: checkGroupView }));
export const parseBotSharedGroupRetired = (value) => platformParseData(value, v => platformExact(v, { groupId: isBotGroupId, retired: b => b === true }));
export const parseBotSharedGroupInvitesResponse = (value) => platformParseData(value, v => isPlainRecord(v) && platformExact(v, {
    revision: positiveInt, invites: checkArray(checkInvite, invite => invite.inviteId, 100),
    ...(Object.hasOwn(v, "token") ? { token: isBotSharedGroupInviteToken } : {}),
}));
export const parseBotSharedGroupConnectRequest = (value) => platformParseData(value, v => platformExact(v, { groupId: isBotGroupId, registrationId: isRegistrationId }));
