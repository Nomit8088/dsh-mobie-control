import { actionOf, bool, isSha256Hex, literal, positiveInt } from "./bot-fields.ts";
import { BOT_ERROR_DEFINITIONS, isBotId, type BotErrorCode } from "./bot-contracts.ts";
import { isBotMailAddress } from "./bot-mail.ts";
import { isBotMcpServerId } from "./bot-mcp.ts";
import { isBotPrivateOperationId } from "./bot-private.ts";
import { platformParseData } from "./platform-data.ts";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";
import { utf8 } from "./util.ts";

export const BOT_CAP_CONNECTOR_ACCESS = "bot/v1/connector-access" as const;
export const BOT_CAP_ACCOUNT_CONNECTORS = "bot/v1/account-connectors" as const;
export const BOT_CONNECTOR_ACCESS_DEFAULT_LIMIT = 20;
export const BOT_CONNECTOR_ACCESS_MAX_LIMIT = 50;
export const BOT_CONNECTOR_ACCESS_PAGE_BYTES = 224 * 1024;
export const BOT_CONNECTOR_MAX_ACTIONS = 32;
export const BOT_CONNECTOR_MAX_SELECTED_IDS = 100;
export const BOT_CONNECTOR_MAX_UPSTREAM_LABELS = 32;

export const BOT_CONNECTOR_APPS = ["google", "qq", "github", "feishu", "wecom", "mcp"] as const;
export type BotConnectorApp = (typeof BOT_CONNECTOR_APPS)[number];

export const BOT_CONNECTOR_CONNECTION_STATES = ["disconnected", "connected", "reauthorize"] as const;
export type BotConnectorConnectionState = (typeof BOT_CONNECTOR_CONNECTION_STATES)[number];

export const BOT_CONNECTOR_UPSTREAM_STATES = ["verified", "partial", "unknown"] as const;
export type BotConnectorUpstreamState = (typeof BOT_CONNECTOR_UPSTREAM_STATES)[number];

export const BOT_CONNECTOR_ACCESS_REASONS = [
  "ok",
  "disabled",
  "blocked",
  "unavailable",
  "reauthorize",
  "restricted",
] as const;
export type BotConnectorAccessReason = (typeof BOT_CONNECTOR_ACCESS_REASONS)[number];

export const BOT_CONNECTOR_BLOCKED_BY = ["app", "service", "both"] as const;
export type BotConnectorBlockedBy = (typeof BOT_CONNECTOR_BLOCKED_BY)[number];

export const BOT_CONNECTOR_OPERATION_STATES = [
  "needs_auth",
  "pending",
  "applied",
  "cancelled",
  "expired",
  "failed",
  "unknown",
] as const;
export type BotConnectorOperationState = (typeof BOT_CONNECTOR_OPERATION_STATES)[number];

export type BotConnectorResourceKind = "primary" | "account" | "selected";

export interface BotConnectorServiceSpec {
  readonly app: BotConnectorApp;
  readonly service: string;
  readonly readActions: readonly string[];
  readonly writeActions: readonly string[];
  readonly sensitiveActions: readonly string[];
  readonly allActions: readonly string[];
  readonly allowedResources: readonly BotConnectorResourceKind[];
  readonly defaultResource: BotConnectorResourceKind;
  readonly allowGroupRead: boolean;
  readonly allowScheduleRead: boolean;
}

function makeSpec(input: {
  app: BotConnectorApp;
  service: string;
  readActions: readonly string[];
  writeActions: readonly string[];
  sensitiveActions?: readonly string[];
  allowedResources: readonly BotConnectorResourceKind[];
  defaultResource: BotConnectorResourceKind;
  allowGroupRead: boolean;
  allowScheduleRead: boolean;
}): BotConnectorServiceSpec {
  const sensitiveActions = input.sensitiveActions ?? [];
  return {
    ...input,
    sensitiveActions,
    allActions: [...new Set([...input.readActions, ...input.writeActions, ...sensitiveActions])],
  };
}

export const BOT_CONNECTOR_SERVICE_CATALOG: readonly BotConnectorServiceSpec[] = [
  makeSpec({
    app: "google",
    service: "calendar",
    readActions: ["search", "read"],
    writeActions: ["create_event", "update_event"],
    sensitiveActions: ["delete_event"],
    allowedResources: ["primary"],
    defaultResource: "primary",
    allowGroupRead: true,
    allowScheduleRead: true,
  }),
  makeSpec({
    app: "google",
    service: "gmail",
    readActions: ["search", "read"],
    writeActions: ["create_draft"],
    sensitiveActions: ["send"],
    allowedResources: ["account"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: true,
  }),
  makeSpec({
    app: "google",
    service: "drive",
    readActions: ["search", "read"],
    // Drive REST API v3 lacks atomic If-Match / version locking on files.update; keep update_file disabled.
    writeActions: ["create_file"],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: true,
  }),
  makeSpec({
    app: "qq",
    service: "mail",
    readActions: ["list_folders", "list", "search", "read"],
    writeActions: ["create_draft", "mark_read", "mark_unread"],
    sensitiveActions: ["send", "delete"],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: true,
  }),
  makeSpec({
    app: "github",
    service: "github",
    readActions: ["list", "view"],
    writeActions: ["create_issue", "comment_issue", "create_pr", "comment_pr"],
    allowedResources: ["account", "selected"],
    defaultResource: "selected",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
  makeSpec({
    app: "feishu",
    service: "calendar",
    readActions: ["search", "read"],
    writeActions: ["create_event", "update_event"],
    allowedResources: ["account", "primary"],
    defaultResource: "primary",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
  makeSpec({
    app: "feishu",
    service: "drive",
    readActions: ["search", "read"],
    writeActions: [],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
  makeSpec({
    app: "feishu",
    service: "im",
    readActions: ["search", "read"],
    writeActions: [],
    sensitiveActions: ["send"],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
  makeSpec({
    app: "wecom",
    service: "doc",
    readActions: ["search", "read"],
    writeActions: [],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
  makeSpec({
    app: "wecom",
    service: "im",
    readActions: ["search", "read"],
    writeActions: [],
    sensitiveActions: ["send"],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
  makeSpec({
    app: "mcp",
    service: "mcp",
    readActions: ["read"],
    writeActions: ["write"],
    allowedResources: ["account", "selected"],
    defaultResource: "account",
    allowGroupRead: true,
    allowScheduleRead: false,
  }),
];

const SERVICE_SPEC_MAP = new Map<string, BotConnectorServiceSpec>(
  BOT_CONNECTOR_SERVICE_CATALOG.map(spec => [`${spec.app}:${spec.service}`, spec]),
);

export function getBotConnectorServiceSpec(app: BotConnectorApp, service: string): BotConnectorServiceSpec | undefined {
  return SERVICE_SPEC_MAP.get(`${app}:${service}`);
}

export function listBotConnectorServiceSpecs(app: BotConnectorApp): readonly BotConnectorServiceSpec[] {
  return BOT_CONNECTOR_SERVICE_CATALOG.filter(spec => spec.app === app);
}

export interface BotConnectorTarget {
  readonly app: BotConnectorApp;
  readonly instance: string;
}

export type BotConnectorResource =
  | { readonly kind: "primary" }
  | { readonly kind: "account" }
  | { readonly kind: "selected"; readonly ids: readonly string[] };

export interface BotConnectorPolicy {
  readonly service: string;
  readonly actions: readonly string[];
  readonly resource: BotConnectorResource;
  readonly groupRead: boolean;
  readonly scheduleRead: boolean;
}

export type BotConnectorChangeRequest =
  | { readonly kind: "service"; readonly policy: BotConnectorPolicy; readonly email?: string }
  | { readonly kind: "exception"; readonly service: string; readonly botId: string; readonly blocked: boolean }
  | { readonly kind: "disconnect" };

export type BotConnectorChangeSnapshot =
  | { readonly kind: "service"; readonly policy: BotConnectorPolicy }
  | { readonly kind: "exception"; readonly service: string; readonly botId: string; readonly blocked: boolean }
  | { readonly connected: boolean };

export interface BotConnectorUpstreamSummary {
  readonly state: BotConnectorUpstreamState;
  readonly labels: readonly string[];
}

export interface BotConnectorAccessRow {
  readonly target: BotConnectorTarget;
  readonly service: string;
  readonly connection: BotConnectorConnectionState;
  readonly revision: number;
  readonly upstream: BotConnectorUpstreamSummary;
  readonly policy: BotConnectorPolicy;
  readonly following: number;
  readonly excluded: number;
  readonly accountLabel?: string;
  readonly instanceLabel?: string;
  readonly botId?: string;
  readonly blocked?: boolean;
  readonly blockedBy?: BotConnectorBlockedBy;
  readonly effectiveActions?: readonly string[];
  readonly reason?: BotConnectorAccessReason;
}

export interface BotConnectorMemberRow {
  readonly botId: string;
  readonly displayName: string;
  readonly blocked: boolean;
  readonly blockedBy?: BotConnectorBlockedBy;
  readonly effectiveActions: readonly string[];
  readonly reason: BotConnectorAccessReason;
}

export interface BotConnectorAffectedSummary {
  readonly following: number;
  readonly excluded: number;
  readonly pendingCards: number;
  readonly knownSchedules: number;
  readonly morePossible: boolean;
}

export type BotConnectorAccessRequest =
  | { readonly schemaVersion: 1; readonly action: "list"; readonly view: "apps"; readonly cursor?: string; readonly limit?: number }
  | { readonly schemaVersion: 1; readonly action: "list"; readonly view: "bot"; readonly botId: string; readonly cursor?: string; readonly limit?: number }
  | {
      readonly schemaVersion: 1;
      readonly action: "list";
      readonly view: "members";
      readonly target: BotConnectorTarget;
      readonly service: string;
      readonly cursor?: string;
      readonly limit?: number;
    }
  | {
      readonly schemaVersion: 1;
      readonly action: "preview";
      readonly target: BotConnectorTarget;
      readonly expectedRevision: number;
      readonly change: BotConnectorChangeRequest;
    }
  | {
      readonly schemaVersion: 1;
      readonly action: "apply";
      readonly previewId: string;
      readonly expectedRevision: number;
      readonly operationId: string;
    }
  | { readonly schemaVersion: 1; readonly action: "status" | "cancel"; readonly operationId: string };

export interface BotConnectorOperationResult {
  readonly operationId: string;
  readonly state: BotConnectorOperationState;
  readonly revision?: number;
  readonly expiresAt?: number;
  readonly code?: BotErrorCode;
}

export type BotConnectorAccessResponse =
  | {
      readonly schemaVersion: 1;
      readonly action: "list";
      readonly snapshotRevision: string;
      readonly items: readonly BotConnectorAccessRow[] | readonly BotConnectorMemberRow[];
      readonly nextCursor?: string;
    }
  | {
      readonly schemaVersion: 1;
      readonly action: "preview";
      readonly previewId: string;
      readonly expiresAt: number;
      readonly revision: number;
      readonly before: BotConnectorChangeSnapshot;
      readonly after: BotConnectorChangeSnapshot;
      readonly affected: BotConnectorAffectedSummary;
      readonly upstreamAdded: readonly string[];
      readonly requiresAuth: boolean;
    }
  | ({ readonly schemaVersion: 1; readonly action: "apply" | "status" | "cancel" } & BotConnectorOperationResult);

export interface BotConnectorChangedFrame {
  readonly t: "bot/connector/changed";
  readonly schemaVersion: 1;
  readonly target: BotConnectorTarget;
  readonly revision: number;
}

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const optional = (x: object, name: string, check: (v: unknown) => boolean) => Object.hasOwn(x, name) ? { [name]: check } : {};
const nonNegInt = (v: unknown): v is number => typeof v === "number" && platformInteger(v) && v >= 0;
const limitOk = (v: unknown): v is number => positiveInt(v) && v <= BOT_CONNECTOR_ACCESS_MAX_LIMIT;

export function isBotConnectorApp(value: unknown): value is BotConnectorApp {
  return typeof value === "string" && (BOT_CONNECTOR_APPS as readonly string[]).includes(value);
}

export function isBotConnectorPreviewId(value: unknown): value is string {
  return isPlatformBase64url(value, 16);
}

export function isBotConnectorCursor(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}

const cleanText = (maxCodePoints: number) => (value: unknown): value is string =>
  typeof value === "string"
  && value.length > 0
  && value.trim() === value
  && [...value].length <= maxCodePoints
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);

const labelOk = cleanText(128);
const selectedIdOk = cleanText(256);
const displayNameOk = cleanText(128);

export function isBotConnectorTarget(value: unknown): value is BotConnectorTarget {
  if (!record(value)) return false;
  if (!platformExact(value, { app: isBotConnectorApp, instance: (v): v is string => typeof v === "string" })) return false;
  const target = value as unknown as BotConnectorTarget;
  return target.app === "mcp" ? isBotMcpServerId(target.instance) : target.instance === "default";
}

function isResourceForSpec(spec: BotConnectorServiceSpec, value: unknown): value is BotConnectorResource {
  if (!record(value) || typeof value.kind !== "string" || !spec.allowedResources.includes(value.kind as BotConnectorResourceKind)) {
    return false;
  }
  if (value.kind === "primary" || value.kind === "account") {
    return platformExact(value, { kind: literal(value.kind) });
  }
  if (value.kind === "selected") {
    return platformExact(value, {
      kind: literal("selected"),
      ids: (ids): ids is readonly string[] =>
        Array.isArray(ids)
        && ids.length >= 1
        && ids.length <= BOT_CONNECTOR_MAX_SELECTED_IDS
        && ids.every(selectedIdOk)
        && new Set(ids).size === ids.length,
    });
  }
  return false;
}

export function isBotConnectorPolicyForApp(app: BotConnectorApp, value: unknown): value is BotConnectorPolicy {
  if (!record(value) || typeof value.service !== "string") return false;
  const spec = getBotConnectorServiceSpec(app, value.service);
  if (!spec) return false;
  if (!platformExact(value, {
    service: literal(spec.service),
    actions: (items): items is readonly string[] =>
      Array.isArray(items)
      && items.length <= BOT_CONNECTOR_MAX_ACTIONS
      && items.every(item => typeof item === "string" && item.length >= 1 && item.length <= 64 && spec.allActions.includes(item))
      && new Set(items).size === items.length,
    resource: (res): res is BotConnectorResource => isResourceForSpec(spec, res),
    groupRead: bool,
    scheduleRead: bool,
  })) return false;
  const policy = value as unknown as BotConnectorPolicy;
  const hasRead = policy.actions.some(action => spec.readActions.includes(action));
  if (policy.actions.length === 0 && (policy.groupRead || policy.scheduleRead)) return false;
  if (!hasRead && (policy.groupRead || policy.scheduleRead)) return false;
  if (policy.groupRead && !spec.allowGroupRead) return false;
  if (policy.scheduleRead && !spec.allowScheduleRead) return false;
  return true;
}

function isPolicyAnyApp(value: unknown): value is BotConnectorPolicy {
  if (!record(value) || typeof value.service !== "string") return false;
  return BOT_CONNECTOR_APPS.some(app => isBotConnectorPolicyForApp(app, value));
}

function isChangeRequest(app: BotConnectorApp, value: unknown): value is BotConnectorChangeRequest {
  if (!record(value) || typeof value.kind !== "string") return false;
  switch (value.kind) {
    case "service":
      if (Object.hasOwn(value, "email") && app !== "qq") return false;
      return platformExact(value, {
        kind: literal("service"),
        policy: (p): p is BotConnectorPolicy => isBotConnectorPolicyForApp(app, p),
        ...optional(value, "email", isBotMailAddress),
      });
    case "exception":
      return platformExact(value, {
        kind: literal("exception"),
        service: (s): s is string => typeof s === "string" && (s === "*" || Boolean(getBotConnectorServiceSpec(app, s))),
        botId: isBotId,
        blocked: bool,
      });
    case "disconnect":
      return platformExact(value, { kind: literal("disconnect") });
    default:
      return false;
  }
}

function isChangeSnapshot(value: unknown): value is BotConnectorChangeSnapshot {
  if (!record(value)) return false;
  if (Object.hasOwn(value, "connected")) {
    return platformExact(value, { connected: bool });
  }
  if (value.kind === "service") {
    return platformExact(value, { kind: literal("service"), policy: isPolicyAnyApp });
  }
  if (value.kind === "exception") {
    return platformExact(value, {
      kind: literal("exception"),
      service: (s): s is string =>
        typeof s === "string" && (s === "*" || BOT_CONNECTOR_SERVICE_CATALOG.some(spec => spec.service === s)),
      botId: isBotId,
      blocked: bool,
    });
  }
  return false;
}

const isConnectionState = (v: unknown): v is BotConnectorConnectionState =>
  typeof v === "string" && (BOT_CONNECTOR_CONNECTION_STATES as readonly string[]).includes(v);
const isUpstreamState = (v: unknown): v is BotConnectorUpstreamState =>
  typeof v === "string" && (BOT_CONNECTOR_UPSTREAM_STATES as readonly string[]).includes(v);
const isReason = (v: unknown): v is BotConnectorAccessReason =>
  typeof v === "string" && (BOT_CONNECTOR_ACCESS_REASONS as readonly string[]).includes(v);
const isBlockedBy = (v: unknown): v is BotConnectorBlockedBy =>
  typeof v === "string" && (BOT_CONNECTOR_BLOCKED_BY as readonly string[]).includes(v);
const isOpState = (v: unknown): v is BotConnectorOperationState =>
  typeof v === "string" && (BOT_CONNECTOR_OPERATION_STATES as readonly string[]).includes(v);
const isErrorCode = (v: unknown): v is BotErrorCode =>
  typeof v === "string" && Object.hasOwn(BOT_ERROR_DEFINITIONS, v);

const isLabelList = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.length <= BOT_CONNECTOR_MAX_UPSTREAM_LABELS && v.every(labelOk) && new Set(v).size === v.length;

function isUpstreamSummary(value: unknown): value is BotConnectorUpstreamSummary {
  return platformExact(value, {
    state: isUpstreamState,
    labels: isLabelList,
  });
}

function isActionList(spec: BotConnectorServiceSpec, value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.length <= BOT_CONNECTOR_MAX_ACTIONS
    && value.every(item => typeof item === "string" && spec.allActions.includes(item))
    && new Set(value).size === value.length;
}

function isAccessRow(value: unknown): value is BotConnectorAccessRow {
  if (!record(value) || !isBotConnectorTarget(value.target) || typeof value.service !== "string") return false;
  const spec = getBotConnectorServiceSpec(value.target.app, value.service);
  if (!spec) return false;
  const hasBotView = Object.hasOwn(value, "botId");
  const blocked = value.blocked === true;
  if (!hasBotView && (Object.hasOwn(value, "blocked") || Object.hasOwn(value, "blockedBy")
    || Object.hasOwn(value, "effectiveActions") || Object.hasOwn(value, "reason"))) {
    return false;
  }
  if (hasBotView && !blocked && Object.hasOwn(value, "blockedBy")) return false;
  return platformExact(value, {
    target: isBotConnectorTarget,
    service: literal(spec.service),
    connection: isConnectionState,
    revision: positiveInt,
    upstream: isUpstreamSummary,
    policy: (p): p is BotConnectorPolicy => isBotConnectorPolicyForApp(spec.app, p) && p.service === spec.service,
    following: nonNegInt,
    excluded: nonNegInt,
    ...optional(value, "accountLabel", labelOk),
    ...optional(value, "instanceLabel", labelOk),
    ...(hasBotView ? {
      botId: isBotId,
      blocked: bool,
      ...(blocked ? { blockedBy: isBlockedBy } : {}),
      effectiveActions: (actions): actions is readonly string[] => isActionList(spec, actions),
      reason: isReason,
    } : {}),
  });
}

function isMemberRow(value: unknown): value is BotConnectorMemberRow {
  if (!record(value)) return false;
  const blocked = value.blocked === true;
  if (!blocked && Object.hasOwn(value, "blockedBy")) return false;
  return platformExact(value, {
    botId: isBotId,
    displayName: displayNameOk,
    blocked: bool,
    ...(blocked ? { blockedBy: isBlockedBy } : {}),
    effectiveActions: (items): items is readonly string[] =>
      Array.isArray(items)
      && items.length <= BOT_CONNECTOR_MAX_ACTIONS
      && items.every(item => typeof item === "string" && item.length >= 1 && item.length <= 64 && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(item))
      && new Set(items).size === items.length,
    reason: isReason,
  });
}

function isOperationPayload(action: "apply" | "status" | "cancel", value: unknown): boolean {
  if (!record(value) || !isOpState(value.state)) return false;
  const base = {
    schemaVersion: literal(1),
    action: literal(action),
    operationId: isBotPrivateOperationId,
    state: isOpState,
  };
  switch (value.state) {
    case "applied":
      return platformExact(value, { ...base, revision: positiveInt });
    case "needs_auth":
      return platformExact(value, { ...base, expiresAt: positiveInt });
    case "pending":
      return platformExact(value, { ...base, ...optional(value, "expiresAt", positiveInt) });
    case "failed":
    case "cancelled":
    case "expired":
    case "unknown":
      return platformExact(value, { ...base, ...optional(value, "code", isErrorCode) });
  }
}

export function parseBotConnectorAccessRequest(raw: unknown): BotConnectorAccessRequest | null {
  return platformParseData(raw, value => {
    if (!record(value) || value.schemaVersion !== 1) return false;
    const action = actionOf(value);
    switch (action) {
      case "list": {
        if (value.view === "apps") {
          return platformExact(value, {
            schemaVersion: literal(1),
            action: literal("list"),
            view: literal("apps"),
            ...optional(value, "cursor", isBotConnectorCursor),
            ...optional(value, "limit", limitOk),
          });
        }
        if (value.view === "bot") {
          return platformExact(value, {
            schemaVersion: literal(1),
            action: literal("list"),
            view: literal("bot"),
            botId: isBotId,
            ...optional(value, "cursor", isBotConnectorCursor),
            ...optional(value, "limit", limitOk),
          });
        }
        if (value.view === "members") {
          if (!isBotConnectorTarget(value.target)) return false;
          const target = value.target;
          return platformExact(value, {
            schemaVersion: literal(1),
            action: literal("list"),
            view: literal("members"),
            target: isBotConnectorTarget,
            service: (s): s is string => typeof s === "string" && Boolean(getBotConnectorServiceSpec(target.app, s)),
            ...optional(value, "cursor", isBotConnectorCursor),
            ...optional(value, "limit", limitOk),
          });
        }
        return false;
      }
      case "preview": {
        if (!isBotConnectorTarget(value.target)) return false;
        const target = value.target;
        return platformExact(value, {
          schemaVersion: literal(1),
          action: literal("preview"),
          target: isBotConnectorTarget,
          expectedRevision: positiveInt,
          change: (c): c is BotConnectorChangeRequest => isChangeRequest(target.app, c),
        });
      }
      case "apply":
        return platformExact(value, {
          schemaVersion: literal(1),
          action: literal("apply"),
          previewId: isBotConnectorPreviewId,
          expectedRevision: positiveInt,
          operationId: isBotPrivateOperationId,
        });
      case "status":
      case "cancel":
        return platformExact(value, {
          schemaVersion: literal(1),
          action: literal(action),
          operationId: isBotPrivateOperationId,
        });
      default:
        return false;
    }
  });
}

export function parseBotConnectorAccessResponse(raw: unknown): BotConnectorAccessResponse | null {
  return platformParseData(raw, value => {
    if (!record(value) || value.schemaVersion !== 1) return false;
    if (utf8(JSON.stringify(value)).length > BOT_CONNECTOR_ACCESS_PAGE_BYTES) return false;
    const action = actionOf(value);
    switch (action) {
      case "list": {
        if (!platformExact(value, {
          schemaVersion: literal(1),
          action: literal("list"),
          snapshotRevision: isSha256Hex,
          items: (items): items is readonly unknown[] =>
            Array.isArray(items) && items.length <= BOT_CONNECTOR_ACCESS_MAX_LIMIT
            && (items.every(isAccessRow) || items.every(isMemberRow)),
          ...optional(value, "nextCursor", isBotConnectorCursor),
        })) return false;
        const items = value.items as readonly Record<string, unknown>[];
        if (items.length > 0 && Object.hasOwn(items[0]!, "target")) {
          const botView = Object.hasOwn(items[0]!, "botId");
          const seen = new Set<string>();
          for (const item of items) {
            if (Object.hasOwn(item, "botId") !== botView) return false;
            const target = item.target as BotConnectorTarget;
            const key = `${target.app}:${target.instance}:${String(item.service)}:${botView ? String(item.botId) : ""}`;
            if (seen.has(key)) return false;
            seen.add(key);
          }
        } else {
          const seen = new Set<string>();
          for (const item of items) {
            const botId = String(item.botId);
            if (seen.has(botId)) return false;
            seen.add(botId);
          }
        }
        return true;
      }
      case "preview": {
        if (!platformExact(value, {
          schemaVersion: literal(1),
          action: literal("preview"),
          previewId: isBotConnectorPreviewId,
          expiresAt: positiveInt,
          revision: positiveInt,
          before: isChangeSnapshot,
          after: isChangeSnapshot,
          affected: (aff): aff is BotConnectorAffectedSummary => platformExact(aff, {
            following: nonNegInt,
            excluded: nonNegInt,
            pendingCards: nonNegInt,
            knownSchedules: nonNegInt,
            morePossible: bool,
          }),
          upstreamAdded: isLabelList,
          requiresAuth: bool,
        })) return false;
        const before = value.before as Record<string, unknown>;
        const after = value.after as Record<string, unknown>;
        return Object.hasOwn(before, "connected") === Object.hasOwn(after, "connected")
          && before.kind === after.kind;
      }
      case "apply":
      case "status":
      case "cancel":
        return isOperationPayload(action, value);
      default:
        return false;
    }
  });
}

export function isBotConnectorChangedFrame(value: unknown): value is BotConnectorChangedFrame {
  return platformExact(value, {
    t: literal("bot/connector/changed"),
    schemaVersion: literal(1),
    target: isBotConnectorTarget,
    revision: positiveInt,
  });
}
