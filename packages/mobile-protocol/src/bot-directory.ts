/** App Bot directory and connection contract. */
import {
  BOT_SHARED_GROUP_ANCHOR,
  sameBotSharedGroupScope,
  BOT_MAX_GRANTS,
  type BotBinding,
  type BotDescriptor,
  type BotGrantRole,
  type BotSigned,
  type Check,
  checkArray,
  checkBotBinding,
  checkBotDescriptor,
  checkBotSigned,
  isBotId,
  isBotNodeId,
  isRegistrationId,
  literal,
  nullable,
  oneOf,
  positiveInt,
  safeDisplayName,
} from "./bot-contracts.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";

export const PLATFORM_APP_BOTS_PATH = "/api/v1/app/bots" as const;

export const PLATFORM_BOT_CONNECT_PATH = "/api/v1/bot-connect" as const;

export const BOT_MIN_APP_VERSION = "0.7.0" as const;
export const BOT_NODE_PRESENCE_MS = 60_000 as const;

// ---------------------------------------------------------------------------
// App-side Bot directory & /api/v1/bot-connect contracts
// ---------------------------------------------------------------------------

export const BOT_NODE_PRESENCE_STATES = ["online", "offline", "unknown"] as const;
export type BotNodePresenceState = (typeof BOT_NODE_PRESENCE_STATES)[number];

export interface BotNodePresence {
  readonly nodeId: string;
  readonly state: BotNodePresenceState;
  readonly validForMs: number | null;
}

export interface AppBotDirectoryItem {
  readonly nodeId: string;
  readonly nodeDisplayName: string;
  readonly bot: BotDescriptor;
  readonly role: BotGrantRole;
  readonly grantEpoch: number;
  readonly presence: BotNodePresenceState;
  readonly presenceValidForMs: number | null;
}

export interface AppBotsResponse {
  readonly schemaVersion: 1;
  readonly bots: readonly AppBotDirectoryItem[];
}

export interface BotConnectRequest {
  readonly nodeId: string;
  readonly botId: string;
  readonly registrationId: string;
}

export interface BotConnectResponse {
  readonly schemaVersion: 1;
  readonly binding: BotBinding;
  readonly lease: BotSigned<"bot-lease">;
  readonly presence: BotNodePresence;
}

const checkBotNodePresence: Check = v =>
  platformExact(v, {
    nodeId: isBotNodeId,
    state: oneOf(BOT_NODE_PRESENCE_STATES),
    validForMs: nullable(platformInteger),
  });

const checkAppBotDirectoryItem: Check = v =>
  platformExact(v, {
    nodeId: isBotNodeId,
    nodeDisplayName: safeDisplayName,
    bot: checkBotDescriptor,
    role: oneOf(["manager", "user"]),
    grantEpoch: positiveInt,
    presence: oneOf(BOT_NODE_PRESENCE_STATES),
    presenceValidForMs: nullable(platformInteger),
  });

export function parseAppBotsResponse(value: unknown): AppBotsResponse | null {
  return platformParseData<AppBotsResponse>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      bots: checkArray<AppBotDirectoryItem>(
        checkAppBotDirectoryItem,
        item => `${item.nodeId}:${item.bot.botId}`,
        BOT_MAX_GRANTS,
      ),
    }),
  );
}

export function parseBotConnectRequest(value: unknown): BotConnectRequest | null {
  return platformParseData<BotConnectRequest>(value, v =>
    platformExact(v, {
      nodeId: isBotNodeId,
      botId: v => isBotId(v) && v !== BOT_SHARED_GROUP_ANCHOR,
      registrationId: isRegistrationId,
    }),
  );
}

export function parseBotConnectResponse(value: unknown): BotConnectResponse | null {
  return platformParseData<BotConnectResponse>(value, v => {
    if (!platformExact(v, {
      schemaVersion: literal(1),
      binding: checkBotBinding,
      lease: l => checkBotSigned(l) && (l as BotSigned).purpose === "bot-lease",
      presence: checkBotNodePresence,
    })) return false;
    const { binding, lease: { payload }, presence } = v as BotConnectResponse;
    if (!binding.groupScope && !payload.groupScope) return true;
    return sameBotSharedGroupScope(binding.groupScope, payload.groupScope)
      && binding.nodeId === payload.nodeId && binding.nodeId === presence.nodeId
      && binding.accountId === payload.accountId && binding.registrationId === payload.registrationId
      && binding.deviceId === payload.deviceId && binding.deviceKeyFingerprint === payload.deviceKeyFingerprint
      && binding.leaseId === payload.leaseId && binding.expiresAt === payload.expiresAt
      && binding.grantEpoch === payload.authEpoch.botGrant;
  });
}
