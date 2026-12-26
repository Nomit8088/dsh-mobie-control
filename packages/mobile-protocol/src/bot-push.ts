/** Bot push and Webhook contracts. */
import {
  type BotSha256Hex,
  type Check,
  botCanonicalJson,
  checkArray,
  isAccountId,
  isBotId,
  isBotNodeId,
  isPlainRecord,
  isRegistrationId,
  literal,
  oneOf,
  positiveInt,
} from "./bot-contracts.ts";
import { isBotGroupId } from "./bot-group-base.ts";
import { platformParseData } from "./platform-data.ts";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";
import { utf8 } from "./util.ts";

export const PLATFORM_BOT_NODE_PUSH_EVENTS_PATH = "/api/v1/bot-nodes/push/events" as const;
export const PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH = "/api/v1/bot-nodes/group-push/events" as const;

export const PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH = "/api/v1/app/bot-push/preferences" as const;
export const PLATFORM_APP_BOT_PUSH_STATUS_PATH = "/api/v1/app/bot-push/status" as const;
export const PLATFORM_APP_BOT_PUSH_RESOLVE_PATH = "/api/v1/app/bot-push/resolve" as const;
export const PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH = "/api/v1/app/bot-group-push/preferences" as const;
export const PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH = "/api/v1/app/bot-group-push/status" as const;

export const BOT_PUSH_EVENT_LIFETIME_MS = 600_000 as const;
export const BOT_GROUP_PUSH_MAX_ACCOUNTS = 16 as const;

// ---------------------------------------------------------------------------
// Bot Push & Webhook event contracts (isolated from DSH pd_ / pe_ / ps_)
// ---------------------------------------------------------------------------

export const BOT_TASK_PUSH_KINDS = ["bot/task-milestone", "bot/task-attention", "bot/task-result"] as const;
export type BotTaskPushKind = (typeof BOT_TASK_PUSH_KINDS)[number];
export const isBotTaskPushKind = (v: unknown): v is BotTaskPushKind =>
  BOT_TASK_PUSH_KINDS.some(kind => kind === v);

export const BOT_PUSH_KINDS = [
  "bot/turn-ended",
  "bot/confirm-request",
  "bot/schedule-fired",
  ...BOT_TASK_PUSH_KINDS,
] as const;

export type BotPushKind = (typeof BOT_PUSH_KINDS)[number];

export const BOT_GROUP_PUSH_KINDS = [
  "bot/group-message",
  "bot/group-mention",
  "bot/group-confirm-request",
] as const;

export type BotGroupPushKind = (typeof BOT_GROUP_PUSH_KINDS)[number];

export const isBotGroupPushKind = (v: unknown): v is BotGroupPushKind =>
  BOT_GROUP_PUSH_KINDS.some(kind => kind === v);

export const isBotPushEventId = (v: unknown): v is string =>
  typeof v === "string" && /^bpe_[0-9a-f]{64}$/.test(v);

export const isBotPushDeliveryId = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("bpd_") && isPlatformBase64url(v.slice(4), 24);

export const isBotPushSubscriptionId = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("bps_") && isPlatformBase64url(v.slice(4), 24);

export const isBotGroupPushEventId = (v: unknown): v is string =>
  typeof v === "string" && /^bge_[0-9a-f]{64}$/.test(v);

export const isBotGroupPushDeliveryId = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("bgd_") && isPlatformBase64url(v.slice(4), 24);

export const isBotGroupPushSubscriptionId = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("bgs_") && isPlatformBase64url(v.slice(4), 24);

export const isAnyBotPushDeliveryId = (v: unknown): v is string =>
  isBotPushDeliveryId(v) || isBotGroupPushDeliveryId(v);

const isBotPushRequestId: Check = v =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v);

const isBotPushRef: Check = v =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= 256 &&
  v === v.trim() &&
  !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v);

const checkBotPushKind: Check = v => BOT_PUSH_KINDS.some(kind => kind === v);

export function botPushEventIdentityBytes(
  nodeId: string,
  botId: string,
  kind: BotPushKind,
  threadId: string,
  source: string | number,
): Uint8Array {
  if (
    !isBotNodeId(nodeId) ||
    !isBotId(botId) ||
    !checkBotPushKind(kind) ||
    !isBotPushRef(threadId) ||
    !(typeof source === "number" ? platformInteger(source) : isBotPushRef(source))
  ) {
    throw new TypeError("invalid bot push event identity");
  }
  return utf8(botCanonicalJson(["cetus-bot-push/v1", nodeId, botId, kind, threadId, source]));
}

export function makeBotPushEventId(
  nodeId: string,
  botId: string,
  kind: BotPushKind,
  threadId: string,
  source: string | number,
  sha256Hex: BotSha256Hex,
): string {
  return `bpe_${sha256Hex(botPushEventIdentityBytes(nodeId, botId, kind, threadId, source))}`;
}

export function botGroupPushEventIdentityBytes(
  nodeId: string,
  groupId: string,
  kind: BotGroupPushKind,
  stableKey: string,
): Uint8Array {
  if (
    !isBotNodeId(nodeId) ||
    !isBotGroupId(groupId) ||
    !isBotGroupPushKind(kind) ||
    !isBotPushRef(stableKey)
  ) {
    throw new TypeError("invalid bot group push event identity");
  }
  return utf8(botCanonicalJson(["cetus-bot-group-push/v1", nodeId, groupId, kind, stableKey]));
}

export function makeBotGroupPushEventId(
  nodeId: string,
  groupId: string,
  kind: BotGroupPushKind,
  stableKey: string,
  sha256Hex: BotSha256Hex,
): string {
  return `bge_${sha256Hex(botGroupPushEventIdentityBytes(nodeId, groupId, kind, stableKey))}`;
}

export interface BotPushPublishRequest {
  readonly schemaVersion: 1;
  readonly action: "publish";
  readonly requestId: string;
  readonly eventId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly threadId: string;
  readonly kind: BotPushKind;
  readonly confirmId?: string;
  /** Do not deliver a detached approval to a client that cannot locate it. */
  readonly privateApproval?: true;
  readonly policyRevision: number;
  readonly occurredAt: number;
  readonly expiresAt: number;
  readonly online?: boolean;
}

export interface BotPushRevokeRequest {
  readonly schemaVersion: 1;
  readonly action: "revoke";
  readonly requestId: string;
  readonly eventId: string;
  readonly expiresAt: number;
}

export type BotPushEventRequest = BotPushPublishRequest | BotPushRevokeRequest;

/** Read-only, node-authenticated probe on the events path. Never sends new kinds to legacy gateways. */
export interface BotTaskPushCapabilitiesRequest {
  readonly schemaVersion: 1;
  readonly action: "capabilities";
  readonly botId: string;
  readonly accountId: string;
  readonly policyRevision: number;
}

export interface BotTaskPushCapabilitiesResponse {
  readonly schemaVersion: 1;
  readonly action: "capabilities";
  readonly kinds: readonly BotTaskPushKind[];
}

export function parseBotTaskPushCapabilitiesRequest(value: unknown): BotTaskPushCapabilitiesRequest | null {
  return platformParseData<BotTaskPushCapabilitiesRequest>(value, v => platformExact(v, {
    schemaVersion: literal(1), action: literal("capabilities"), botId: isBotId,
    accountId: isAccountId, policyRevision: positiveInt,
  }));
}

export function parseBotTaskPushCapabilitiesResponse(value: unknown): BotTaskPushCapabilitiesResponse | null {
  return platformParseData<BotTaskPushCapabilitiesResponse>(value, v => platformExact(v, {
    schemaVersion: literal(1), action: literal("capabilities"),
    kinds: checkArray<string>(isBotTaskPushKind, k => k, BOT_TASK_PUSH_KINDS.length),
  }));
}

export type BotPushEventResponse = {
  readonly schemaVersion: 1;
  readonly eventId: string;
} & (
  | {
      readonly state: "recorded";
      readonly queued: number;
      readonly accepted: number;
      readonly invalidated: number;
    }
  | { readonly state: "revoked" }
);

export interface BotPushPreferencesRequest {
  readonly schemaVersion: 1;
  readonly requestId: string;
  readonly registrationId: string;
  readonly channelGeneration: number;
  readonly nodeId: string;
  readonly botId: string;
  readonly revision: number;
  readonly kinds: readonly BotPushKind[];
}

export interface BotPushSubscription {
  readonly kind: BotPushKind;
  readonly subscriptionId: string;
}

export interface BotPushPreferencesResponse {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly subscriptions: readonly BotPushSubscription[];
}

export interface BotPushStatusRequest {
  readonly schemaVersion: 1;
  readonly taskPush?: true;
  readonly registrationId: string;
  readonly nodeId: string;
  readonly botId: string;
}

export type BotPushStatusResponse = {
  readonly schemaVersion: 1;
  readonly taskPush?: true;
  readonly nodeAvailable: boolean;
} & (
  | { readonly channelGeneration: null; readonly channelActive: false; readonly channelState: "missing" }
  | { readonly channelGeneration: number; readonly channelActive: true; readonly channelState: "active" }
  | {
      readonly channelGeneration: number;
      readonly channelActive: false;
      readonly channelState: "retired" | "invalid-token";
    }
);

export interface BotPushResolveRequest {
  readonly schemaVersion: 1;
  readonly registrationId: string;
  readonly deliveryId: string;
}

export interface BotPushBotResolveResponse {
  readonly schemaVersion: 1;
  readonly targetKind: "bot";
  readonly nodeId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly kind: BotPushKind;
  readonly confirmId?: string;
  readonly eventId: string;
  readonly expiresAt: number;
}

export interface BotPushGroupResolveResponse {
  readonly schemaVersion: 1;
  readonly targetKind: "group";
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: boolean;
  readonly kind: BotGroupPushKind;
  readonly confirmId?: string;
  readonly eventId: string;
  readonly expiresAt: number;
}

export type BotPushResolveResponse = BotPushBotResolveResponse | BotPushGroupResolveResponse;

export const isBotPushBotResolveResponse = (
  value: BotPushResolveResponse,
): value is BotPushBotResolveResponse => value.targetKind === "bot";

export const isBotPushGroupResolveResponse = (
  value: BotPushResolveResponse,
): value is BotPushGroupResolveResponse => value.targetKind === "group";

// ---------------------------------------------------------------------------
// Bot Group Push contracts (isolated on bge_ / bgd_ / bgs_ prefixes)
// ---------------------------------------------------------------------------

export interface BotGroupPushPublishRequest {
  readonly schemaVersion: 1;
  readonly action: "publish";
  readonly requestId: string;
  readonly eventId: string;
  readonly groupId: string;
  readonly groupKind: "personal" | "shared";
  readonly kind: BotGroupPushKind;
  readonly senderAccountId?: string;
  readonly mentionedAccountIds?: readonly string[];
  readonly confirmId?: string;
  readonly policyRevision: number;
  readonly occurredAt: number;
  readonly expiresAt: number;
  readonly onlineAccountIds?: readonly string[];
}

export interface BotGroupPushRevokeRequest {
  readonly schemaVersion: 1;
  readonly action: "revoke";
  readonly requestId: string;
  readonly eventId: string;
  readonly expiresAt: number;
}

export type BotGroupPushEventRequest = BotGroupPushPublishRequest | BotGroupPushRevokeRequest;

export type BotGroupPushEventResponse = {
  readonly schemaVersion: 1;
  readonly eventId: string;
} & (
  | {
      readonly state: "recorded";
      readonly queued: number;
      readonly accepted: number;
      readonly invalidated: number;
    }
  | { readonly state: "revoked" }
);

export interface BotGroupPushPreferencesRequest {
  readonly schemaVersion: 1;
  readonly requestId: string;
  readonly registrationId: string;
  readonly channelGeneration: number;
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: boolean;
  readonly revision: number;
  readonly kinds: readonly BotGroupPushKind[];
}

export interface BotGroupPushSubscription {
  readonly kind: BotGroupPushKind;
  readonly subscriptionId: string;
}

export interface BotGroupPushPreferencesResponse {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly subscriptions: readonly BotGroupPushSubscription[];
}

export interface BotGroupPushStatusRequest {
  readonly schemaVersion: 1;
  readonly registrationId: string;
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: boolean;
}

export type BotGroupPushStatusResponse = {
  readonly schemaVersion: 1;
  readonly nodeAvailable: boolean;
} & (
  | { readonly channelGeneration: null; readonly channelActive: false; readonly channelState: "missing" }
  | { readonly channelGeneration: number; readonly channelActive: true; readonly channelState: "active" }
  | {
      readonly channelGeneration: number;
      readonly channelActive: false;
      readonly channelState: "retired" | "invalid-token";
    }
);

export interface BotPushProviderData {
  readonly v: "1";
  readonly deliveryId: string;
  readonly subscriptionId: string;
  readonly eventId: string;
  readonly channelGeneration: string;
  readonly expiresAt: string;
}

const checkDecimalPositive: Check = v =>
  typeof v === "string" && /^[1-9][0-9]{0,15}$/.test(v) && positiveInt(Number(v));

const checkBool: Check = v => typeof v === "boolean";

export function parseBotPushEventRequest(value: unknown): BotPushEventRequest | null {
  return platformParseData<BotPushEventRequest>(value, v => {
    if (!isPlainRecord(v)) return false;
    if (v.action === "revoke") {
      return platformExact(v, {
        schemaVersion: literal(1),
        action: literal("revoke"),
        requestId: isBotPushRequestId,
        eventId: isBotPushEventId,
        expiresAt: positiveInt,
      });
    }
    if (v.action !== "publish") return false;
    const isConfirm = v.kind === "bot/confirm-request";
    const fields: Record<string, Check> = {
      schemaVersion: literal(1),
      action: literal("publish"),
      requestId: isBotPushRequestId,
      eventId: isBotPushEventId,
      botId: isBotId,
      accountId: isAccountId,
      threadId: isBotPushRef,
      kind: checkBotPushKind,
      policyRevision: positiveInt,
      occurredAt: positiveInt,
      expiresAt: positiveInt,
      ...(isConfirm ? { confirmId: isBotPushRef } : {}),
      ...(isConfirm && Object.hasOwn(v, "privateApproval") ? { privateApproval: (x: unknown) => x === true } : {}),
      ...(Object.hasOwn(v, "online") ? { online: checkBool } : {}),
    };
    if (!platformExact(v, fields)) return false;
    const req = v as unknown as BotPushPublishRequest;
    return req.expiresAt > req.occurredAt && req.expiresAt - req.occurredAt <= BOT_PUSH_EVENT_LIFETIME_MS;
  });
}

export function parseBotPushEventResponse(value: unknown): BotPushEventResponse | null {
  return platformParseData<BotPushEventResponse>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      eventId: isBotPushEventId,
      state: literal("revoked"),
    }) ||
    platformExact(v, {
      schemaVersion: literal(1),
      eventId: isBotPushEventId,
      state: literal("recorded"),
      queued: platformInteger,
      accepted: platformInteger,
      invalidated: platformInteger,
    }),
  );
}

export function parseBotPushPreferencesRequest(value: unknown): BotPushPreferencesRequest | null {
  return platformParseData<BotPushPreferencesRequest>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      requestId: isBotPushRequestId,
      registrationId: isRegistrationId,
      channelGeneration: positiveInt,
      nodeId: isBotNodeId,
      botId: isBotId,
      revision: positiveInt,
      kinds: checkArray<string>(checkBotPushKind, k => k, BOT_PUSH_KINDS.length),
    }),
  );
}

const checkBotPushSubscription: Check = v =>
  platformExact(v, {
    kind: checkBotPushKind,
    subscriptionId: isBotPushSubscriptionId,
  });

export function parseBotPushPreferencesResponse(value: unknown): BotPushPreferencesResponse | null {
  return platformParseData<BotPushPreferencesResponse>(value, v => {
    if (
      !platformExact(v, {
        schemaVersion: literal(1),
        revision: positiveInt,
        subscriptions: checkArray<BotPushSubscription>(
          checkBotPushSubscription,
          s => s.kind,
          BOT_PUSH_KINDS.length,
        ),
      })
    ) {
      return false;
    }
    const res = v as BotPushPreferencesResponse;
    return new Set(res.subscriptions.map(s => s.subscriptionId)).size === res.subscriptions.length;
  });
}

export function parseBotPushStatusRequest(value: unknown): BotPushStatusRequest | null {
  return platformParseData<BotPushStatusRequest>(value, v =>
    platformExact(v, {
      ...(isPlainRecord(v) && Object.hasOwn(v, "taskPush") ? { taskPush: literal(true) } : {}),
      schemaVersion: literal(1),
      registrationId: isRegistrationId,
      nodeId: isBotNodeId,
      botId: isBotId,
    }),
  );
}

export function parseBotPushStatusResponse(value: unknown): BotPushStatusResponse | null {
  return platformParseData<BotPushStatusResponse>(value, v => {
    const base = {
      schemaVersion: literal(1), nodeAvailable: checkBool,
      ...(isPlainRecord(v) && Object.hasOwn(v, "taskPush") ? { taskPush: literal(true) } : {}),
    };
    return platformExact(v, {
      ...base,
      channelGeneration: x => x === null,
      channelActive: literal(false),
      channelState: literal("missing"),
    }) ||
    platformExact(v, {
      ...base,
      channelGeneration: positiveInt,
      channelActive: literal(true),
      channelState: literal("active"),
    }) ||
    platformExact(v, {
      ...base,
      channelGeneration: positiveInt,
      channelActive: literal(false),
      channelState: oneOf(["retired", "invalid-token"]),
    });
  });
}

export function parseBotPushResolveRequest(value: unknown): BotPushResolveRequest | null {
  return platformParseData<BotPushResolveRequest>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      registrationId: isRegistrationId,
      deliveryId: isAnyBotPushDeliveryId,
    }),
  );
}

export function parseBotPushResolveResponse(value: unknown): BotPushResolveResponse | null {
  return platformParseData<BotPushResolveResponse>(value, v => {
    if (!isPlainRecord(v)) return false;
    if (v.targetKind === "bot") {
      const isConfirm = v.kind === "bot/confirm-request";
      return platformExact(v, {
        schemaVersion: literal(1),
        targetKind: literal("bot"),
        nodeId: isBotNodeId,
        botId: isBotId,
        threadId: isBotPushRef,
        kind: checkBotPushKind,
        ...(isConfirm ? { confirmId: isBotPushRef } : {}),
        eventId: isBotPushEventId,
        expiresAt: positiveInt,
      });
    }
    if (v.targetKind === "group") {
      const isConfirm = v.kind === "bot/group-confirm-request";
      if (isConfirm && v.shared === true) return false;
      return platformExact(v, {
        schemaVersion: literal(1),
        targetKind: literal("group"),
        nodeId: isBotNodeId,
        groupId: isBotGroupId,
        shared: checkBool,
        kind: isBotGroupPushKind,
        ...(isConfirm ? { confirmId: isBotPushRef } : {}),
        eventId: isBotGroupPushEventId,
        expiresAt: positiveInt,
      });
    }
    return false;
  });
}

export function parseBotPushProviderData(value: unknown): BotPushProviderData | null {
  return platformParseData<BotPushProviderData>(value, v =>
    platformExact(v, {
      v: literal("1"),
      deliveryId: isBotPushDeliveryId,
      subscriptionId: isBotPushSubscriptionId,
      eventId: isBotPushEventId,
      channelGeneration: checkDecimalPositive,
      expiresAt: checkDecimalPositive,
    }),
  );
}

export function parseBotGroupPushProviderData(value: unknown): BotPushProviderData | null {
  return platformParseData<BotPushProviderData>(value, v =>
    platformExact(v, {
      v: literal("1"),
      deliveryId: isBotGroupPushDeliveryId,
      subscriptionId: isBotGroupPushSubscriptionId,
      eventId: isBotGroupPushEventId,
      channelGeneration: checkDecimalPositive,
      expiresAt: checkDecimalPositive,
    }),
  );
}

const checkAccountIdList: Check = v => checkArray<string>(isAccountId, id => id, BOT_GROUP_PUSH_MAX_ACCOUNTS)(v);

export function parseBotGroupPushEventRequest(value: unknown): BotGroupPushEventRequest | null {
  return platformParseData<BotGroupPushEventRequest>(value, v => {
    if (!isPlainRecord(v)) return false;
    if (v.action === "revoke") {
      return platformExact(v, {
        schemaVersion: literal(1),
        action: literal("revoke"),
        requestId: isBotPushRequestId,
        eventId: isBotGroupPushEventId,
        expiresAt: positiveInt,
      });
    }
    if (v.action !== "publish") return false;
    const isConfirm = v.kind === "bot/group-confirm-request";
    if (isConfirm && v.groupKind === "shared") return false;
    const fields: Record<string, Check> = {
      schemaVersion: literal(1),
      action: literal("publish"),
      requestId: isBotPushRequestId,
      eventId: isBotGroupPushEventId,
      groupId: isBotGroupId,
      groupKind: oneOf(["personal", "shared"]),
      kind: isBotGroupPushKind,
      policyRevision: positiveInt,
      occurredAt: positiveInt,
      expiresAt: positiveInt,
      ...(Object.hasOwn(v, "senderAccountId") ? { senderAccountId: isAccountId } : {}),
      ...(Object.hasOwn(v, "mentionedAccountIds") ? { mentionedAccountIds: checkAccountIdList } : {}),
      ...(isConfirm ? { confirmId: isBotPushRef } : {}),
      ...(Object.hasOwn(v, "onlineAccountIds") ? { onlineAccountIds: checkAccountIdList } : {}),
    };
    if (!platformExact(v, fields)) return false;
    const req = v as unknown as BotGroupPushPublishRequest;
    return req.expiresAt > req.occurredAt && req.expiresAt - req.occurredAt <= BOT_PUSH_EVENT_LIFETIME_MS;
  });
}

export function parseBotGroupPushEventResponse(value: unknown): BotGroupPushEventResponse | null {
  return platformParseData<BotGroupPushEventResponse>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      eventId: isBotGroupPushEventId,
      state: literal("revoked"),
    }) ||
    platformExact(v, {
      schemaVersion: literal(1),
      eventId: isBotGroupPushEventId,
      state: literal("recorded"),
      queued: platformInteger,
      accepted: platformInteger,
      invalidated: platformInteger,
    }),
  );
}

export function parseBotGroupPushPreferencesRequest(value: unknown): BotGroupPushPreferencesRequest | null {
  return platformParseData<BotGroupPushPreferencesRequest>(value, v => {
    if (!platformExact(v, {
      schemaVersion: literal(1),
      requestId: isBotPushRequestId,
      registrationId: isRegistrationId,
      channelGeneration: positiveInt,
      nodeId: isBotNodeId,
      groupId: isBotGroupId,
      shared: checkBool,
      revision: positiveInt,
      kinds: checkArray<string>(isBotGroupPushKind, k => k, BOT_GROUP_PUSH_KINDS.length),
    })) return false;
    const req = v as BotGroupPushPreferencesRequest;
    return !(req.shared && req.kinds.includes("bot/group-confirm-request"));
  });
}

const checkBotGroupPushSubscription: Check = v =>
  platformExact(v, {
    kind: isBotGroupPushKind,
    subscriptionId: isBotGroupPushSubscriptionId,
  });

export function parseBotGroupPushPreferencesResponse(value: unknown): BotGroupPushPreferencesResponse | null {
  return platformParseData<BotGroupPushPreferencesResponse>(value, v => {
    if (!platformExact(v, {
      schemaVersion: literal(1),
      revision: positiveInt,
      subscriptions: checkArray<BotGroupPushSubscription>(
        checkBotGroupPushSubscription,
        s => s.kind,
        BOT_GROUP_PUSH_KINDS.length,
      ),
    })) return false;
    const res = v as BotGroupPushPreferencesResponse;
    return new Set(res.subscriptions.map(s => s.subscriptionId)).size === res.subscriptions.length;
  });
}

export function parseBotGroupPushStatusRequest(value: unknown): BotGroupPushStatusRequest | null {
  return platformParseData<BotGroupPushStatusRequest>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      registrationId: isRegistrationId,
      nodeId: isBotNodeId,
      groupId: isBotGroupId,
      shared: checkBool,
    }),
  );
}

export function parseBotGroupPushStatusResponse(value: unknown): BotGroupPushStatusResponse | null {
  return platformParseData<BotGroupPushStatusResponse>(value, v => {
    const base = { schemaVersion: literal(1), nodeAvailable: checkBool };
    return platformExact(v, {
      ...base,
      channelGeneration: x => x === null,
      channelActive: literal(false),
      channelState: literal("missing"),
    }) ||
    platformExact(v, {
      ...base,
      channelGeneration: positiveInt,
      channelActive: literal(true),
      channelState: literal("active"),
    }) ||
    platformExact(v, {
      ...base,
      channelGeneration: positiveInt,
      channelActive: literal(false),
      channelState: oneOf(["retired", "invalid-token"]),
    });
  });
}
