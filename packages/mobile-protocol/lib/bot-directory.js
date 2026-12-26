/** App Bot directory and connection contract. */
import { BOT_SHARED_GROUP_ANCHOR, sameBotSharedGroupScope, BOT_MAX_GRANTS, checkArray, checkBotBinding, checkBotDescriptor, checkBotSigned, isBotId, isBotNodeId, isPlainRecord, isRegistrationId, isSha256Hex, isSpkiB64, isValidBotSocketUrl, literal, nullable, oneOf, positiveInt, safeDisplayName, } from "./bot-contracts.js";
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export const PLATFORM_APP_BOTS_PATH = "/api/v1/app/bots";
export const PLATFORM_BOT_CONNECT_PATH = "/api/v1/bot-connect";
export const BOT_TAILNET_HEADER = "x-cetus-bot-tailnet";
export const BOT_TAILNET_VERSION = "1";
export const BOT_MIN_APP_VERSION = "0.7.0";
export const BOT_NODE_PRESENCE_MS = 60_000;
// ---------------------------------------------------------------------------
// App-side Bot directory & /api/v1/bot-connect contracts
// ---------------------------------------------------------------------------
export const BOT_NODE_PRESENCE_STATES = ["online", "offline", "unknown"];
export function parseBotTailnetRoute(value, binding) {
    const route = platformParseData(value, v => platformExact(v, {
        nodeId: isBotNodeId,
        nodeKeyFingerprint: isSha256Hex,
        socketUrl: u => isValidBotSocketUrl(u, "tailnet-wss"),
        tlsSpkiSha256B64: isSpkiB64,
    }));
    if (binding && (binding.transport !== "public-wss" || binding.nodeId !== route?.nodeId
        || binding.nodeKeyFingerprint !== route.nodeKeyFingerprint))
        return null;
    return route;
}
const checkBotNodePresence = v => platformExact(v, {
    nodeId: isBotNodeId,
    state: oneOf(BOT_NODE_PRESENCE_STATES),
    validForMs: nullable(platformInteger),
});
const checkAppBotDirectoryItem = v => platformExact(v, {
    nodeId: isBotNodeId,
    nodeDisplayName: safeDisplayName,
    bot: checkBotDescriptor,
    role: oneOf(["manager", "user"]),
    grantEpoch: positiveInt,
    presence: oneOf(BOT_NODE_PRESENCE_STATES),
    presenceValidForMs: nullable(platformInteger),
});
export function parseAppBotsResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        bots: checkArray(checkAppBotDirectoryItem, item => `${item.nodeId}:${item.bot.botId}`, BOT_MAX_GRANTS),
    }));
}
export function parseBotConnectRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        nodeId: isBotNodeId,
        botId: v => isBotId(v) && v !== BOT_SHARED_GROUP_ANCHOR,
        registrationId: isRegistrationId,
    }));
}
export function parseBotConnectResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            binding: checkBotBinding,
            lease: l => checkBotSigned(l) && l.purpose === "bot-lease",
            presence: checkBotNodePresence,
            ...(isPlainRecord(v) && Object.hasOwn(v, "tailnetRoute")
                ? { tailnetRoute: (r) => !!parseBotTailnetRoute(r, v.binding) } : {}),
        }))
            return false;
        const { binding, lease: { payload }, presence, tailnetRoute } = v;
        if (!tailnetRoute && !binding.groupScope && !payload.groupScope)
            return true;
        return binding.botId === payload.botId && sameBotSharedGroupScope(binding.groupScope, payload.groupScope)
            && binding.nodeId === payload.nodeId && binding.nodeId === presence.nodeId
            && binding.accountId === payload.accountId && binding.registrationId === payload.registrationId
            && binding.deviceId === payload.deviceId && binding.deviceKeyFingerprint === payload.deviceKeyFingerprint
            && binding.leaseId === payload.leaseId && binding.expiresAt === payload.expiresAt
            && binding.grantEpoch === payload.authEpoch.botGrant;
    });
}
