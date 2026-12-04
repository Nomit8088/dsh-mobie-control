/** Personal Bot lifecycle, settings, and signed node commands. */
import {
  BOT_PERSONAL_COMMAND_LIFETIME_MS,
  BOT_PERSONAL_MAX_PER_ACCOUNT,
  BOT_PERSONAL_SYNC_BATCH,
  type BotDescriptor,
  type BotPersonalAvatar,
  type BotResult,
  type BotVerify,
  type Check,
  botCanonicalJson,
  checkArray,
  checkBotDescriptor,
  checkBotPersonalInstructions,
  isAccountId,
  isBotId,
  isBotNodeId,
  isBotPersonalAvatar,
  isOperationId,
  isPlainRecord,
  isSha256Hex,
  literal,
  nullable,
  oneOf,
  positiveInt,
  safeDisplayName,
  shortText,
} from "./bot-contracts.ts";
import { platformParseData } from "./platform-data.ts";
import { type PlatformTime, checkPlatformWindow } from "./platform-sign.ts";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";
import { type TrustKeyset, authorizeTrustKey, parseTrustKeyset } from "./trust-keys.ts";
import { b64urlDecode, utf8 } from "./util.ts";

export const PLATFORM_APP_PERSONAL_BOTS_PATH = "/api/v1/app/bots/personal" as const;
export const PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH = "/api/v1/app/bots/personal/operations" as const;
export const PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH = "/api/v1/bot-nodes/personal/sync" as const;

export const BOT_PERSONAL_STATES = ["preparing", "ready", "failed", "disabled", "deleting", "deleted"] as const;
export type BotPersonalState = (typeof BOT_PERSONAL_STATES)[number];

export interface BotPersonalItem {
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly avatar: BotPersonalAvatar;
  readonly revision: number;
  readonly operationId: string;
  readonly state: BotPersonalState;
}

export interface BotPersonalAppDirectory {
  readonly schemaVersion: 1;
  readonly creation: { readonly limit: number; readonly used: number; readonly available: boolean } | null;
  readonly bots: readonly BotPersonalItem[];
}

interface BotPersonalAppearance {
  readonly displayName: string;
  readonly avatar: BotPersonalAvatar;
}

type BotPersonalTarget = { readonly nodeId: string; readonly botId: string; readonly expectedRevision: number };

export type BotPersonalMutation = { readonly operationId: string } & (
  | ({ readonly type: "create" } & BotPersonalAppearance)
  | ({ readonly type: "update" } & BotPersonalTarget & BotPersonalAppearance)
  | ({ readonly type: "delete" } & BotPersonalTarget)
);

export interface BotPersonalSettings {
  readonly revision: number;
  readonly instructions: string;
}

const personalAppearanceFields = { displayName: safeDisplayName, avatar: isBotPersonalAvatar };
const personalTargetFields = { nodeId: isBotNodeId, botId: isBotId, expectedRevision: positiveInt };
const checkBotPersonalItem: Check = value => platformExact(value, {
  nodeId: isBotNodeId, botId: isBotId, revision: positiveInt, operationId: isOperationId,
  state: oneOf(BOT_PERSONAL_STATES), ...personalAppearanceFields,
});

export const parseBotPersonalItem = (value: unknown): BotPersonalItem | null =>
  platformParseData<BotPersonalItem>(value, checkBotPersonalItem);

export const parseBotPersonalAppDirectory = (value: unknown): BotPersonalAppDirectory | null =>
  platformParseData<BotPersonalAppDirectory>(value, item => platformExact(item, {
    schemaVersion: literal(1),
    creation: nullable(config => platformExact(config, {
      limit: count => positiveInt(count) && Number(count) <= BOT_PERSONAL_MAX_PER_ACCOUNT,
      used: platformInteger,
      available: flag => typeof flag === "boolean",
    })),
    bots: checkArray<BotPersonalItem>(checkBotPersonalItem, ({ nodeId, botId }) => `${nodeId}:${botId}`, 256),
  }));

export const parseBotPersonalMutation = (value: unknown): BotPersonalMutation | null =>
  platformParseData<BotPersonalMutation>(value, item => {
    if (!isPlainRecord(item)) return false;
    const operationId = isOperationId;
    switch (item.type) {
      case "create": return platformExact(item, { type: literal("create"), operationId, ...personalAppearanceFields });
      case "update": return platformExact(item, { type: literal("update"), operationId, ...personalTargetFields, ...personalAppearanceFields });
      case "delete": return platformExact(item, { type: literal("delete"), operationId, ...personalTargetFields });
      default: return false;
    }
  });

export const parseBotPersonalSettings = (value: unknown): BotPersonalSettings | null =>
  platformParseData<BotPersonalSettings>(value, item => platformExact(item, {
    revision: positiveInt, instructions: checkBotPersonalInstructions,
  }));

export interface BotPersonalCommand {
  readonly schemaVersion: 1;
  readonly platformId: string;
  readonly nodeId: string;
  readonly operationId: string;
  readonly botId: string;
  readonly ownerAccountId: string;
  readonly templateId: string;
  readonly revision: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly change: ({ readonly type: "upsert" } & BotPersonalAppearance) | { readonly type: "delete" };
}

export interface BotPersonalSignedCommand {
  readonly payload: BotPersonalCommand;
  readonly keyId: string;
  readonly signature: string;
}

export function botPersonalCommandSigningBytes(payload: BotPersonalCommand): Uint8Array {
  return utf8(`dshmobile-bot-personal-command/v1\n${botCanonicalJson(payload)}`);
}

/**
 * Verify a Gateway personal-bot command against the unified trust keyset
 * (bot domain, `bot-personal-command` purpose). The caller still checks
 * nodeId/platformId binding and operation idempotency.
 */
export function verifyBotPersonalCommand(signed: BotPersonalSignedCommand, context: {
  readonly keyset: TrustKeyset; readonly issuer: string; readonly time: PlatformTime; readonly verify: BotVerify;
}): BotResult<BotPersonalCommand, "auth/invalid" | "auth/expired" | "authority/unavailable"> {
  try {
    const keyset = parseTrustKeyset(context.keyset);
    if (!keyset || keyset.issuer !== context.issuer || signed.payload.platformId !== context.issuer) return { ok: false, error: "auth/invalid" };
    const authorized = authorizeTrustKey(keyset, signed.keyId, "bot-personal-command", signed.payload, context.time);
    if (!authorized.ok) {
      return { ok: false, error: authorized.error === "auth/time-untrusted" || authorized.error === "trust/stale" ? "authority/unavailable"
        : authorized.error === "auth/expired" ? "auth/expired" : "auth/invalid" };
    }
    const window = checkPlatformWindow(signed.payload.issuedAt, signed.payload.expiresAt, context.time);
    if (!window.ok) return { ok: false, error: window.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired" };
    if (!context.verify(b64urlDecode(authorized.key.publicKey), botPersonalCommandSigningBytes(signed.payload), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed.payload };
  } catch {
    return { ok: false, error: "auth/invalid" };
  }
}

export interface BotPersonalNodeAck {
  readonly operationId: string;
  readonly botId: string;
  readonly revision: number;
  readonly status: "applied" | "failed";
  readonly descriptor: BotDescriptor | null;
  readonly error: "template-unavailable" | "revision-conflict" | "apply-failed" | null;
}

export interface BotPersonalNodeSyncRequest {
  readonly schemaVersion: 1;
  readonly templateId: string;
  readonly acknowledgements: readonly BotPersonalNodeAck[];
}

export interface BotPersonalNodeSyncResponse {
  readonly schemaVersion: 1;
  readonly commands: readonly BotPersonalSignedCommand[];
}

const checkBotPersonalNodeAck: Check = value => platformExact(value, {
  operationId: isOperationId, botId: isBotId, revision: positiveInt,
  status: oneOf(["applied", "failed"]), descriptor: nullable(checkBotDescriptor),
  error: nullable(oneOf(["template-unavailable", "revision-conflict", "apply-failed"])),
}) && ((value as BotPersonalNodeAck).status === "applied"
  ? (value as BotPersonalNodeAck).error === null
  : (value as BotPersonalNodeAck).descriptor === null && (value as BotPersonalNodeAck).error !== null);

export const parseBotPersonalNodeSyncRequest = (value: unknown): BotPersonalNodeSyncRequest | null =>
  platformParseData<BotPersonalNodeSyncRequest>(value, item => platformExact(item, {
    schemaVersion: literal(1), templateId: isBotId,
    acknowledgements: checkArray<BotPersonalNodeAck>(checkBotPersonalNodeAck, ({ operationId }) => operationId, BOT_PERSONAL_SYNC_BATCH),
  }));

const checkBotPersonalCommand: Check = value => platformExact(value, {
  schemaVersion: literal(1), platformId: shortText, nodeId: isBotNodeId, operationId: isOperationId,
  botId: isBotId, ownerAccountId: isAccountId, templateId: isBotId, revision: positiveInt,
  issuedAt: positiveInt, expiresAt: positiveInt,
  change: change => platformExact(change, { type: literal("upsert"), ...personalAppearanceFields }) ||
    platformExact(change, { type: literal("delete") }),
}) && (value as BotPersonalCommand).expiresAt > (value as BotPersonalCommand).issuedAt &&
  (value as BotPersonalCommand).expiresAt - (value as BotPersonalCommand).issuedAt <= BOT_PERSONAL_COMMAND_LIFETIME_MS;

const checkBotPersonalSignedCommand: Check = value => platformExact(value, {
  payload: checkBotPersonalCommand,
  keyId: isSha256Hex,
  signature: signature => isPlatformBase64url(signature, 64),
});

export const parseBotPersonalNodeSyncResponse = (value: unknown): BotPersonalNodeSyncResponse | null =>
  platformParseData<BotPersonalNodeSyncResponse>(value, item => platformExact(item, {
    schemaVersion: literal(1),
    commands: checkArray<BotPersonalSignedCommand>(checkBotPersonalSignedCommand, ({ payload }) => payload.operationId, BOT_PERSONAL_SYNC_BATCH),
  }));
