/** Personal Bot lifecycle, settings, and signed node commands. */
import { BOT_PERSONAL_COMMAND_LIFETIME_MS, BOT_PERSONAL_MAX_DISABLED_SKILLS, BOT_PERSONAL_MAX_PER_ACCOUNT, BOT_PERSONAL_SYNC_BATCH, botCanonicalJson, checkArray, checkBotDescriptor, checkBotPersonalInstructions, isAccountId, isBotId, isBotNodeId, isBotPersonaPreset, isBotPersonalAvatar, isOperationId, isPlainRecord, isSha256Hex, literal, nullable, oneOf, positiveInt, safeDisplayName, shortText, } from "./bot-contracts.js";
import { platformParseData } from "./platform-data.js";
import { checkPlatformWindow } from "./platform-sign.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { authorizeTrustKey, parseTrustKeyset } from "./trust-keys.js";
import { b64urlDecode, utf8 } from "./util.js";
export const PLATFORM_APP_PERSONAL_BOTS_PATH = "/api/v1/app/bots/personal";
export const PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH = "/api/v1/app/bots/personal/operations";
export const PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH = "/api/v1/bot-nodes/personal/sync";
export const BOT_PERSONAL_STATES = ["preparing", "ready", "failed", "disabled", "deleting", "deleted"];
const DISABLED_SKILL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const checkDisabledSkillIds = checkArray(v => typeof v === "string" && DISABLED_SKILL_ID_RE.test(v), s => s, BOT_PERSONAL_MAX_DISABLED_SKILLS);
const isBool = v => typeof v === "boolean";
const personalAppearanceFields = { displayName: safeDisplayName, avatar: isBotPersonalAvatar };
const personalTargetFields = { nodeId: isBotNodeId, botId: isBotId, expectedRevision: positiveInt };
const checkBotPersonalItem = value => platformExact(value, {
    nodeId: isBotNodeId, botId: isBotId, revision: positiveInt, operationId: isOperationId,
    state: oneOf(BOT_PERSONAL_STATES), ...personalAppearanceFields,
});
export const parseBotPersonalItem = (value) => platformParseData(value, checkBotPersonalItem);
export const parseBotPersonalAppDirectory = (value) => platformParseData(value, item => platformExact(item, {
    schemaVersion: literal(1),
    creation: nullable(config => platformExact(config, {
        limit: count => positiveInt(count) && Number(count) <= BOT_PERSONAL_MAX_PER_ACCOUNT,
        used: platformInteger,
        available: flag => typeof flag === "boolean",
    })),
    bots: checkArray(checkBotPersonalItem, ({ nodeId, botId }) => `${nodeId}:${botId}`, 256),
}));
export const parseBotPersonalMutation = (value) => platformParseData(value, item => {
    if (!isPlainRecord(item))
        return false;
    const operationId = isOperationId;
    switch (item.type) {
        case "create": return platformExact(item, { type: literal("create"), operationId, ...personalAppearanceFields });
        case "update": return platformExact(item, { type: literal("update"), operationId, ...personalTargetFields, ...personalAppearanceFields });
        case "delete": return platformExact(item, { type: literal("delete"), operationId, ...personalTargetFields });
        default: return false;
    }
});
export const parseBotPersonalSettings = (value) => platformParseData(value, item => {
    if (!isPlainRecord(item))
        return false;
    return platformExact(item, {
        revision: positiveInt,
        instructions: checkBotPersonalInstructions,
        ...(Object.hasOwn(item, "personaPreset") ? { personaPreset: isBotPersonaPreset } : {}),
        ...(Object.hasOwn(item, "memoryEnabled") ? { memoryEnabled: isBool } : {}),
        ...(Object.hasOwn(item, "inheritAccountMemory") ? { inheritAccountMemory: isBool } : {}),
        ...(Object.hasOwn(item, "disabledSkillIds") ? { disabledSkillIds: checkDisabledSkillIds } : {}),
    });
});
export const parseBotPersonalSettingsSetArgs = (value) => platformParseData(value, item => {
    if (!isPlainRecord(item))
        return false;
    const hasEditableField = Object.hasOwn(item, "instructions") ||
        Object.hasOwn(item, "personaPreset") ||
        Object.hasOwn(item, "memoryEnabled") ||
        Object.hasOwn(item, "inheritAccountMemory") ||
        Object.hasOwn(item, "disabledSkillIds");
    if (!hasEditableField)
        return false;
    return platformExact(item, {
        expectedRevision: positiveInt,
        ...(Object.hasOwn(item, "instructions") ? { instructions: checkBotPersonalInstructions } : {}),
        ...(Object.hasOwn(item, "personaPreset") ? { personaPreset: isBotPersonaPreset } : {}),
        ...(Object.hasOwn(item, "memoryEnabled") ? { memoryEnabled: isBool } : {}),
        ...(Object.hasOwn(item, "inheritAccountMemory") ? { inheritAccountMemory: isBool } : {}),
        ...(Object.hasOwn(item, "disabledSkillIds") ? { disabledSkillIds: checkDisabledSkillIds } : {}),
    });
});
export function botPersonalCommandSigningBytes(payload) {
    return utf8(`dshmobile-bot-personal-command/v1\n${botCanonicalJson(payload)}`);
}
/**
 * Verify a Gateway personal-bot command against the unified trust keyset
 * (bot domain, `bot-personal-command` purpose). The caller still checks
 * nodeId/platformId binding and operation idempotency.
 */
export function verifyBotPersonalCommand(signed, context) {
    try {
        const keyset = parseTrustKeyset(context.keyset);
        if (!keyset || keyset.issuer !== context.issuer || signed.payload.platformId !== context.issuer)
            return { ok: false, error: "auth/invalid" };
        const authorized = authorizeTrustKey(keyset, signed.keyId, "bot-personal-command", signed.payload, context.time);
        if (!authorized.ok) {
            return { ok: false, error: authorized.error === "auth/time-untrusted" || authorized.error === "trust/stale" ? "authority/unavailable"
                    : authorized.error === "auth/expired" ? "auth/expired" : "auth/invalid" };
        }
        const window = checkPlatformWindow(signed.payload.issuedAt, signed.payload.expiresAt, context.time);
        if (!window.ok)
            return { ok: false, error: window.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired" };
        if (!context.verify(b64urlDecode(authorized.key.publicKey), botPersonalCommandSigningBytes(signed.payload), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/invalid" };
        }
        return { ok: true, value: signed.payload };
    }
    catch {
        return { ok: false, error: "auth/invalid" };
    }
}
const checkBotPersonalNodeAck = value => platformExact(value, {
    operationId: isOperationId, botId: isBotId, revision: positiveInt,
    status: oneOf(["applied", "failed"]), descriptor: nullable(checkBotDescriptor),
    error: nullable(oneOf(["revision-conflict", "apply-failed"])),
}) && (value.status === "applied"
    ? value.error === null
    : value.descriptor === null && value.error !== null);
export const parseBotPersonalNodeSyncRequest = (value) => platformParseData(value, item => platformExact(item, {
    schemaVersion: literal(1),
    acknowledgements: checkArray(checkBotPersonalNodeAck, ({ operationId }) => operationId, BOT_PERSONAL_SYNC_BATCH),
}));
const checkBotPersonalCommand = value => platformExact(value, {
    schemaVersion: literal(1), platformId: shortText, nodeId: isBotNodeId, operationId: isOperationId,
    botId: isBotId, ownerAccountId: isAccountId, revision: positiveInt,
    issuedAt: positiveInt, expiresAt: positiveInt,
    change: change => platformExact(change, { type: literal("upsert"), ...personalAppearanceFields }) ||
        platformExact(change, { type: literal("delete") }),
}) && value.expiresAt > value.issuedAt &&
    value.expiresAt - value.issuedAt <= BOT_PERSONAL_COMMAND_LIFETIME_MS;
const checkBotPersonalSignedCommand = value => platformExact(value, {
    payload: checkBotPersonalCommand,
    keyId: isSha256Hex,
    signature: signature => isPlatformBase64url(signature, 64),
});
export const parseBotPersonalNodeSyncResponse = (value) => platformParseData(value, item => platformExact(item, {
    schemaVersion: literal(1),
    commands: checkArray(checkBotPersonalSignedCommand, ({ payload }) => payload.operationId, BOT_PERSONAL_SYNC_BATCH),
}));
