/**
 * Gateway unified lightweight App event stream contract (`app-events/v1`, CET-20 D5/D6).
 *
 * Security invariants:
 *  - Zero content: frames carry ONLY opaque event IDs, domain/kind enums, timestamps,
 *    sequence numbers, and desensitized target coordinates. Never message bodies, group
 *    titles, Bot names, host names, or credentials.
 *  - No URL query token: `/api/v1/app/events` is strictly query-free. Authentication
 *    happens in the first `event/auth` frame using the existing platform login token
 *    plus a single-use `app-proof` signed by the installed device Ed25519 key.
 *  - Strict closed schemas via `platformExact` reject unknown fields on every frame.
 */
import { isBotId, isRegistrationId } from "./bot-contracts.ts";
import { isBotGroupId } from "./bot-group-base.ts";
import {
  BOT_PUSH_KINDS,
  isBotGroupPushEventId,
  isBotGroupPushKind,
  isBotPushEventId,
  type BotGroupPushKind,
  type BotPushKind,
} from "./bot-push.ts";
import { platformParseData } from "./platform-data.ts";
import {
  isBotNodeId,
  isPlatformBase64url,
  parsePlatformSigned,
  platformExact,
  platformInteger,
  type PlatformSigned,
} from "./platform.ts";
import {
  APP_EVENTS_CAPABILITY,
  APP_EVENTS_CAPABILITY_HEADER,
  PUSH_KINDS,
  isPushEventId,
  type PushKind,
} from "./push.ts";

export { APP_EVENTS_CAPABILITY, APP_EVENTS_CAPABILITY_HEADER };

export const APP_EVENT_STREAM_PATH = "/api/v1/app/events" as const;
export const APP_EVENT_STREAM_PROTOCOL = "cetus.app-events.v1" as const;
export const APP_EVENT_STREAM_HELLO = Object.freeze({ protocol: APP_EVENT_STREAM_PROTOCOL });

export const APP_EVENT_STREAM_MAX_BYTES = 32_768 as const;
export const APP_EVENT_STREAM_HEARTBEAT_MS = 30_000 as const;
export const APP_EVENT_STREAM_TIMEOUT_MS = 75_000 as const;
export const APP_EVENT_STREAM_AUTH_TIMEOUT_MS = 10_000 as const;
export const APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT = 500 as const;
export const APP_EVENT_STREAM_RETENTION_MS = 15 * 60_000;
export const APP_EVENT_STREAM_MAX_LIFETIME_MS = 30 * 60_000;

export const APP_EVENT_STREAM_CLOSE_CODES = Object.freeze({
  PROTOCOL_ERROR: 4400,
  AUTH_FAILED: 4401,
  REVOKED: 4403,
  TIMEOUT: 4408,
  LIMIT_EXCEEDED: 4429,
} as const);

export type AppEventClientState = "foreground" | "background";
export type AppEventDomain = "dsh" | "bot" | "bot-group";
export type AppEventKind = PushKind | BotPushKind | BotGroupPushKind;

export interface AppEventDshTarget {
  readonly hostId: string;
  readonly sessionId: string;
  readonly pendingId?: string;
}

export interface AppEventBotTarget {
  readonly nodeId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly confirmId?: string;
}

export interface AppEventBotGroupTarget {
  readonly nodeId: string;
  readonly groupId: string;
  readonly shared: boolean;
  readonly confirmId?: string;
  readonly mentioned?: boolean;
}

export type AppEventTarget = AppEventDshTarget | AppEventBotTarget | AppEventBotGroupTarget;

export interface AppEventAuthFrame {
  readonly t: "event/auth";
  readonly schemaVersion: 1;
  readonly deviceId: string;
  readonly registrationId: string;
  readonly loginToken: string;
  readonly proof: PlatformSigned<"app-proof">;
  readonly privateApproval?: true;
  readonly afterSeq?: number;
  readonly clientState?: AppEventClientState;
}

export interface AppEventStateFrame {
  readonly t: "event/state";
  readonly clientState: AppEventClientState;
}

export interface AppEventPongFrame {
  readonly t: "event/pong";
  readonly at: number;
}

export type AppEventClientFrame = AppEventAuthFrame | AppEventStateFrame | AppEventPongFrame;

export interface AppEventReadyFrame {
  readonly t: "event/ready";
  readonly serverTime: number;
  readonly latestSeq: number;
  readonly truncated: boolean;
  readonly heartbeatMs: number;
}

export type AppEventSignalFrame = {
  readonly t: "event/signal";
  readonly seq: number;
  readonly eventId: string;
  readonly urgent: boolean;
  readonly occurredAt: number;
  readonly expiresAt: number;
  readonly replay?: boolean;
} & (
  | {
      readonly domain: "dsh";
      readonly kind: PushKind;
      readonly target: AppEventDshTarget;
    }
  | {
      readonly domain: "bot";
      readonly kind: BotPushKind;
      readonly target: AppEventBotTarget;
    }
  | {
      readonly domain: "bot-group";
      readonly kind: BotGroupPushKind;
      readonly target: AppEventBotGroupTarget;
    }
);

export interface AppEventReplayEndFrame {
  readonly t: "event/replay-end";
  readonly latestSeq: number;
  readonly replayedCount: number;
}

export interface AppEventRevokedFrame {
  readonly t: "event/revoked";
  readonly seq: number;
  readonly eventId: string;
  readonly domain: AppEventDomain;
  readonly targetKey: string;
  readonly revokedAt: number;
}

export interface AppEventPingFrame {
  readonly t: "event/ping";
  readonly at: number;
}

export interface AppEventErrorFrame {
  readonly t: "event/error";
  readonly code: string;
}

export type AppEventServerFrame =
  | AppEventReadyFrame
  | AppEventSignalFrame
  | AppEventReplayEndFrame
  | AppEventRevokedFrame
  | AppEventPingFrame
  | AppEventErrorFrame;

const CONTROL_OR_SURROGATE_RE = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
const HOST_ID_RE = /^h_[0-9a-f]{32}$/;
const DEVICE_ID_RE = /^d_[0-9a-f]{32}$/;
const ERROR_CODE_RE = /^[a-z0-9][a-z0-9/_-]{0,63}$/;

const isPositiveInt = (v: unknown): v is number => platformInteger(v) && (v as number) > 0;
const isNonNegInt = (v: unknown): v is number => platformInteger(v);
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const isLiteral = (expected: unknown) => (v: unknown): boolean => v === expected;
const isClientState = (v: unknown): v is AppEventClientState => v === "foreground" || v === "background";
const isDomain = (v: unknown): v is AppEventDomain => v === "dsh" || v === "bot" || v === "bot-group";
const isHostId = (v: unknown): v is string => typeof v === "string" && HOST_ID_RE.test(v);
const isDeviceId = (v: unknown): v is string => typeof v === "string" && DEVICE_ID_RE.test(v);
const isLoginToken = (v: unknown): v is string => isPlatformBase64url(v, 32);
const isErrorCode = (v: unknown): v is string => typeof v === "string" && ERROR_CODE_RE.test(v);
const isPushKind = (v: unknown): v is PushKind => (PUSH_KINDS as readonly unknown[]).includes(v);
const isBotPushKindLocal = (v: unknown): v is BotPushKind => (BOT_PUSH_KINDS as readonly unknown[]).includes(v);
const isSafeRef = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= 256 &&
  v === v.trim() &&
  !CONTROL_OR_SURROGATE_RE.test(v);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function isAppEventUrgentKind(kind: AppEventKind): boolean {
  return (
    kind === "approval/request" ||
    kind === "question/request" ||
    kind === "bot/confirm-request" ||
    kind === "bot/task-attention" ||
    kind === "bot/group-mention" ||
    kind === "bot/group-confirm-request"
  );
}

export function isValidAppEventTargetKey(domain: AppEventDomain, targetKey: unknown): targetKey is string {
  if (typeof targetKey !== "string" || targetKey.length === 0 || targetKey.length > 256 || CONTROL_OR_SURROGATE_RE.test(targetKey)) {
    return false;
  }
  if (domain === "dsh") {
    return targetKey.startsWith("host:") && isHostId(targetKey.slice(5));
  }
  if (domain === "bot") {
    const parts = targetKey.split(":");
    return parts.length === 3 && parts[0] === "bot" && isBotNodeId(parts[1]) && isBotId(parts[2]);
  }
  const parts = targetKey.split(":");
  return (
    parts.length === 3 &&
    (parts[0] === "group" || parts[0] === "shared") &&
    isBotNodeId(parts[1]) &&
    isBotGroupId(parts[2])
  );
}

export function appEventTargetKey(domain: AppEventDomain, target: AppEventTarget): string {
  if (domain === "dsh") {
    return `host:${(target as AppEventDshTarget).hostId}`;
  }
  if (domain === "bot") {
    const bot = target as AppEventBotTarget;
    return `bot:${bot.nodeId}:${bot.botId}`;
  }
  const group = target as AppEventBotGroupTarget;
  return `${group.shared ? "shared" : "group"}:${group.nodeId}:${group.groupId}`;
}

function isEventIdForDomain(domain: AppEventDomain, eventId: unknown): eventId is string {
  if (domain === "dsh") return isPushEventId(eventId);
  if (domain === "bot") return isBotPushEventId(eventId);
  return isBotGroupPushEventId(eventId);
}

function checkTargetForDomainKind(domain: AppEventDomain, kind: string, target: unknown): boolean {
  if (!isPlainObject(target)) return false;
  if (domain === "dsh") {
    if (!isPushKind(kind)) return false;
    if (kind === "session/turn-ended") {
      return platformExact(target, { hostId: isHostId, sessionId: isSafeRef });
    }
    return platformExact(target, { hostId: isHostId, sessionId: isSafeRef, pendingId: isSafeRef });
  }
  if (domain === "bot") {
    if (!isBotPushKindLocal(kind)) return false;
    if (kind === "bot/confirm-request") {
      return platformExact(target, { nodeId: isBotNodeId, botId: isBotId, threadId: isSafeRef, confirmId: isSafeRef });
    }
    return platformExact(target, { nodeId: isBotNodeId, botId: isBotId, threadId: isSafeRef });
  }
  if (!isBotGroupPushKind(kind)) return false;
  if (kind === "bot/group-confirm-request") {
    return platformExact(target, {
      nodeId: isBotNodeId,
      groupId: isBotGroupId,
      shared: isLiteral(false),
      confirmId: isSafeRef,
      ...(Object.hasOwn(target, "mentioned") ? { mentioned: isBoolean } : {}),
    });
  }
  return platformExact(target, {
    nodeId: isBotNodeId,
    groupId: isBotGroupId,
    shared: isBoolean,
    ...(Object.hasOwn(target, "mentioned") ? { mentioned: isBoolean } : {}),
  });
}

export function parseAppEventTarget(
  domain: AppEventDomain,
  kind: AppEventKind,
  value: unknown,
): AppEventTarget | null {
  return platformParseData<AppEventTarget>(value, v => checkTargetForDomainKind(domain, kind, v));
}

export function parseAppEventClientFrame(value: unknown): AppEventClientFrame | null {
  return platformParseData<AppEventClientFrame>(value, v => {
    if (!isPlainObject(v)) return false;
    if (v.t === "event/auth") {
      const fields: Record<string, (x: unknown) => boolean> = {
        t: isLiteral("event/auth"),
        schemaVersion: isLiteral(1),
        deviceId: isDeviceId,
        registrationId: isRegistrationId,
        loginToken: isLoginToken,
        proof: x => parsePlatformSigned(x)?.purpose === "app-proof",
        ...(Object.hasOwn(v, "privateApproval") ? { privateApproval: (x: unknown) => x === true } : {}),
        ...(Object.hasOwn(v, "afterSeq") ? { afterSeq: isNonNegInt } : {}),
        ...(Object.hasOwn(v, "clientState") ? { clientState: isClientState } : {}),
      };
      return platformExact(v, fields);
    }
    if (v.t === "event/state") {
      return platformExact(v, { t: isLiteral("event/state"), clientState: isClientState });
    }
    if (v.t === "event/pong") {
      return platformExact(v, { t: isLiteral("event/pong"), at: isPositiveInt });
    }
    return false;
  });
}

export function parseAppEventServerFrame(value: unknown): AppEventServerFrame | null {
  return platformParseData<AppEventServerFrame>(value, v => {
    if (!isPlainObject(v)) return false;
    switch (v.t) {
      case "event/ready":
        return platformExact(v, {
          t: isLiteral("event/ready"),
          serverTime: isPositiveInt,
          latestSeq: isNonNegInt,
          truncated: isBoolean,
          heartbeatMs: isPositiveInt,
        });
      case "event/signal": {
        if (!isDomain(v.domain) || typeof v.kind !== "string") return false;
        const fields: Record<string, (x: unknown) => boolean> = {
          t: isLiteral("event/signal"),
          seq: isPositiveInt,
          eventId: x => isEventIdForDomain(v.domain as AppEventDomain, x),
          domain: isLiteral(v.domain),
          kind: isLiteral(v.kind),
          urgent: isBoolean,
          occurredAt: isPositiveInt,
          expiresAt: isPositiveInt,
          target: x => checkTargetForDomainKind(v.domain as AppEventDomain, v.kind as string, x),
          ...(Object.hasOwn(v, "replay") ? { replay: isBoolean } : {}),
        };
        if (!platformExact(v, fields)) return false;
        return (v.expiresAt as number) > (v.occurredAt as number);
      }
      case "event/replay-end":
        return platformExact(v, {
          t: isLiteral("event/replay-end"),
          latestSeq: isNonNegInt,
          replayedCount: isNonNegInt,
        });
      case "event/revoked":
        return (
          isDomain(v.domain) &&
          platformExact(v, {
            t: isLiteral("event/revoked"),
            seq: isPositiveInt,
            eventId: x => isEventIdForDomain(v.domain as AppEventDomain, x),
            domain: isLiteral(v.domain),
            targetKey: x => isValidAppEventTargetKey(v.domain as AppEventDomain, x),
            revokedAt: isPositiveInt,
          })
        );
      case "event/ping":
        return platformExact(v, { t: isLiteral("event/ping"), at: isPositiveInt });
      case "event/error":
        return platformExact(v, { t: isLiteral("event/error"), code: isErrorCode });
      default:
        return false;
    }
  });
}
