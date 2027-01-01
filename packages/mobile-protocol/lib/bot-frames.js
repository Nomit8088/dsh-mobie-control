/** Bot WebSocket handshake, RPC frames, and event encoding. */
import { BOT_SHARED_GROUP_ANCHOR, BOT_CAP_MULTI_USER_GROUPS, BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_CAPABILITY_PACKS, BOT_CAP_AGENT_PROFILE, BOT_CAP_CHAT_FEATURES, BOT_CAP_MODEL_OPTIONS, BOT_CAP_RECENT_HISTORY, BOT_CAP_TURN_STATUS, BOT_CHAT_ATTACHMENT_MIME_TYPES, BOT_DEFAULT_LIMITS, BOT_ERROR_DEFINITIONS, BOT_HANDSHAKE_REJECT_CODES, BOT_MAX_MODELS_PER_NODE, BOT_PROTOCOL_PATH, BOT_PROTOCOL_VERSION, BOT_REASONING_EFFORTS, BotError, botCanonicalJson, botSigningBytes, checkArray, checkBotAuthEpoch, checkBotBinding, checkBotCapabilityPack, checkBotSigned, isAccountId, isBotBindingId, isBotId, isBotNodeId, isCapName, isDeviceId, isLeaseId, isModelId, isPlainRecord, isRegistrationId, isSha256Hex, literal, nullable, oneOf, parseBotBinding, parseBotHandshakeChallenge, parseBotSigned, positiveInt, sameBotAudience, } from "./bot-contracts.js";
import { parseBotPersonalSettingsSetArgs, } from "./bot-personal.js";
import { BOT_CAP_MEMORY, isBotMemoryChangeEvents, isBotMemoryContext, parseBotMemoryClearArgs, parseBotMemoryDeleteArgs, parseBotMemoryListArgs, parseBotMemorySearchArgs, parseBotMemoryUpsertArgs, } from "./bot-memory.js";
import { BOT_CAP_THREADS, isBotCoordTopicId, isOwnedBotThreadId, isBotThreadSuggestion, isBotThreadsContext, parseBotThreadClearArgs, parseBotThreadCreateArgs, parseBotThreadDeleteArgs, parseBotThreadListArgs, parseBotThreadUpdateArgs, } from "./bot-threads.js";
import { BOT_CAP_SKILLS, isBotSkillsContext, parseBotSkillDeleteArgs, parseBotSkillGetArgs, parseBotSkillListArgs, parseBotSkillUpsertArgs, } from "./bot-skills.js";
import { BOT_CAP_MANAGED_SKILLS, parseBotManagedSkillListArgs, parseBotManagedSkillSetArgs, } from "./bot-managed-skills.js";
import { isSkillResourceId } from "./skill-resources.js";
import { BOT_CAP_ACCOUNT_CONNECTORS, BOT_CAP_CONNECTOR_ACCESS, isBotConnectorChangedFrame, parseBotConnectorAccessRequest, } from "./bot-connector-access.js";
import { BOT_CAP_GOOGLE_CONNECTION, parseBotGoogleConnectionRequest, } from "./bot-google.js";
import { BOT_CAP_CLI_CONNECTORS, isBotCliConnectorsContext, parseBotCliConnectionRequest, } from "./bot-cli-connectors.js";
import { BOT_CAP_MCP_CONNECTIONS, isBotMcpConnectionsContext, parseBotMcpConnectionRequest, } from "./bot-mcp.js";
import { BOT_CAP_MAIL_CONNECTION, isBotMailConnectionContext, parseBotMailConnectionRequest, } from "./bot-mail.js";
import { BOT_CAP_CTEAM_CONNECTION, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION, parseBotCTeamConnectionRequest, parseBotGitLabConnectionRequest, parseBotObsidianConnectionRequest, } from "./bot-app-connections.js";
import { BOT_CAP_DSH_DISPATCH, parseBotDshDispatches, parseBotDshConnectionRequest, } from "./bot-dsh.js";
import { BOT_CAP_PERSONAL, parsePersonalRequest } from "./personal.js";
import { BOT_CAP_AUTO_REVIEW, BOT_CAP_REVIEW_ROUTING } from "./bot-auto-review.js";
import { BOT_CAP_COMPUTER, checkBotComputerStateFrame, isBotComputerContext, parseBotComputerControlArgs, parseBotComputerSettingsSetArgs, parseBotComputerStreamCloseArgs, } from "./bot-computer.js";
import { BOT_CAP_TURN_SOURCES, isBotConnectorHints, isBotTurnSources, } from "./bot-turn-sources.js";
import { BOT_CAP_GROUPS, BOT_CAP_GROUP_SENDER_NAME, BOT_GROUP_RPC_METHODS, checkBotGroupPushFrame, isBotGroupRpcMethod, isBotGroupsContext, parseBotGroupRpcArgs, } from "./bot-groups.js";
import { isBotPushEventId } from "./bot-push.js";
import { platformParseData } from "./platform-data.js";
import { checkPlatformWindow } from "./platform-sign.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { b64urlDecode, base64Decode, utf8 } from "./util.js";
import { BOT_CAP_ROUTE_OPTIONS, BOT_ROUTE_RPC_METHODS, isBotRouteRpcMethod, parseBotRouteRpcArgs } from "./bot-route.js";
import { BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_REVISE, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_PRIVATE_RPC_METHODS, isBotPrivateChanged, BOT_CAP_REPLY_ACTIONS, isBotPrivateMethod, parseBotPrivateRpcArgs } from "./bot-private.js";
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_PLAN, BOT_DISPATCH_CONFIG_RPC_METHODS, isBotDispatchConfigMethod, isBotDispatchLookupArgs, isBotDispatchPreviewChanged, isBotDispatchTaskChanged, parseBotDispatchConfigRpcArgs, parseBotDispatchLookupArgs, } from "./bot-dispatch-config.js";
import { BOT_CAP_CHAT_FOLLOW, BOT_CAP_COORD_PLAN, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_TASK_PUSH, BOT_COORD_RPC_METHODS, isBotCoordChanged, isBotCoordMethod, parseBotCoordRpcArgs } from "./bot-coord.js";
import { ID_TOKEN_RE } from "./bot-fields.js";
import { acceptsBotToolTrace, parseBotToolTraceArgs } from "./bot-tool-trace.js";
import { BOT_CAP_WORK_LOOKUP, isBotWorkThread, parseBotWorkContext, parseBotWorkLookupArgs, parseBotWorkViewFrame, parseBotWorkEntryArgs } from "./bot-work.js";
import { BOT_CAP_SPACES, BOT_SPACE_RPC_METHODS, isBotSpaceId, isBotSpaceRpcMethod, isBotTurnSpaceRoute, parseBotSpaceRpcArgs } from "./bot-spaces.js";
import { BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB, BOT_KNOWLEDGE_RPC_METHODS, isBotKnowledgeRpcMethod, parseBotKnowledgeRpcArgs } from "./bot-knowledge.js";
import { BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_FILES, BOT_CAP_TASK_FILE_REFS, BOT_CAP_TASK_QUEUE, BOT_CAP_TASKS_EXECUTE, BOT_CAP_TASK_ANCHORS, BOT_CAP_TASK_COMMAND_READ, TASK_RPC_METHODS, isTaskRpcMethod, checkTaskArgs } from "./bot-tasks.js";
export const BOT_RPC_METHODS = [
    ...TASK_RPC_METHODS,
    ...BOT_ROUTE_RPC_METHODS,
    ...BOT_COORD_RPC_METHODS,
    ...BOT_PRIVATE_RPC_METHODS,
    ...BOT_DISPATCH_CONFIG_RPC_METHODS,
    "bot/private/toolTrace",
    "bot/work/lookup",
    "bot/work/entry",
    "bot/turn/send",
    "bot/turn/cancel",
    "bot/turn/subscribe",
    "bot/turn/status",
    "bot/history",
    "bot/confirm/respond",
    "bot/model/options",
    "bot/model/set",
    "bot/personal/settings/get",
    "bot/personal/settings/set",
    "bot/memory/list",
    "bot/memory/search",
    "bot/memory/upsert",
    "bot/memory/delete",
    "bot/memory/clear",
    "bot/thread/list",
    "bot/thread/create",
    "bot/thread/update",
    "bot/thread/clear",
    "bot/thread/delete",
    "bot/skill/managed/list",
    "bot/skill/managed/set",
    "bot/skill/list",
    "bot/skill/get",
    "bot/skill/upsert",
    "bot/skill/delete",
    "bot/connector/access",
    "bot/google/connection",
    "bot/cli/connection",
    "bot/mcp/connection",
    "bot/mail/connection",
    "bot/gitlab/connection",
    "bot/cteam/connection",
    "bot/obsidian/connection",
    "bot/personal", "bot/dsh/connection",
    "bot/computer/status",
    "bot/computer/stream/open",
    "bot/computer/stream/close",
    "bot/computer/control",
    "bot/computer/settings/get",
    "bot/computer/settings/set",
    "bot/schedule/list",
    "bot/schedule/create",
    "bot/schedule/update",
    "bot/schedule/pause",
    "bot/schedule/delete",
    "bot/attachment/begin",
    "bot/attachment/chunk",
    "bot/attachment/commit",
    "bot/attachment/abort",
    "bot/deliverable/read",
    ...BOT_GROUP_RPC_METHODS,
    ...BOT_SPACE_RPC_METHODS,
    ...BOT_KNOWLEDGE_RPC_METHODS,
];
// ---------------------------------------------------------------------------
// Handshake proof verification
// ---------------------------------------------------------------------------
export function computeBotOfferDigest(offer, sha256Hex) {
    return sha256Hex(utf8(botCanonicalJson(offer)));
}
/**
 * Verifies a node's `bot/challenge` (`node-proof`) strictly against the Gateway-attested
 * `BotBinding.nodePublicKey` and `nodeKeyFingerprint`, binding the channel to `offerDigest`
 * and `connectionNonce`.
 */
export function verifyBotNodeProof(value, context) {
    const binding = parseBotBinding(context.binding);
    if (!binding)
        return { ok: false, error: "auth/invalid" };
    const rawNodePub = b64urlDecode(binding.nodePublicKey);
    if (context.sha256Hex(rawNodePub) !== binding.nodeKeyFingerprint) {
        return { ok: false, error: "auth/node-key-mismatch" };
    }
    const signed = parseBotSigned(value);
    if (!signed || signed.purpose !== "node-proof") {
        return { ok: false, error: "auth/invalid" };
    }
    if (signed.issuer !== binding.nodeId ||
        !sameBotAudience(signed.audience, { kind: "device", deviceId: binding.deviceId })) {
        return { ok: false, error: "auth/invalid" };
    }
    if (signed.kid !== binding.nodeKeyFingerprint ||
        signed.payload.keyFingerprint !== binding.nodeKeyFingerprint) {
        return { ok: false, error: "auth/node-key-mismatch" };
    }
    try {
        if (!context.verify(rawNodePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/node-key-mismatch" };
        }
    }
    catch {
        return { ok: false, error: "auth/node-key-mismatch" };
    }
    const ch = signed.payload.challenge;
    const chWindow = checkPlatformWindow(ch.issuedAt, ch.expiresAt, context.time);
    if (!chWindow.ok) {
        return {
            ok: false,
            error: chWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
        };
    }
    const expectedOfferDigest = computeBotOfferDigest(context.offer, context.sha256Hex);
    if (ch.purpose !== "bot-handshake" ||
        ch.issuer !== binding.nodeId ||
        !sameBotAudience(ch.audience, { kind: "device", deviceId: binding.deviceId }) ||
        ch.origin !== binding.platformOrigin ||
        ch.path !== BOT_PROTOCOL_PATH ||
        ch.offerDigest !== expectedOfferDigest ||
        ch.connectionNonce !== context.offer.connectionNonce ||
        ch.leaseId !== binding.leaseId ||
        ch.bindingId !== binding.bindingId ||
        ch.subject.nodeId !== binding.nodeId ||
        ch.subject.botId !== binding.botId ||
        ch.subject.accountId !== binding.accountId ||
        ch.subject.registrationId !== binding.registrationId ||
        ch.subject.deviceId !== binding.deviceId) {
        return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed };
}
/**
 * Verifies the App's `bot/hello` (`app-proof`) strictly against the policy-attested
 * device public key and expected handshake challenge, rejecting replays.
 */
export function verifyBotAppProof(value, context) {
    const challenge = parseBotHandshakeChallenge(context.expectedChallenge);
    if (!challenge || !isPlatformBase64url(context.devicePublicKey, 32) || !isSha256Hex(context.deviceKeyFingerprint)) {
        return { ok: false, error: "auth/invalid" };
    }
    const rawDevicePub = b64urlDecode(context.devicePublicKey);
    if (context.sha256Hex(rawDevicePub) !== context.deviceKeyFingerprint) {
        return { ok: false, error: "auth/invalid" };
    }
    if (context.isChallengeConsumed(challenge.challengeId)) {
        return { ok: false, error: "auth/replay" };
    }
    const signed = parseBotSigned(value);
    if (!signed || signed.purpose !== "app-proof") {
        return { ok: false, error: "auth/invalid" };
    }
    if (context.isChallengeConsumed(signed.payload.challenge.challengeId)) {
        return { ok: false, error: "auth/replay" };
    }
    const chWindow = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time);
    if (!chWindow.ok) {
        return {
            ok: false,
            error: chWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
        };
    }
    if (signed.issuer !== challenge.subject.deviceId ||
        !sameBotAudience(signed.audience, { kind: "bot-node", nodeId: challenge.subject.nodeId }) ||
        signed.kid !== context.deviceKeyFingerprint ||
        signed.payload.keyFingerprint !== context.deviceKeyFingerprint ||
        botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)) {
        return { ok: false, error: "auth/invalid" };
    }
    try {
        if (!context.verify(rawDevicePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/invalid" };
        }
    }
    catch {
        return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed };
}
// ---------------------------------------------------------------------------
// Accessor-safe general JSON snapshot for business wire frames & BotContextV1
// ---------------------------------------------------------------------------
function botDataSnapshot(value) {
    const active = new Set();
    let budget = 0;
    function copy(v, depth) {
        if (++budget > 262_144 || depth > 32)
            throw new TypeError("Invalid bot data budget");
        if (v === null || typeof v === "boolean" || typeof v === "string")
            return v;
        if (typeof v === "number") {
            if (!Number.isFinite(v) || Object.is(v, -0))
                throw new TypeError("Invalid bot number");
            return v;
        }
        if (!v || typeof v !== "object" || active.has(v))
            throw new TypeError("Invalid bot data");
        const proto = Object.getPrototypeOf(v);
        const keys = Reflect.ownKeys(v);
        active.add(v);
        let result;
        if (Array.isArray(v)) {
            const length = Object.getOwnPropertyDescriptor(v, "length");
            if (proto !== Array.prototype ||
                !length ||
                !Object.hasOwn(length, "value") ||
                !Number.isSafeInteger(length.value) ||
                length.value < 0 ||
                length.value > 10_000 ||
                keys.length !== length.value + 1) {
                throw new TypeError("Invalid bot array");
            }
            const items = [];
            for (let i = 0; i < length.value; i++) {
                const d = Object.getOwnPropertyDescriptor(v, String(i));
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable)
                    throw new TypeError("Invalid bot array element");
                items.push(copy(d.value, depth + 1));
            }
            result = items;
        }
        else {
            if (proto !== Object.prototype && proto !== null)
                throw new TypeError("Invalid bot record");
            const data = {};
            for (const key of keys) {
                if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") {
                    throw new TypeError("Invalid bot object key");
                }
                const d = Object.getOwnPropertyDescriptor(v, key);
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable)
                    throw new TypeError("Invalid bot property descriptor");
                data[key] = copy(d.value, depth + 1);
            }
            result = data;
        }
        active.delete(v);
        return result;
    }
    return copy(value, 0);
}
// ---------------------------------------------------------------------------
// BotContextV1 & handshake frame parsers
// ---------------------------------------------------------------------------
const isNonEmptyString = (v, max = 1024) => typeof v === "string" && v.length > 0 && v.length <= max;
const checkBotLimits = v => platformExact(v, {
    maxFrameBytes: positiveInt,
    maxAttachmentBytes: positiveInt,
    maxAttachmentChunkBytes: positiveInt,
    maxDeliverableChunkBytes: positiveInt,
    confirmationTtlMs: positiveInt,
});
const checkBotActiveTurnSnapshot = v => platformExact(v, {
    turnId: x => isNonEmptyString(x, 128),
    requestId: x => isNonEmptyString(x, 128),
    threadId: x => isNonEmptyString(x, 256),
    status: oneOf(["running", "awaiting_confirmation"]),
    model: isModelId,
    startedAt: platformInteger,
    lastSeq: platformInteger,
});
const checkBotPendingConfirmation = v => isPlainRecord(v) &&
    platformExact(v, {
        ...(Object.hasOwn(v, "legacyLive") ? { legacyLive: (x) => x === true } : {}),
        confirmId: x => isNonEmptyString(x, 128),
        turnId: x => isNonEmptyString(x, 128),
        toolCallId: x => isNonEmptyString(x, 128),
        toolName: x => isNonEmptyString(x, 128),
        title: x => isNonEmptyString(x, 256),
        summary: x => typeof x === "string" && x.length <= 2048,
        argsDigest: isSha256Hex,
        argsPreview: x => isPlainRecord(x),
        ...(Object.hasOwn(v, "allowTurnGrant") ? { allowTurnGrant: (x) => typeof x === "boolean" } : {}),
        createdAt: platformInteger,
        expiresAt: platformInteger,
    });
const isBotReasoningEffort = v => typeof v === "string" && BOT_REASONING_EFFORTS.includes(v);
const checkBotModelEfforts = v => {
    if (!isPlainRecord(v))
        return false;
    const keys = Object.keys(v);
    return keys.length <= BOT_MAX_MODELS_PER_NODE && keys.every(key => {
        const efforts = v[key];
        return isModelId(key) && checkArray(isBotReasoningEffort, e => e, BOT_REASONING_EFFORTS.length)(efforts)
            && efforts.length > 0;
    });
};
const checkBotModelList = checkArray(isModelId, model => model, BOT_MAX_MODELS_PER_NODE);
const checkBotChatAttachmentMimeTypes = checkArray(oneOf(BOT_CHAT_ATTACHMENT_MIME_TYPES), mime => mime, BOT_CHAT_ATTACHMENT_MIME_TYPES.length);
export function parseBotModelOptions(value) {
    let snap;
    try {
        snap = botDataSnapshot(value);
    }
    catch {
        return null;
    }
    if (!platformExact(snap, {
        modelCatalog: checkBotModelList,
        selectedModel: nullable(isModelId),
        modelEfforts: checkBotModelEfforts,
        selectedReasoningEffort: nullable(isBotReasoningEffort),
        imageModels: checkBotModelList,
        attachmentMimeTypes: checkBotChatAttachmentMimeTypes,
    }))
        return null;
    const options = snap;
    const { modelCatalog, selectedModel, modelEfforts, selectedReasoningEffort, imageModels } = options;
    const models = new Set(modelCatalog);
    if ((selectedModel !== null && !models.has(selectedModel)) ||
        !imageModels.every(model => models.has(model)) ||
        !Object.keys(modelEfforts).every(model => models.has(model)))
        return null;
    if (selectedReasoningEffort !== null && (selectedModel === null ||
        !Object.hasOwn(modelEfforts, selectedModel) || !modelEfforts[selectedModel]?.includes(selectedReasoningEffort)))
        return null;
    return options;
}
const checkBotWebFeatureState = oneOf(["available", "unconfigured", "disabled"]);
const checkBotChatFeatures = v => platformExact(v, {
    webSearch: checkBotWebFeatureState,
    webRead: checkBotWebFeatureState,
    defaultModel: nullable(isModelId),
    imageModels: checkBotModelList,
    attachmentMimeTypes: checkBotChatAttachmentMimeTypes,
});
const checkBotContextV1 = v => {
    if (!isPlainRecord(v))
        return false;
    const { modelEfforts, selectedReasoningEffort, modelOptions, connectorAccess, accountConnectors, googleConnection, cliConnectors, mcpConnections, mailConnection, gitlabConnection, cteamConnection, obsidianConnection, pendingDispatch, coordView, coordTopics, coordPlan, chatFollow, taskPush, workLookup, dshDispatch, routeOptions, personal, tasks, tasksView, taskInteractions, taskFiles, taskFileRefs, taskQueue, tasksExecute, taskAnchors, taskCommandRead, spaces, knowledge, knowledgeHub, computer, chatFeatures, turnStatus, recentHistory, turnSources, memory, threadsSummary, privateRecords, toolTrace, privateApproval, privateRevise, autoReview, reviewRouting, replyActions, dispatchConfig, dispatchPlan, agentProfile, skills, managedSkillSpaceId, groups, groupSenderName, multiUserGroups, ...rest } = v;
    if (!checkBotContextBase(rest))
        return false;
    const context = rest;
    if (Object.hasOwn(v, "modelOptions") && (modelOptions !== true || !context.negotiatedCaps.includes(BOT_CAP_MODEL_OPTIONS)))
        return false;
    if (Object.hasOwn(v, "connectorAccess") && (connectorAccess !== true || context.botId === BOT_SHARED_GROUP_ANCHOR
        || context.threadId.startsWith("group:") || !context.negotiatedCaps.includes(BOT_CAP_CONNECTOR_ACCESS)))
        return false;
    if (Object.hasOwn(v, "accountConnectors") && (accountConnectors !== true || connectorAccess !== true
        || !context.negotiatedCaps.includes(BOT_CAP_ACCOUNT_CONNECTORS)))
        return false;
    if (Object.hasOwn(v, "googleConnection") && (googleConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION)))
        return false;
    if (Object.hasOwn(v, "cliConnectors") && (!context.negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS) || !isBotCliConnectorsContext(cliConnectors)))
        return false;
    if (Object.hasOwn(v, "mcpConnections") && (!context.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS) || !isBotMcpConnectionsContext(mcpConnections)))
        return false;
    if (Object.hasOwn(v, "mailConnection") && (!context.negotiatedCaps.includes(BOT_CAP_MAIL_CONNECTION) || !isBotMailConnectionContext(mailConnection)))
        return false;
    if (Object.hasOwn(v, "gitlabConnection") && (gitlabConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_GITLAB_CONNECTION)))
        return false;
    if (Object.hasOwn(v, "cteamConnection") && (cteamConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION)))
        return false;
    if (Object.hasOwn(v, "obsidianConnection") && (obsidianConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_OBSIDIAN_CONNECTION)))
        return false;
    if (Object.hasOwn(v, "tasks") && (tasks !== true || !context.negotiatedCaps.includes(BOT_CAP_TASKS) || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "tasksView") && (tasksView !== true || !context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW) || tasks !== true || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "taskInteractions") && (taskInteractions !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS) || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "taskFiles") && (taskFiles !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_FILES) || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "taskFileRefs") && (taskFileRefs !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_FILE_REFS) || taskFiles !== true || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "taskQueue") && (taskQueue !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_QUEUE) || tasksView !== true || tasks !== true || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "taskCommandRead") && (taskCommandRead !== true || taskAnchors !== true
        || !context.negotiatedCaps.includes(BOT_CAP_TASK_COMMAND_READ)))
        return false;
    if (Object.hasOwn(v, "taskAnchors") && (taskAnchors !== true || tasksView !== true
        || tasksExecute !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_ANCHORS)))
        return false;
    if (Object.hasOwn(v, "tasksExecute") && (tasksExecute !== true || !context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE) || tasks !== true || !managedSkillSpaceId || dshDispatch !== true))
        return false;
    if (Object.hasOwn(v, "personal") && (personal !== true || dshDispatch !== true || !context.negotiatedCaps.includes(BOT_CAP_PERSONAL)))
        return false;
    if (Object.hasOwn(v, "dshDispatch") && (dshDispatch !== true || !context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH)))
        return false;
    for (const [flag, cap] of [["pendingDispatch", BOT_CAP_PENDING_DISPATCH], ["coordView", BOT_CAP_COORD_VIEW], ["taskPush", BOT_CAP_TASK_PUSH]]) {
        if (Object.hasOwn(v, flag) && (v[flag] !== true || dshDispatch !== true || context.botId === BOT_SHARED_GROUP_ANCHOR
            || !context.negotiatedCaps.includes(cap)))
            return false;
    }
    if (Object.hasOwn(v, "coordTopics") && (coordTopics !== true || coordView !== true || !threadsSummary
        || !context.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS)))
        return false;
    if (Object.hasOwn(v, "workLookup") && (workLookup !== true || !isBotThreadsContext(threadsSummary)
        || !context.negotiatedCaps.includes(BOT_CAP_WORK_LOOKUP)
        || ![context.threadId, threadsSummary.activeThreadId].every(id => isBotWorkThread(id) && isOwnedBotThreadId(id, context.botId, context.accountId))))
        return false;
    if (Object.hasOwn(v, "coordPlan") && (coordPlan !== true || coordView !== true || !dshDispatch
        || !context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)))
        return false;
    if (Object.hasOwn(v, "chatFollow") && (chatFollow !== true || coordView !== true || !threadsSummary
        || context.threadId.startsWith("group:") || !context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW)))
        return false;
    if (Object.hasOwn(v, "routeOptions") && (routeOptions !== true || dshDispatch !== true
        || context.botId === BOT_SHARED_GROUP_ANCHOR || !context.negotiatedCaps.includes(BOT_CAP_ROUTE_OPTIONS)))
        return false;
    if (Object.hasOwn(v, "spaces") && (spaces !== true || !context.negotiatedCaps.includes(BOT_CAP_SPACES)))
        return false;
    if (Object.hasOwn(v, "knowledge") && (knowledge !== true || spaces !== true || !context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE)))
        return false;
    if (Object.hasOwn(v, "knowledgeHub") && (knowledgeHub !== true || knowledge !== true || !context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE_HUB)
        || context.botId === BOT_SHARED_GROUP_ANCHOR || context.threadId.startsWith("group:") || isBotCoordTopicId(context.threadId)))
        return false;
    if (Object.hasOwn(v, "computer") && (!context.negotiatedCaps.includes(BOT_CAP_COMPUTER) || !isBotComputerContext(computer)))
        return false;
    if (Object.hasOwn(v, "turnStatus") && (turnStatus !== true || !context.negotiatedCaps.includes(BOT_CAP_TURN_STATUS)))
        return false;
    if (Object.hasOwn(v, "recentHistory") && (recentHistory !== true || !context.negotiatedCaps.includes(BOT_CAP_RECENT_HISTORY)))
        return false;
    if (Object.hasOwn(v, "turnSources") && (turnSources !== true || !context.negotiatedCaps.includes(BOT_CAP_TURN_SOURCES)))
        return false;
    if (Object.hasOwn(v, "memory") && (!context.negotiatedCaps.includes(BOT_CAP_MEMORY) || !isBotMemoryContext(memory)))
        return false;
    if (Object.hasOwn(v, "threadsSummary") && (!context.negotiatedCaps.includes(BOT_CAP_THREADS) || !isBotThreadsContext(threadsSummary)))
        return false;
    if (Object.hasOwn(v, "privateRecords") && (privateRecords !== true || !threadsSummary || context.botId === BOT_SHARED_GROUP_ANCHOR
        || context.threadId.startsWith("group:") || !context.negotiatedCaps.includes(BOT_CAP_PRIVATE_RECORDS)))
        return false;
    if (Object.hasOwn(v, "toolTrace") && (toolTrace !== true || !acceptsBotToolTrace(context.negotiatedCaps, v)))
        return false;
    if (Object.hasOwn(v, "privateApproval") && (privateApproval !== true || privateRecords !== true
        || !context.negotiatedCaps.includes(BOT_CAP_PRIVATE_APPROVAL)))
        return false;
    // Older nodes echo unrecognised offers. Only an explicit marker advertises support.
    if (Object.hasOwn(v, "privateRevise") && (privateRevise !== true || privateApproval !== true || isBotCoordTopicId(context.threadId)
        || !context.negotiatedCaps.includes(BOT_CAP_PRIVATE_REVISE)))
        return false;
    if (Object.hasOwn(v, "autoReview") && ((autoReview !== "shadow" && autoReview !== "enforce")
        || privateApproval !== true || !computer || isBotCoordTopicId(context.threadId)
        || !context.negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW)))
        return false;
    if (Object.hasOwn(v, "reviewRouting") && (reviewRouting !== true || !autoReview
        || !context.negotiatedCaps.includes(BOT_CAP_REVIEW_ROUTING)))
        return false;
    if (Object.hasOwn(v, "replyActions") && (replyActions !== true || privateRecords !== true
        || isBotCoordTopicId(context.threadId) || !context.negotiatedCaps.includes(BOT_CAP_REPLY_ACTIONS)))
        return false;
    if (Object.hasOwn(v, "dispatchConfig") && (dispatchConfig !== true || privateApproval !== true || privateRecords !== true
        || dshDispatch !== true || context.botId === BOT_SHARED_GROUP_ANCHOR || context.threadId.startsWith("group:")
        || isBotCoordTopicId(context.threadId) || !context.negotiatedCaps.includes(BOT_CAP_DISPATCH_CONFIG)))
        return false;
    if (Object.hasOwn(v, "dispatchPlan") && (dispatchPlan !== true || dispatchConfig !== true
        || !context.negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN)))
        return false;
    if (context.negotiatedCaps.includes(BOT_CAP_PRIVATE_LEGACY_LIVE) ? privateApproval !== true
        : context.pendingConfirmations.some(item => item.legacyLive))
        return false;
    if (Object.hasOwn(v, "agentProfile") && (agentProfile !== true || !context.negotiatedCaps.includes(BOT_CAP_AGENT_PROFILE)))
        return false;
    if (Object.hasOwn(v, "managedSkillSpaceId") && (!context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS)
        || !isSkillResourceId(managedSkillSpaceId, "space") || context.botId === BOT_SHARED_GROUP_ANCHOR))
        return false;
    if (Object.hasOwn(v, "skills") && (!context.negotiatedCaps.includes(BOT_CAP_SKILLS) || !isBotSkillsContext(skills)))
        return false;
    if (Object.hasOwn(v, "groups") && (!context.negotiatedCaps.includes(BOT_CAP_GROUPS) || !isBotGroupsContext(groups)))
        return false;
    if (Object.hasOwn(v, "groupSenderName") && (groupSenderName !== true || groups === undefined
        || !context.negotiatedCaps.includes(BOT_CAP_GROUP_SENDER_NAME)))
        return false;
    if ((context.botId === BOT_SHARED_GROUP_ANCHOR) !== (multiUserGroups === true))
        return false;
    if (Object.hasOwn(v, "multiUserGroups") && (multiUserGroups !== true || groups === undefined
        || !context.negotiatedCaps.includes(BOT_CAP_MULTI_USER_GROUPS)))
        return false;
    if (Object.hasOwn(v, "chatFeatures")) {
        if (!context.negotiatedCaps.includes(BOT_CAP_CHAT_FEATURES) || !checkBotChatFeatures(chatFeatures))
            return false;
        const features = chatFeatures;
        if ((features.defaultModel !== null && !context.modelCatalog.includes(features.defaultModel)) ||
            !features.imageModels.every(model => context.modelCatalog.includes(model)))
            return false;
    }
    if (modelEfforts !== undefined && !checkBotModelEfforts(modelEfforts))
        return false;
    if (selectedReasoningEffort !== undefined && !nullable(isBotReasoningEffort)(selectedReasoningEffort))
        return false;
    // A selection only makes sense next to the per-model map that defines it.
    if (selectedReasoningEffort !== undefined && selectedReasoningEffort !== null) {
        const model = rest.selectedModel;
        const allowed = typeof model === "string" ? modelEfforts?.[model] : undefined;
        if (allowed === undefined || !allowed.includes(selectedReasoningEffort))
            return false;
    }
    return true;
};
const checkBotContextBase = v => platformExact(v, {
    schemaVersion: literal(1),
    protocolVersion: literal(BOT_PROTOCOL_VERSION),
    nodeId: isBotNodeId,
    botId: isBotId,
    accountId: isAccountId,
    registrationId: isRegistrationId,
    deviceId: isDeviceId,
    leaseId: isLeaseId,
    bindingId: isBotBindingId,
    threadId: x => isNonEmptyString(x, 256),
    negotiatedCaps: checkArray(isCapName, c => c, 128),
    limits: checkBotLimits,
    authEpoch: checkBotAuthEpoch,
    policyRevision: positiveInt,
    leaseExpiresAt: positiveInt,
    policyExpiresAt: positiveInt,
    selectedModel: nullable(isModelId),
    modelCatalog: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
    capabilityPacks: checkArray(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
    activeTurn: nullable(checkBotActiveTurnSnapshot),
    pendingConfirmations: checkArray(checkBotPendingConfirmation, c => c.confirmId, 64),
});
export function parseBotContextV1(value) {
    try {
        const snap = botDataSnapshot(value);
        return checkBotContextV1(snap) ? snap : null;
    }
    catch {
        return null;
    }
}
export function parseBotHandshakeFrame(value) {
    let snap;
    try {
        snap = botDataSnapshot(value);
    }
    catch {
        return null;
    }
    if (!isPlainRecord(snap))
        return null;
    switch (snap.t) {
        case "bot/offer": {
            if (!platformExact(snap, {
                t: literal("bot/offer"),
                schemaVersion: literal(1),
                caps: checkArray(isCapName, c => c, 128),
                binding: checkBotBinding,
                connectionNonce: n => isPlatformBase64url(n, 32),
                lease: l => checkBotSigned(l) && l.purpose === "bot-lease",
            })) {
                return null;
            }
            return snap;
        }
        case "bot/challenge": {
            if (!platformExact(snap, {
                t: literal("bot/challenge"),
                proof: p => checkBotSigned(p) && p.purpose === "node-proof",
            })) {
                return null;
            }
            return snap;
        }
        case "bot/hello": {
            if (!platformExact(snap, {
                t: literal("bot/hello"),
                proof: p => checkBotSigned(p) && p.purpose === "app-proof",
            })) {
                return null;
            }
            return snap;
        }
        case "bot/accepted": {
            if (!platformExact(snap, {
                t: literal("bot/accepted"),
                context: checkBotContextV1,
            })) {
                return null;
            }
            return snap;
        }
        case "bot/rejected": {
            if (!platformExact(snap, {
                t: literal("bot/rejected"),
                code: oneOf(BOT_HANDSHAKE_REJECT_CODES),
                ...(Object.hasOwn(snap, "message")
                    ? { message: (m) => typeof m === "string" && m.length <= 512 }
                    : {}),
            })) {
                return null;
            }
            return snap;
        }
        default:
            return null;
    }
}
// ---------------------------------------------------------------------------
// Business RPC argument parsers & wire frame codecs
// ---------------------------------------------------------------------------
function checkOptionalKeys(obj, allowed) {
    return Object.keys(obj).every(k => allowed.includes(k));
}
function isCanonicalStandardBase64(text) {
    if (typeof text !== "string" || text.length === 0 || text.length % 4 !== 0)
        return false;
    try {
        base64Decode(text);
        return true;
    }
    catch {
        return false;
    }
}
const checkBotAttachmentRef = v => platformExact(v, {
    attachmentId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256) && !/[\\/\u0000-\u001f\u007f]/.test(x),
    mimeType: x => typeof x === "string" && BOT_ALLOWED_ATTACHMENT_MIME_TYPES.includes(x),
    bytes: x => positiveInt(x) && x <= BOT_DEFAULT_LIMITS.maxAttachmentBytes,
    sha256: isSha256Hex,
});
export function isBotRpcMethod(method) {
    return typeof method === "string" && BOT_RPC_METHODS.includes(method);
}
export function parseBotRpcArgs(method, rawArgs) {
    let args;
    try {
        args = botDataSnapshot(rawArgs);
    }
    catch {
        throw new BotError("protocol/args-invalid", `invalid args snapshot for ${method}`);
    }
    if (!isPlainRecord(args)) {
        throw new BotError("protocol/args-invalid", `${method} args must be a plain object`);
    }
    if (isTaskRpcMethod(method)) {
        if (!checkTaskArgs(method, args))
            throw new BotError("protocol/args-invalid");
        return args;
    }
    // Exact dispatch for CET-055 methods BEFORE legacy private or coord prefix handlers.
    if (isBotDispatchConfigMethod(method)) {
        const parsed = parseBotDispatchConfigRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (method === "bot/private/lookup" && isBotDispatchLookupArgs(args)) {
        const parsed = parseBotDispatchLookupArgs(args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (isBotPrivateMethod(method)) {
        const parsed = parseBotPrivateRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (isBotCoordMethod(method)) {
        const parsed = parseBotCoordRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (isBotRouteRpcMethod(method)) {
        const parsed = parseBotRouteRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (isBotSpaceRpcMethod(method)) {
        const parsed = parseBotSpaceRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (isBotKnowledgeRpcMethod(method)) {
        const parsed = parseBotKnowledgeRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    if (isBotGroupRpcMethod(method)) {
        const parsed = parseBotGroupRpcArgs(method, args);
        if (!parsed)
            throw new BotError("protocol/args-invalid", `invalid ${method} args`);
        return parsed;
    }
    switch (method) {
        case "bot/private/toolTrace": {
            const parsed = parseBotToolTraceArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid");
            return parsed;
        }
        case 'bot/work/entry': {
            const parsed = parseBotWorkEntryArgs(args);
            if (!parsed)
                throw new BotError('protocol/args-invalid');
            return parsed;
        }
        case "bot/work/lookup": {
            const parsed = parseBotWorkLookupArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid");
            return parsed;
        }
        case "bot/turn/send": {
            if (!checkOptionalKeys(args, ["requestId", "text", "threadId", "attachments", "modelOverride", "spaceTarget", "workContext"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/send");
            }
            if (Object.hasOwn(args, "workContext") && (!isBotWorkThread(args.threadId) || args.spaceTarget !== undefined
                || !parseBotWorkContext(args.workContext)))
                throw new BotError("protocol/args-invalid", "invalid workContext");
            if (typeof args.requestId !== "string" || !ID_TOKEN_RE.test(args.requestId)) {
                throw new BotError("protocol/args-invalid", "invalid requestId");
            }
            if (typeof args.text !== "string" || args.text.length > 64_000) {
                throw new BotError("protocol/args-invalid", "invalid text");
            }
            if (args.threadId !== undefined && (!isNonEmptyString(args.threadId, 256))) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.attachments !== undefined &&
                !checkArray(checkBotAttachmentRef, a => a.attachmentId, 16)(args.attachments)) {
                throw new BotError("protocol/args-invalid", "invalid attachments");
            }
            if (args.spaceTarget !== undefined && (!isBotSpaceId(args.spaceTarget) || args.threadId === undefined
                || args.threadId.startsWith("group:"))) {
                throw new BotError("protocol/args-invalid", "invalid spaceTarget");
            }
            if (args.text.trim().length === 0 && (!args.attachments || args.attachments.length === 0)) {
                throw new BotError("protocol/args-invalid", "turn requires non-empty text or attachments");
            }
            if (args.modelOverride !== undefined && !isModelId(args.modelOverride)) {
                throw new BotError("protocol/args-invalid", "invalid modelOverride");
            }
            return args;
        }
        case "bot/turn/cancel": {
            if (!checkOptionalKeys(args, ["turnId", "threadId", "reason"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/cancel");
            }
            if (typeof args.turnId !== "string" || !ID_TOKEN_RE.test(args.turnId)) {
                throw new BotError("protocol/args-invalid", "invalid turnId");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.reason !== undefined && (typeof args.reason !== "string" || args.reason.length > 256)) {
                throw new BotError("protocol/args-invalid", "invalid reason");
            }
            return args;
        }
        case "bot/turn/subscribe": {
            if (!checkOptionalKeys(args, ["threadId", "turnId", "afterSeq"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/subscribe");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.turnId !== undefined && (typeof args.turnId !== "string" || !ID_TOKEN_RE.test(args.turnId))) {
                throw new BotError("protocol/args-invalid", "invalid turnId");
            }
            if (args.afterSeq !== undefined && !platformInteger(args.afterSeq)) {
                throw new BotError("protocol/args-invalid", "invalid afterSeq");
            }
            return args;
        }
        case "bot/turn/status": {
            if (!platformExact(args, {
                requestId: value => typeof value === "string" && ID_TOKEN_RE.test(value),
                threadId: value => isNonEmptyString(value, 256),
            })) {
                throw new BotError("protocol/args-invalid", "invalid turn status query");
            }
            return args;
        }
        case "bot/history": {
            if (!checkOptionalKeys(args, ["threadId", "cursor", "limit", "order"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/history");
            }
            if (args.order !== undefined && args.order !== "recent") {
                throw new BotError("protocol/args-invalid", "invalid history order");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.cursor !== undefined && !isNonEmptyString(args.cursor, 256)) {
                throw new BotError("protocol/args-invalid", "invalid cursor");
            }
            if (args.limit !== undefined && (!positiveInt(args.limit) || args.limit > 200)) {
                throw new BotError("protocol/args-invalid", "invalid limit");
            }
            return args;
        }
        case "bot/confirm/respond": {
            if (!checkOptionalKeys(args, ["confirmId", "turnId", "toolCallId", "argsDigest", "decision"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/confirm/respond");
            }
            if (typeof args.confirmId !== "string" ||
                !ID_TOKEN_RE.test(args.confirmId) ||
                typeof args.turnId !== "string" ||
                !ID_TOKEN_RE.test(args.turnId) ||
                typeof args.toolCallId !== "string" ||
                !ID_TOKEN_RE.test(args.toolCallId) ||
                !isSha256Hex(args.argsDigest)) {
                throw new BotError("protocol/args-invalid", "invalid confirmation identifiers");
            }
            if (!isPlainRecord(args.decision) || typeof args.decision.approved !== "boolean") {
                throw new BotError("protocol/args-invalid", "invalid confirmation decision");
            }
            if (args.decision.approved) {
                if (!checkOptionalKeys(args.decision, ["approved", "grantScope"]) ||
                    (args.decision.grantScope !== undefined &&
                        args.decision.grantScope !== "once" &&
                        args.decision.grantScope !== "turn")) {
                    throw new BotError("protocol/args-invalid", "invalid approved decision");
                }
            }
            else {
                if (!checkOptionalKeys(args.decision, ["approved", "reason"]) ||
                    (args.decision.reason !== undefined &&
                        (typeof args.decision.reason !== "string" || args.decision.reason.length > 512))) {
                    throw new BotError("protocol/args-invalid", "invalid declined decision");
                }
            }
            return args;
        }
        case "bot/model/options": {
            if (!platformExact(args, {})) {
                throw new BotError("protocol/args-invalid", "invalid Bot model options query");
            }
            return args;
        }
        case "bot/model/set": {
            if (!checkOptionalKeys(args, ["model", "reasoningEffort"]) || !isModelId(args.model)) {
                throw new BotError("protocol/args-invalid", "invalid model");
            }
            if (args.reasoningEffort !== undefined && !isBotReasoningEffort(args.reasoningEffort)) {
                throw new BotError("protocol/args-invalid", "invalid reasoningEffort");
            }
            return args;
        }
        case "bot/personal/settings/get": {
            if (!platformExact(args, {})) {
                throw new BotError("protocol/args-invalid", "invalid personal Bot settings query");
            }
            return args;
        }
        case "bot/personal/settings/set": {
            const parsed = parseBotPersonalSettingsSetArgs(args);
            if (!parsed) {
                throw new BotError("protocol/args-invalid", "invalid personal Bot settings");
            }
            return parsed;
        }
        case "bot/memory/list": {
            const parsed = parseBotMemoryListArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/memory/list args");
            return parsed;
        }
        case "bot/memory/search": {
            const parsed = parseBotMemorySearchArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/memory/search args");
            return parsed;
        }
        case "bot/memory/upsert": {
            const parsed = parseBotMemoryUpsertArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/memory/upsert args");
            return parsed;
        }
        case "bot/memory/delete": {
            const parsed = parseBotMemoryDeleteArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/memory/delete args");
            return parsed;
        }
        case "bot/memory/clear": {
            const parsed = parseBotMemoryClearArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/memory/clear args");
            return parsed;
        }
        case "bot/thread/list": {
            const parsed = parseBotThreadListArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/thread/list args");
            return parsed;
        }
        case "bot/thread/create": {
            const parsed = parseBotThreadCreateArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/thread/create args");
            return parsed;
        }
        case "bot/thread/update": {
            const parsed = parseBotThreadUpdateArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/thread/update args");
            return parsed;
        }
        case "bot/thread/clear": {
            const parsed = parseBotThreadClearArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/thread/clear args");
            return parsed;
        }
        case "bot/thread/delete": {
            const parsed = parseBotThreadDeleteArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/thread/delete args");
            return parsed;
        }
        case "bot/skill/managed/list":
        case "bot/skill/managed/set": {
            const parsed = method === "bot/skill/managed/list" ? parseBotManagedSkillListArgs(args) : parseBotManagedSkillSetArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", `invalid ${method} args`);
            return parsed;
        }
        case "bot/skill/list": {
            const parsed = parseBotSkillListArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/skill/list args");
            return parsed;
        }
        case "bot/skill/get": {
            const parsed = parseBotSkillGetArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/skill/get args");
            return parsed;
        }
        case "bot/skill/upsert": {
            const parsed = parseBotSkillUpsertArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/skill/upsert args");
            return parsed;
        }
        case "bot/skill/delete": {
            const parsed = parseBotSkillDeleteArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/skill/delete args");
            return parsed;
        }
        case "bot/connector/access": {
            const request = parseBotConnectorAccessRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid connector access request");
            return request;
        }
        case "bot/google/connection": {
            const request = parseBotGoogleConnectionRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid Google connection request");
            return request;
        }
        case "bot/cli/connection": {
            const request = parseBotCliConnectionRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid CLI connection request");
            return request;
        }
        case "bot/mcp/connection": {
            const request = parseBotMcpConnectionRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid MCP connection request");
            return request;
        }
        case "bot/mail/connection": {
            const request = parseBotMailConnectionRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid mail connection request");
            return request;
        }
        case "bot/gitlab/connection":
        case "bot/cteam/connection":
        case "bot/obsidian/connection": {
            const request = method === "bot/gitlab/connection" ? parseBotGitLabConnectionRequest(args)
                : method === "bot/cteam/connection" ? parseBotCTeamConnectionRequest(args)
                    : parseBotObsidianConnectionRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid connector request");
            return request;
        }
        case "bot/personal": {
            const request = parsePersonalRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid personal queue request");
            return request;
        }
        case "bot/dsh/connection": {
            const request = parseBotDshConnectionRequest(args);
            if (!request)
                throw new BotError("protocol/args-invalid", "invalid DSH connection request");
            return request;
        }
        case "bot/computer/status":
        case "bot/computer/stream/open":
        case "bot/computer/settings/get": {
            if (!platformExact(args, {})) {
                throw new BotError("protocol/args-invalid", `unexpected field in ${method}`);
            }
            return args;
        }
        case "bot/computer/settings/set": {
            const parsed = parseBotComputerSettingsSetArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/computer/settings/set args");
            return parsed;
        }
        case "bot/computer/stream/close": {
            const parsed = parseBotComputerStreamCloseArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/computer/stream/close args");
            return parsed;
        }
        case "bot/computer/control": {
            const parsed = parseBotComputerControlArgs(args);
            if (!parsed)
                throw new BotError("protocol/args-invalid", "invalid bot/computer/control args");
            return parsed;
        }
        case "bot/schedule/list": {
            if (!checkOptionalKeys(args, ["threadId"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/list");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            return args;
        }
        case "bot/schedule/create": {
            if (!checkOptionalKeys(args, ["threadId", "name", "prompt", "cron", "runAt", "endAt", "timezone", "status"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/create");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (!isNonEmptyString(args.prompt, 8_000)) {
                throw new BotError("protocol/args-invalid", "invalid schedule prompt");
            }
            if (args.name !== undefined && !isNonEmptyString(args.name, 128)) {
                throw new BotError("protocol/args-invalid", "invalid schedule name");
            }
            const hasCron = args.cron !== undefined;
            const hasRunAt = args.runAt !== undefined;
            if (hasCron === hasRunAt) {
                throw new BotError("protocol/args-invalid", "schedule requires exactly one of cron or runAt");
            }
            if (hasCron && !isNonEmptyString(args.cron, 128)) {
                throw new BotError("protocol/args-invalid", "invalid cron expression");
            }
            if (hasRunAt && !positiveInt(args.runAt)) {
                throw new BotError("protocol/args-invalid", "invalid runAt");
            }
            if (args.endAt !== undefined && (!hasCron || !positiveInt(args.endAt))) {
                throw new BotError("protocol/args-invalid", "invalid endAt");
            }
            if (args.timezone !== undefined && !isNonEmptyString(args.timezone, 100)) {
                throw new BotError("protocol/args-invalid", "invalid timezone");
            }
            if (args.status !== undefined && args.status !== "active" && args.status !== "paused") {
                throw new BotError("protocol/args-invalid", "invalid schedule status");
            }
            return args;
        }
        case "bot/schedule/update": {
            if (!checkOptionalKeys(args, [
                "scheduleId",
                "name",
                "prompt",
                "cron",
                "runAt",
                "endAt",
                "timezone",
                "status",
            ])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/update");
            }
            if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
                throw new BotError("protocol/args-invalid", "invalid scheduleId");
            }
            if (args.name !== undefined && !isNonEmptyString(args.name, 128)) {
                throw new BotError("protocol/args-invalid", "invalid schedule name");
            }
            if (args.prompt !== undefined && !isNonEmptyString(args.prompt, 8_000)) {
                throw new BotError("protocol/args-invalid", "invalid schedule prompt");
            }
            if (args.cron !== undefined && !isNonEmptyString(args.cron, 128)) {
                throw new BotError("protocol/args-invalid", "invalid cron");
            }
            if (args.runAt !== undefined && !positiveInt(args.runAt)) {
                throw new BotError("protocol/args-invalid", "invalid runAt");
            }
            if (args.endAt !== undefined && args.endAt !== null && !positiveInt(args.endAt)) {
                throw new BotError("protocol/args-invalid", "invalid endAt");
            }
            if (args.timezone !== undefined && !isNonEmptyString(args.timezone, 100)) {
                throw new BotError("protocol/args-invalid", "invalid timezone");
            }
            if (args.status !== undefined && args.status !== "active" && args.status !== "paused") {
                throw new BotError("protocol/args-invalid", "invalid status");
            }
            return args;
        }
        case "bot/schedule/pause":
        case "bot/schedule/delete": {
            if (!checkOptionalKeys(args, ["scheduleId"])) {
                throw new BotError("protocol/args-invalid", `unexpected field in ${method}`);
            }
            if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
                throw new BotError("protocol/args-invalid", "invalid scheduleId");
            }
            return args;
        }
        case "bot/attachment/begin": {
            if (!checkOptionalKeys(args, ["uploadId", "fileName", "mimeType", "totalBytes", "sha256"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/begin");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            if (!isNonEmptyString(args.fileName, 256) ||
                /[\\/\u0000-\u001f\u007f]/.test(args.fileName)) {
                throw new BotError("protocol/args-invalid", "invalid fileName");
            }
            if (!isNonEmptyString(args.mimeType, 160)) {
                throw new BotError("protocol/args-invalid", "invalid mimeType");
            }
            if (!positiveInt(args.totalBytes)) {
                throw new BotError("protocol/args-invalid", "invalid totalBytes");
            }
            if (args.sha256 !== undefined && !isSha256Hex(args.sha256)) {
                throw new BotError("protocol/args-invalid", "invalid sha256");
            }
            return args;
        }
        case "bot/attachment/chunk": {
            if (!checkOptionalKeys(args, ["uploadId", "seq", "data"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/chunk");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            if (!platformInteger(args.seq)) {
                throw new BotError("protocol/args-invalid", "invalid chunk seq");
            }
            if (typeof args.data !== "string" || !isCanonicalStandardBase64(args.data)) {
                throw new BotError("protocol/args-invalid", "invalid base64 chunk data");
            }
            return args;
        }
        case "bot/attachment/commit": {
            if (!checkOptionalKeys(args, ["uploadId", "sha256"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/commit");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            if (args.sha256 !== undefined && !isSha256Hex(args.sha256)) {
                throw new BotError("protocol/args-invalid", "invalid sha256");
            }
            return args;
        }
        case "bot/attachment/abort": {
            if (!checkOptionalKeys(args, ["uploadId"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/abort");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            return args;
        }
        case "bot/deliverable/read": {
            if (!checkOptionalKeys(args, ["deliverableId", "offset", "length"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/deliverable/read");
            }
            if (typeof args.deliverableId !== "string" || !ID_TOKEN_RE.test(args.deliverableId)) {
                throw new BotError("protocol/args-invalid", "invalid deliverableId");
            }
            if (args.offset !== undefined && !platformInteger(args.offset)) {
                throw new BotError("protocol/args-invalid", "invalid offset");
            }
            if (args.length !== undefined &&
                (!positiveInt(args.length) || args.length > BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes)) {
                throw new BotError("protocol/args-invalid", "invalid length");
            }
            return args;
        }
    }
}
export function parseBotTurnStatusResponse(value) {
    return platformParseData(value, response => isPlainRecord(response) && platformExact(response, {
        requestId: id => typeof id === "string" && ID_TOKEN_RE.test(id),
        status: oneOf(["running", "completed", "cancelled", "failed", "incomplete", "unknown", "not_dispatched"]),
        ...(Object.hasOwn(response, "turnId") ? { turnId: (id) => typeof id === "string" && ID_TOKEN_RE.test(id) } : {}),
    }));
}
export function encodeBotFrame(frame) {
    return JSON.stringify(frame);
}
/**
 * Parses and validates one inbound client frame on `/bot/v1`.
 * Throws `BotError` with `transport/frame-too-large`, `protocol/bad-frame`,
 * `protocol/unknown-method`, or `protocol/args-invalid`.
 */
export function parseBotClientFrame(rawText, maxBytes = BOT_DEFAULT_LIMITS.maxFrameBytes) {
    if (utf8(rawText).length > maxBytes) {
        throw new BotError("transport/frame-too-large");
    }
    let decoded;
    try {
        decoded = JSON.parse(rawText);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame is not valid JSON");
    }
    let snap;
    try {
        snap = botDataSnapshot(decoded);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame contains invalid values");
    }
    if (!isPlainRecord(snap) || typeof snap.t !== "string") {
        throw new BotError("protocol/bad-frame", "frame must be an object with string field t");
    }
    switch (snap.t) {
        case "bot/offer":
        case "bot/hello": {
            const hs = parseBotHandshakeFrame(snap);
            if (!hs || (hs.t !== "bot/offer" && hs.t !== "bot/hello")) {
                throw new BotError("protocol/bad-frame", `invalid ${snap.t} frame`);
            }
            return hs;
        }
        case "req": {
            if (!checkOptionalKeys(snap, ["t", "id", "method", "args"])) {
                throw new BotError("protocol/bad-frame", "unexpected field in req frame");
            }
            if (typeof snap.id !== "string" || !ID_TOKEN_RE.test(snap.id)) {
                throw new BotError("protocol/bad-frame", "invalid req id");
            }
            if (!isBotRpcMethod(snap.method)) {
                throw new BotError("protocol/unknown-method", `unknown bot method: ${String(snap.method)}`);
            }
            const args = parseBotRpcArgs(snap.method, snap.args);
            return { t: "req", id: snap.id, method: snap.method, args };
        }
        case "ping": {
            if (!platformExact(snap, { t: literal("ping"), at: platformInteger })) {
                throw new BotError("protocol/bad-frame", "invalid ping frame");
            }
            return snap;
        }
        case "bye": {
            if (!checkOptionalKeys(snap, ["t", "code", "reason"]) ||
                !platformInteger(snap.code) ||
                (snap.reason !== undefined && (typeof snap.reason !== "string" || snap.reason.length > 512))) {
                throw new BotError("protocol/bad-frame", "invalid bye frame");
            }
            return snap;
        }
        default:
            throw new BotError("protocol/bad-frame", `unsupported client frame type: ${snap.t}`);
    }
}
const checkBotWireError = v => isPlainRecord(v) &&
    checkOptionalKeys(v, ["code", "message", "retryable", "details"]) &&
    typeof v.code === "string" &&
    Object.hasOwn(BOT_ERROR_DEFINITIONS, v.code) &&
    typeof v.message === "string" &&
    typeof v.retryable === "boolean" &&
    (v.details === undefined || isPlainRecord(v.details));
const checkBotTurnUsage = v => platformExact(v, {
    inputTokens: platformInteger,
    outputTokens: platformInteger,
    totalTokens: platformInteger,
});
const checkBotDeliverableSummary = v => platformExact(v, {
    deliverableId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256),
    mimeType: x => isNonEmptyString(x, 160),
    bytes: platformInteger,
    sha256: isSha256Hex,
    createdAt: platformInteger,
});
/**
 * Parses and validates one outbound server frame on `/bot/v1`.
 */
export function parseBotServerFrame(rawText, maxBytes = BOT_DEFAULT_LIMITS.maxFrameBytes) {
    if (utf8(rawText).length > maxBytes) {
        throw new BotError("transport/frame-too-large");
    }
    let decoded;
    try {
        decoded = JSON.parse(rawText);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame is not valid JSON");
    }
    let snap;
    try {
        snap = botDataSnapshot(decoded);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame contains invalid values");
    }
    if (!isPlainRecord(snap) || typeof snap.t !== "string") {
        throw new BotError("protocol/bad-frame", "frame must be an object with string field t");
    }
    switch (snap.t) {
        case "bot/work/view": {
            const parsed = parseBotWorkViewFrame(snap);
            if (!parsed)
                throw new BotError("protocol/bad-frame");
            return parsed;
        }
        case 'bot/gitlab/project-changed':
            if (!platformExact(snap, { t: literal('bot/gitlab/project-changed') }))
                throw new BotError('protocol/bad-frame');
            return { t: 'bot/gitlab/project-changed' };
        case "bot/connector/changed":
            if (!isBotConnectorChangedFrame(snap))
                throw new BotError("protocol/bad-frame");
            return snap;
        case "bot/private/changed":
            if (!isBotPrivateChanged(snap) && !isBotDispatchTaskChanged(snap) && !isBotDispatchPreviewChanged(snap))
                throw new BotError("protocol/bad-frame");
            return snap;
        case "bot/coord/changed":
            if (!isBotCoordChanged(snap))
                throw new BotError("protocol/bad-frame");
            return snap;
        case "bot/challenge":
        case "bot/accepted":
        case "bot/rejected": {
            const hs = parseBotHandshakeFrame(snap);
            if (!hs || (hs.t !== "bot/challenge" && hs.t !== "bot/accepted" && hs.t !== "bot/rejected")) {
                throw new BotError("protocol/bad-frame", `invalid ${snap.t} frame`);
            }
            return hs;
        }
        case "res": {
            if (typeof snap.id !== "string" || !ID_TOKEN_RE.test(snap.id) || typeof snap.ok !== "boolean") {
                throw new BotError("protocol/bad-frame", "invalid res frame");
            }
            if (snap.ok) {
                if (!checkOptionalKeys(snap, ["t", "id", "ok", "value"])) {
                    throw new BotError("protocol/bad-frame", "unexpected field in ok res frame");
                }
                return snap;
            }
            if (!checkOptionalKeys(snap, ["t", "id", "ok", "error"]) || !checkBotWireError(snap.error)) {
                throw new BotError("protocol/bad-frame", "invalid error res frame");
            }
            return snap;
        }
        case "pong": {
            if (!platformExact(snap, { t: literal("pong"), at: platformInteger })) {
                throw new BotError("protocol/bad-frame", "invalid pong frame");
            }
            return snap;
        }
        case "bye": {
            if (!checkOptionalKeys(snap, ["t", "code", "reason"]) ||
                !platformInteger(snap.code) ||
                (snap.reason !== undefined && typeof snap.reason !== "string")) {
                throw new BotError("protocol/bad-frame", "invalid bye frame");
            }
            return snap;
        }
        case "error": {
            if (!platformExact(snap, { t: literal("error"), error: checkBotWireError })) {
                throw new BotError("protocol/bad-frame", "invalid error frame");
            }
            return snap;
        }
        case "bot/turn/started": {
            if (!platformExact(snap, {
                t: literal("bot/turn/started"),
                turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                requestId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                threadId: x => isNonEmptyString(x, 256),
                seq: positiveInt,
                model: isModelId,
                startedAt: platformInteger,
                ...(Object.hasOwn(snap, "space") ? { space: isBotTurnSpaceRoute } : {}),
            })) {
                throw new BotError("protocol/bad-frame", "invalid bot/turn/started frame");
            }
            return snap;
        }
        case "bot/turn/delta": {
            if (!platformExact(snap, {
                t: literal("bot/turn/delta"),
                turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                threadId: x => isNonEmptyString(x, 256),
                seq: positiveInt,
                kind: oneOf(["text", "reasoning"]),
                delta: x => typeof x === "string",
                at: platformInteger,
            })) {
                throw new BotError("protocol/bad-frame", "invalid bot/turn/delta frame");
            }
            return snap;
        }
        case "bot/tool/progress": {
            if (!checkOptionalKeys(snap, [
                "t",
                "turnId",
                "threadId",
                "seq",
                "toolCallId",
                "toolName",
                "phase",
                "summary",
                "deliverableIds",
                "at",
            ]) ||
                typeof snap.turnId !== "string" ||
                !ID_TOKEN_RE.test(snap.turnId) ||
                !isNonEmptyString(snap.threadId, 256) ||
                !positiveInt(snap.seq) ||
                typeof snap.toolCallId !== "string" ||
                !ID_TOKEN_RE.test(snap.toolCallId) ||
                !isNonEmptyString(snap.toolName, 128) ||
                !oneOf(["started", "progress", "completed", "failed", "awaiting_confirmation"])(snap.phase) ||
                (snap.summary !== undefined && typeof snap.summary !== "string") ||
                (snap.deliverableIds !== undefined &&
                    !checkArray(x => typeof x === "string" && ID_TOKEN_RE.test(x), id => id, 64)(snap.deliverableIds)) ||
                !platformInteger(snap.at)) {
                throw new BotError("protocol/bad-frame", "invalid bot/tool/progress frame");
            }
            return snap;
        }
        case "bot/confirm/request": {
            if (!platformExact(snap, {
                t: literal("bot/confirm/request"),
                turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                threadId: x => isNonEmptyString(x, 256),
                seq: positiveInt,
                confirmation: checkBotPendingConfirmation,
                ...(Object.hasOwn(snap, "pushEventId") ? { pushEventId: isBotPushEventId } : {}),
            })) {
                throw new BotError("protocol/bad-frame", "invalid bot/confirm/request frame");
            }
            return snap;
        }
        case "bot/confirm/closed": {
            if (!checkOptionalKeys(snap, ["t", "confirmId", "turnId", "threadId", "seq", "reason", "at"]) ||
                typeof snap.confirmId !== "string" ||
                !ID_TOKEN_RE.test(snap.confirmId) ||
                typeof snap.turnId !== "string" ||
                !ID_TOKEN_RE.test(snap.turnId) ||
                !isNonEmptyString(snap.threadId, 256) ||
                (snap.seq !== undefined && !positiveInt(snap.seq)) ||
                !oneOf(["approved", "declined", "expired", "cancelled", "revoked", "turn_ended"])(snap.reason) ||
                !platformInteger(snap.at)) {
                throw new BotError("protocol/bad-frame", "invalid bot/confirm/closed frame");
            }
            return snap;
        }
        case "bot/turn/terminal": {
            if (!checkOptionalKeys(snap, [
                "t",
                "turnId",
                "requestId",
                "threadId",
                "seq",
                "status",
                "text",
                "assistantMessageId",
                "sources",
                "connectorHints",
                "memoryEvents",
                "dshDispatches",
                "threadSuggestion",
                "usage",
                "deliverables",
                "error",
                "finishedAt",
                "pushEventId",
            ]) ||
                typeof snap.turnId !== "string" ||
                !ID_TOKEN_RE.test(snap.turnId) ||
                typeof snap.requestId !== "string" ||
                !ID_TOKEN_RE.test(snap.requestId) ||
                !isNonEmptyString(snap.threadId, 256) ||
                !positiveInt(snap.seq) ||
                !oneOf(["completed", "cancelled", "failed", "incomplete", "unknown"])(snap.status) ||
                (snap.text !== undefined && typeof snap.text !== "string") ||
                (snap.assistantMessageId !== undefined &&
                    (typeof snap.assistantMessageId !== "string" || !ID_TOKEN_RE.test(snap.assistantMessageId))) ||
                (snap.sources !== undefined && !isBotTurnSources(snap.sources)) ||
                (snap.connectorHints !== undefined && !isBotConnectorHints(snap.connectorHints)) ||
                (snap.memoryEvents !== undefined && !isBotMemoryChangeEvents(snap.memoryEvents)) ||
                (snap.dshDispatches !== undefined && !parseBotDshDispatches(snap.dshDispatches)) ||
                (snap.threadSuggestion !== undefined && !isBotThreadSuggestion(snap.threadSuggestion)) ||
                (snap.usage !== undefined && !checkBotTurnUsage(snap.usage)) ||
                (snap.deliverables !== undefined &&
                    !checkArray(checkBotDeliverableSummary, d => d.deliverableId, 64)(snap.deliverables)) ||
                (snap.error !== undefined && !checkBotWireError(snap.error)) ||
                (snap.pushEventId !== undefined && !isBotPushEventId(snap.pushEventId)) ||
                !platformInteger(snap.finishedAt)) {
                throw new BotError("protocol/bad-frame", "invalid bot/turn/terminal frame");
            }
            return snap;
        }
        case "bot/access/revoked": {
            if (!checkOptionalKeys(snap, ["t", "nodeId", "botId", "accountId", "reason", "authEpoch", "at"]) ||
                !isBotNodeId(snap.nodeId) ||
                !isBotId(snap.botId) ||
                !isAccountId(snap.accountId) ||
                !oneOf([
                    "grant_revoked",
                    "grant_disabled",
                    "account_disabled",
                    "registration_revoked",
                    "login_revoked",
                    "node_revoked",
                    "epoch_mismatch",
                    "lease_expired",
                    "policy_expired",
                    "time_untrusted",
                ])(snap.reason) ||
                (snap.authEpoch !== undefined && !checkBotAuthEpoch(snap.authEpoch)) ||
                !platformInteger(snap.at)) {
                throw new BotError("protocol/bad-frame", "invalid bot/access/revoked frame");
            }
            return snap;
        }
        case "bot/computer/state": {
            if (!checkBotComputerStateFrame(snap)) {
                throw new BotError("protocol/bad-frame", "invalid bot/computer/state frame");
            }
            return snap;
        }
        default:
            if (checkBotGroupPushFrame(snap))
                return snap;
            throw new BotError("protocol/bad-frame", `unsupported server frame type: ${snap.t}`);
    }
}
