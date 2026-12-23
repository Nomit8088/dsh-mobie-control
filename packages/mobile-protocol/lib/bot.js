/** Cross-platform Bot protocol. Field validation and signing use only portable TypeScript. */
export { BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_CAPABILITY_PACKS, BOT_CAP_AGENT_PROFILE, BOT_CAP_ATTACHMENTS, BOT_CAP_BROWSER, BOT_CAP_CHAT_FEATURES, BOT_CAP_CONFIRMATIONS, BOT_CAP_CORE, BOT_CAP_MODEL_OPTIONS, BOT_CAP_MULTI_USER_GROUPS, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_REASONING, BOT_CAP_RECENT_HISTORY, BOT_CAP_SCHEDULES, BOT_CAP_SEARCH, BOT_CAP_TURN_STATUS, BOT_CHAT_ATTACHMENT_MIME_TYPES, BOT_CHAT_DOCUMENT_MIME_TYPES, BOT_CHAT_IMAGE_MIME_TYPES, BOT_DEFAULT_LIMITS, BOT_ERROR_CODES, BOT_ERROR_DEFINITIONS, BOT_HANDSHAKE_REJECT_CODES, BOT_MAX_ACCOUNT_POLICIES, BOT_MAX_BOTS_PER_NODE, BOT_MAX_GRANTS, BOT_MAX_MODELS_PER_BOT, BOT_MAX_MODELS_PER_NODE, BOT_MAX_REVOCATIONS, BOT_MAX_SUBJECT_EPOCHS, BOT_MAX_USAGE_ACCOUNTS, BOT_MODEL_INPUT_MODALITIES, BOT_MODEL_SOURCES, BOT_PERSONAL_AVATAR_COLORS, BOT_PERSONAL_AVATAR_SHAPES, BOT_PERSONAL_COMMAND_LIFETIME_MS, BOT_PERSONAL_DEFAULT_AVATAR, BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS, BOT_PERSONAL_MAX_DISABLED_SKILLS, BOT_PERSONAL_MAX_INSTRUCTIONS, BOT_PERSONAL_MAX_NAME, BOT_PERSONAL_MAX_PER_ACCOUNT, BOT_PERSONAL_SYNC_BATCH, BOT_PERSONA_PRESETS, BOT_PROTOCOL_PATH, BOT_PROTOCOL_VERSION, BOT_PURPOSES, BOT_QUOTA_BOUNDS, BOT_REASONING_EFFORTS, BOT_SCHEMA_VERSION, BOT_SHARED_GROUP_ANCHOR, BOT_SHARED_GROUP_MAX_MEMBERS, BOT_SHARED_GROUP_MAX_PER_ACCOUNT, BOT_SHARED_GROUP_MAX_PER_NODE, BOT_SHARED_GROUP_POLICY_TTL_MS, DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS, BotError, botAgentId, botAuthEpochsEqual, botBindingIdFromDigest, botBindingIdInput, botCanonicalJson, botMainThreadId, botResourceId, botSignedLifetime, botSigningBytes, botValueCanonicalJson, checkBotPersonalInstructions, checkBotPersonalLegacyInstructions, computeBotBindingId, checkBotSharedGroupPolicy, checkBotSharedGroupScope, isBotSharedGroupBotIds, isBotSharedGroupTitle, sameBotSharedGroupScope, isBotBindingId, isBotChatImageMimeType, isBotId, isBotNodeId, isBotPersonaPreset, isBotPersonalAvatar, isBotPublicDnsHostname, isValidBotSocketUrl, parseBotAccountPermissions, parseBotAccountPolicyEntry, parseBotAccountQuotas, parseBotBinding, parseBotDescriptor, parseBotHandshakeChallenge, parseBotLease, parseBotLoginRevocation, parseBotModelMetadata, parseBotNodeCapabilitiesReport, parseBotNodePolicySnapshot, parseBotProof, parseBotSigned, parseBotSocketUrl, sameBotAudience, toBotWireError, verifyBotSigned, } from "./bot-contracts.js";
export * from "./bot-frames.js";
export * from "./bot-private.js";
export * from "./bot-dispatch-config.js";
export * from "./bot-groups.js";
export * from "./bot-shared-groups.js";
export * from "./bot-computer.js";
export * from "./bot-dsh.js";
export * from "./personal.js";
export * from "./bot-node.js";
export * from "./bot-directory.js";
export * from "./bot-personal.js";
export * from "./bot-memory.js";
export * from "./bot-threads.js";
export * from "./bot-skills.js";
export * from "./bot-managed-skills.js";
export * from "./bot-push.js";
export { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS } from "./platform.js";
