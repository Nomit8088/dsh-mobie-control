import { BOT_MEMORY_CATEGORIES, type BotMemoryCategory } from "./bot-memory.ts";
import { platformParseData } from "./platform-data.ts";

/**
 * P7 spaces (design 09): topic routing, owner labels, confirmed cross-space transfer and owner
 * memory management. Optional capability: when a node does not advertise it the App keeps the
 * legacy single-scope behaviour and never sends these methods.
 *
 * The node offers `bot/v1/spaces` only when its configuration enables spaces and the signed policy
 * of the account carries a `spaces` section; the accepted context then carries `spaces: true`.
 * Wire errors reuse existing codes: `permission/denied` (message `scope/denied`) for every scope,
 * egress, ownership, digest, expiry or replay refusal, `capability/unavailable` when the session
 * did not negotiate the capability, and `protocol/args-invalid` for frames the parsers reject.
 */
export const BOT_CAP_SPACES = "bot/v1/spaces" as const;

export const BOT_SPACE_RPC_METHODS = [
  "bot/space/list",
  "bot/space/configure",
  "bot/space/resolve",
  "bot/space/transfer/prepare",
  "bot/space/transfer/confirm",
  "bot/space/memory/classify",
  "bot/space/memory/list",
  "bot/space/memory/undo",
  "bot/space/memory/delete",
] as const;
export type BotSpaceRpcMethod = (typeof BOT_SPACE_RPC_METHODS)[number];

export function isBotSpaceRpcMethod(method: unknown): method is BotSpaceRpcMethod {
  return typeof method === "string" && (BOT_SPACE_RPC_METHODS as readonly string[]).includes(method);
}

export const BOT_SPACE_KINDS = ["personal", "technical", "business"] as const;
export type BotSpaceKind = (typeof BOT_SPACE_KINDS)[number];
export const BOT_SPACE_RESOLVE_MODES = ["primary", "temporary", "choose", "unassigned", "legacy"] as const;
export type BotSpaceResolveMode = (typeof BOT_SPACE_RESOLVE_MODES)[number];
export const BOT_SPACE_TRANSFER_DECISIONS = ["approve", "reject", "cancel"] as const;
export type BotSpaceTransferDecision = (typeof BOT_SPACE_TRANSFER_DECISIONS)[number];
/**
 * `pending` until the owner decides. `approved` carries a single-use `approvedRef`; `written` and
 * `unknown` are the writer's outcomes (unknown is never offered again). `rejected`, `cancelled`,
 * `expired` and `invalidated` (digest, target or revision changed) never yield a usable reference.
 */
export const BOT_SPACE_TRANSFER_STATES = [
  "pending", "approved", "rejected", "cancelled", "expired", "invalidated", "written", "unknown",
] as const;
export type BotSpaceTransferState = (typeof BOT_SPACE_TRANSFER_STATES)[number];
export const BOT_SPACE_MEMORY_LEVELS = ["global", "space"] as const;
export type BotSpaceMemoryLevel = (typeof BOT_SPACE_MEMORY_LEVELS)[number];

export const BOT_SPACE_ID_MAX = 256;
export const BOT_SPACE_MAX_ITEMS = 64;
export const BOT_SPACE_LABEL_MAX = 80;
export const BOT_SPACE_TRANSFER_MAX_REFS = 16;
export const BOT_SPACE_TRANSFER_EXCERPT_MAX = 4096;
export const BOT_SPACE_TRANSFER_TITLE_MAX = 120;
/** Upper bound of the UTF-8 bytes (title + text) a transfer may move. */
export const BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES = 16 * 1024;
/** Matches the node-side batch limit of the memory migration. */
export const BOT_SPACE_CLASSIFY_MAX_IDS = 100;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BotSpaceItem {
  readonly spaceId: string;
  readonly kind: BotSpaceKind;
  /** Policy revision of the space (limits, bindings, grant). */
  readonly revision: number;
  readonly egress: boolean;
  /** Owner alias; absent when never set. */
  readonly label?: string;
  /** Revision of the owner alias, `0` when never set. */
  readonly labelRevision: number;
}

export interface BotSpaceListArgs { readonly threadId: string }
export interface BotSpaceListResponse { readonly items: readonly BotSpaceItem[] }

/** Label/alias only: kind, bindings, egress and enablement come from the trusted policy and cannot be widened here. */
export interface BotSpaceConfigureArgs {
  readonly threadId: string;
  readonly spaceId: string;
  readonly label: string;
  /** Current label revision (`0` when never set). */
  readonly expectedRevision: number;
}
export interface BotSpaceConfigureResponse { readonly spaceId: string; readonly revision: number }

export interface BotSpaceResolveArgs {
  readonly threadId: string;
  /** The user's own message that this turn answers. */
  readonly messageId: string;
  /** A space the user explicitly addressed in that message. Never model output. */
  readonly explicitTarget?: string;
}
export interface BotSpaceChoice { readonly spaceId: string; readonly kind: BotSpaceKind; readonly label?: string }
export interface BotSpaceResolveResponse {
  readonly mode: BotSpaceResolveMode;
  /** Present exactly for `primary` and `temporary`. */
  readonly spaceId?: string;
  /** Present exactly for `primary` (the topic) and `temporary` (an independent `ctx_…`). */
  readonly contextId?: string;
  /** Present exactly for `choose`. */
  readonly choices?: readonly BotSpaceChoice[];
}

export interface BotSpaceSourceRef {
  readonly messageId: string;
  /** User-selected fragment; must be an exact substring of that message. */
  readonly excerpt?: string;
}
export interface BotSpaceTargetRef {
  readonly libraryId: string;
  /** Root page of the target library the new page is created under. */
  readonly rootRef: string;
}
export interface BotSpaceTransferPrepareArgs {
  readonly threadId: string;
  readonly sourceRefs: readonly BotSpaceSourceRef[];
  readonly toSpaceId: string;
  readonly targetRef: BotSpaceTargetRef;
  readonly title?: string;
}
export interface BotSpaceTransferPreview {
  readonly fromSpaceId: string;
  readonly toSpaceId: string;
  readonly targetRef: BotSpaceTargetRef;
  readonly title: string;
  /** Exactly the text a confirmed write sends; nothing else leaves the source space. */
  readonly text: string;
  /** UTF-8 bytes of title + text. */
  readonly bytes: number;
}
export interface BotSpaceTransferPrepareResponse {
  readonly transferId: string;
  readonly preview: BotSpaceTransferPreview;
  /** Lower-case hex sha256 binding preview bytes, spaces, target and all authorizing revisions. */
  readonly digest: string;
  readonly expiresAt: number;
}

export interface BotSpaceTransferConfirmArgs {
  readonly threadId: string;
  readonly transferId: string;
  readonly digest: string;
  readonly decision: BotSpaceTransferDecision;
}
export interface BotSpaceTransferConfirmResponse {
  readonly state: BotSpaceTransferState;
  /** Present exactly when `state` is `approved`. */
  readonly approvedRef?: string;
}

export interface BotSpaceMemoryClassifyArgs {
  readonly threadId: string;
  /** Idempotency key of one owner batch. */
  readonly batchId: string;
  readonly memoryIds: readonly string[];
  readonly targetLevel: BotSpaceMemoryLevel;
  /** Required for `space`, forbidden for `global`. */
  readonly spaceId?: string;
  /** Owner evidence (the user message or owner action) required for `global`; forbidden for `space`. */
  readonly explicitSourceId?: string;
}
export interface BotSpaceMemoryClassifyResponse { readonly revision: number; readonly changed: number }

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Check = (value: unknown) => boolean;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Exact keys: all of `required`, any of `optional`, nothing else. */
function exact(value: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}): boolean {
  if (!record(value)) return false;
  for (const key of Object.keys(required)) if (!Object.hasOwn(value, key)) return false;
  return Object.keys(value).every(key => {
    const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : undefined;
    return check !== undefined && check(value[key]);
  });
}

export function isBotSpaceId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= BOT_SPACE_ID_MAX && /^[\w.:@+-]+$/.test(value);
}
const threadId: Check = v => isBotSpaceId(v) && !(v as string).startsWith("group:");
const revision: Check = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const positive: Check = v => revision(v) && (v as number) >= 1;
const bool: Check = v => typeof v === "boolean";
const oneOf = (list: readonly string[]): Check => v => typeof v === "string" && list.includes(v);
const sha256Hex: Check = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const line = (max: number): Check => v =>
  typeof v === "string" && v.length >= 1 && v.length <= max && v.trim() === v && !/[\p{Cc}\p{Cs}]/u.test(v);
/** Multi-line text: tabs and newlines allowed, other controls and lone surrogates rejected. */
const body = (max: number, min = 1): Check => v =>
  typeof v === "string" && v.length >= min && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v);
const uniqueList = (item: Check, max: number, key?: (v: unknown) => unknown): Check => v =>
  Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(item)
  && new Set(key ? v.map(key) : v).size === v.length;

const labelCheck = line(BOT_SPACE_LABEL_MAX);
export function isBotSpaceLabel(value: unknown): value is string {
  return labelCheck(value);
}

const kind = oneOf(BOT_SPACE_KINDS);
const item: Check = v => exact(v, {
  spaceId: isBotSpaceId, kind, revision: positive, egress: bool, labelRevision: revision,
}, { label: isBotSpaceLabel }) && ((v as BotSpaceItem).label === undefined) === ((v as BotSpaceItem).labelRevision === 0);
const choice: Check = v => exact(v, { spaceId: isBotSpaceId, kind }, { label: isBotSpaceLabel });
const sourceRef: Check = v => exact(v, { messageId: isBotSpaceId }, { excerpt: body(BOT_SPACE_TRANSFER_EXCERPT_MAX) });
const targetRef: Check = v => exact(v, { libraryId: isBotSpaceId, rootRef: isBotSpaceId });
const byId = (v: unknown) => (record(v) ? v.messageId : v);

function parse<T>(value: unknown, check: Check): T | null {
  return platformParseData<T>(value, check);
}

export function parseBotSpaceListArgs(value: unknown): BotSpaceListArgs | null {
  return parse(value, v => exact(v, { threadId }));
}

export function parseBotSpaceListResponse(value: unknown): BotSpaceListResponse | null {
  return parse(value, v => exact(v, {
    items: list => Array.isArray(list) && list.length <= BOT_SPACE_MAX_ITEMS && list.every(item)
      && new Set(list.map(entry => (entry as BotSpaceItem).spaceId)).size === list.length,
  }));
}

export function parseBotSpaceConfigureArgs(value: unknown): BotSpaceConfigureArgs | null {
  return parse(value, v => exact(v, { threadId, spaceId: isBotSpaceId, label: isBotSpaceLabel, expectedRevision: revision }));
}

export function parseBotSpaceConfigureResponse(value: unknown): BotSpaceConfigureResponse | null {
  return parse(value, v => exact(v, { spaceId: isBotSpaceId, revision: positive }));
}

export function parseBotSpaceResolveArgs(value: unknown): BotSpaceResolveArgs | null {
  return parse(value, v => exact(v, { threadId, messageId: isBotSpaceId }, { explicitTarget: isBotSpaceId }));
}

export function parseBotSpaceResolveResponse(value: unknown): BotSpaceResolveResponse | null {
  return parse(value, v => {
    if (!exact(v, { mode: oneOf(BOT_SPACE_RESOLVE_MODES) }, {
      spaceId: isBotSpaceId,
      contextId: isBotSpaceId,
      choices: uniqueList(choice, BOT_SPACE_MAX_ITEMS, c => (record(c) ? c.spaceId : c)),
    })) return false;
    const r = v as BotSpaceResolveResponse;
    const routed = r.mode === "primary" || r.mode === "temporary";
    return (r.spaceId !== undefined) === routed && (r.contextId !== undefined) === routed
      && (r.choices !== undefined) === (r.mode === "choose");
  });
}

export function parseBotSpaceTransferPrepareArgs(value: unknown): BotSpaceTransferPrepareArgs | null {
  return parse(value, v => exact(v, {
    threadId,
    sourceRefs: uniqueList(sourceRef, BOT_SPACE_TRANSFER_MAX_REFS, byId),
    toSpaceId: isBotSpaceId,
    targetRef,
  }, { title: line(BOT_SPACE_TRANSFER_TITLE_MAX) }));
}

export function parseBotSpaceTransferPrepareResponse(value: unknown): BotSpaceTransferPrepareResponse | null {
  return parse(value, v => exact(v, {
    transferId: isBotSpaceId,
    preview: p => exact(p, {
      fromSpaceId: isBotSpaceId,
      toSpaceId: isBotSpaceId,
      targetRef,
      title: line(BOT_SPACE_TRANSFER_TITLE_MAX),
      text: body(BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES),
      bytes: v2 => positive(v2) && (v2 as number) <= BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES,
    }) && (p as BotSpaceTransferPreview).fromSpaceId !== (p as BotSpaceTransferPreview).toSpaceId,
    digest: sha256Hex,
    expiresAt: positive,
  }));
}

export function parseBotSpaceTransferConfirmArgs(value: unknown): BotSpaceTransferConfirmArgs | null {
  return parse(value, v => exact(v, {
    threadId, transferId: isBotSpaceId, digest: sha256Hex, decision: oneOf(BOT_SPACE_TRANSFER_DECISIONS),
  }));
}

export function parseBotSpaceTransferConfirmResponse(value: unknown): BotSpaceTransferConfirmResponse | null {
  return parse(value, v => exact(v, { state: oneOf(BOT_SPACE_TRANSFER_STATES) }, { approvedRef: isBotSpaceId })
    && ((v as BotSpaceTransferConfirmResponse).approvedRef !== undefined) === ((v as BotSpaceTransferConfirmResponse).state === "approved"));
}

export function parseBotSpaceMemoryClassifyArgs(value: unknown): BotSpaceMemoryClassifyArgs | null {
  return parse(value, v => {
    if (!exact(v, {
      threadId,
      batchId: isBotSpaceId,
      memoryIds: uniqueList(isBotSpaceId, BOT_SPACE_CLASSIFY_MAX_IDS),
      targetLevel: oneOf(BOT_SPACE_MEMORY_LEVELS),
    }, { spaceId: isBotSpaceId, explicitSourceId: isBotSpaceId })) return false;
    const a = v as BotSpaceMemoryClassifyArgs;
    return a.targetLevel === "space"
      ? a.spaceId !== undefined && a.explicitSourceId === undefined
      : a.spaceId === undefined && a.explicitSourceId !== undefined;
  });
}

export function parseBotSpaceMemoryClassifyResponse(value: unknown): BotSpaceMemoryClassifyResponse | null {
  return parse(value, v => exact(v, { revision: revision, changed: revision }));
}

// ---------------------------------------------------------------------------
// Owner memory management (`bot/space/memory/list|undo|delete`)
// ---------------------------------------------------------------------------

/** `unclassified` lists the legacy L1/L2 rows, which are never injected while spaces are routed. */
export const BOT_SPACE_MEMORY_LIST_LEVELS = ["global", "space", "unclassified"] as const;
export type BotSpaceMemoryListLevel = (typeof BOT_SPACE_MEMORY_LIST_LEVELS)[number];
export const BOT_SPACE_MEMORY_LIST_MAX = 100;
export const BOT_SPACE_MEMORY_CONTENT_MAX = 4096;

export interface BotSpaceMemoryListArgs {
  readonly threadId: string;
  readonly level: BotSpaceMemoryListLevel;
  /** Required for `space`, forbidden otherwise. */
  readonly spaceId?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface BotSpaceMemoryEntry {
  readonly memoryId: string;
  readonly level: BotSpaceMemoryListLevel;
  /** Present exactly for `space`. */
  readonly spaceId?: string;
  /** Present exactly for `unclassified`: the legacy layer (`account` = L1, `bot` = L2). */
  readonly legacyLevel?: "account" | "bot";
  readonly category: BotMemoryCategory;
  readonly content: string;
  readonly pinned: boolean;
  readonly locked: boolean;
  /** Present exactly for `global`: how the owner evidenced the global scope. */
  readonly evidence?: "user_message" | "owner_classify";
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BotSpaceMemoryListResponse {
  readonly items: readonly BotSpaceMemoryEntry[];
  readonly total: number;
}

export interface BotSpaceMemoryUndoArgs { readonly threadId: string; readonly batchId: string }
export type BotSpaceMemoryUndoResponse = BotSpaceMemoryClassifyResponse;

export interface BotSpaceMemoryDeleteArgs {
  readonly threadId: string;
  readonly level: BotSpaceMemoryLevel;
  /** Required for `space`, forbidden for `global`. */
  readonly spaceId?: string;
  readonly memoryId: string;
}
export interface BotSpaceMemoryDeleteResponse { readonly deleted: boolean }

const category: Check = v => typeof v === "string" && (BOT_MEMORY_CATEGORIES as readonly string[]).includes(v);
const timestamp: Check = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export function parseBotSpaceMemoryListArgs(value: unknown): BotSpaceMemoryListArgs | null {
  return parse(value, v => {
    if (!exact(v, { threadId, level: oneOf(BOT_SPACE_MEMORY_LIST_LEVELS) }, {
      spaceId: isBotSpaceId,
      limit: l => positive(l) && (l as number) <= BOT_SPACE_MEMORY_LIST_MAX,
      offset: revision,
    })) return false;
    const a = v as BotSpaceMemoryListArgs;
    return (a.spaceId !== undefined) === (a.level === "space");
  });
}

const memoryEntry: Check = v => {
  if (!exact(v, {
    memoryId: isBotSpaceId,
    level: oneOf(BOT_SPACE_MEMORY_LIST_LEVELS),
    category,
    content: body(BOT_SPACE_MEMORY_CONTENT_MAX),
    pinned: bool,
    locked: bool,
    createdAt: timestamp,
    updatedAt: timestamp,
  }, {
    spaceId: isBotSpaceId,
    legacyLevel: oneOf(["account", "bot"]),
    evidence: oneOf(["user_message", "owner_classify"]),
  })) return false;
  const e = v as BotSpaceMemoryEntry;
  return (e.spaceId !== undefined) === (e.level === "space")
    && (e.legacyLevel !== undefined) === (e.level === "unclassified")
    && (e.evidence !== undefined) === (e.level === "global");
};

export function parseBotSpaceMemoryListResponse(value: unknown): BotSpaceMemoryListResponse | null {
  return parse(value, v => exact(v, {
    items: list => Array.isArray(list) && list.length <= BOT_SPACE_MEMORY_LIST_MAX && list.every(memoryEntry),
    total: revision,
  }));
}

export function parseBotSpaceMemoryUndoArgs(value: unknown): BotSpaceMemoryUndoArgs | null {
  return parse(value, v => exact(v, { threadId, batchId: isBotSpaceId }));
}

export function parseBotSpaceMemoryDeleteArgs(value: unknown): BotSpaceMemoryDeleteArgs | null {
  return parse(value, v => {
    if (!exact(v, { threadId, level: oneOf(BOT_SPACE_MEMORY_LEVELS), memoryId: isBotSpaceId }, { spaceId: isBotSpaceId })) return false;
    const a = v as BotSpaceMemoryDeleteArgs;
    return (a.spaceId !== undefined) === (a.level === "space");
  });
}

export function parseBotSpaceMemoryDeleteResponse(value: unknown): BotSpaceMemoryDeleteResponse | null {
  return parse(value, v => exact(v, { deleted: bool }));
}

/** Strict args check for every `bot/space/*` method, used by the shared frame parser. */
export function parseBotSpaceRpcArgs(method: BotSpaceRpcMethod, value: unknown): unknown {
  switch (method) {
    case "bot/space/list": return parseBotSpaceListArgs(value);
    case "bot/space/configure": return parseBotSpaceConfigureArgs(value);
    case "bot/space/resolve": return parseBotSpaceResolveArgs(value);
    case "bot/space/transfer/prepare": return parseBotSpaceTransferPrepareArgs(value);
    case "bot/space/transfer/confirm": return parseBotSpaceTransferConfirmArgs(value);
    case "bot/space/memory/classify": return parseBotSpaceMemoryClassifyArgs(value);
    case "bot/space/memory/list": return parseBotSpaceMemoryListArgs(value);
    case "bot/space/memory/undo": return parseBotSpaceMemoryUndoArgs(value);
    case "bot/space/memory/delete": return parseBotSpaceMemoryDeleteArgs(value);
    default: return null;
  }
}

export interface BotSpaceRpcArgsMap {
  "bot/space/list": BotSpaceListArgs;
  "bot/space/configure": BotSpaceConfigureArgs;
  "bot/space/resolve": BotSpaceResolveArgs;
  "bot/space/transfer/prepare": BotSpaceTransferPrepareArgs;
  "bot/space/transfer/confirm": BotSpaceTransferConfirmArgs;
  "bot/space/memory/classify": BotSpaceMemoryClassifyArgs;
  "bot/space/memory/list": BotSpaceMemoryListArgs;
  "bot/space/memory/undo": BotSpaceMemoryUndoArgs;
  "bot/space/memory/delete": BotSpaceMemoryDeleteArgs;
}

// ---------------------------------------------------------------------------
// Turn routing (`bot/turn/send.spaceTarget`, `bot/turn/started.space`)
// ---------------------------------------------------------------------------

/** Route of a started turn, echoed only to sessions that negotiated `bot/v1/spaces`. */
export interface BotTurnSpaceRoute {
  readonly mode: "primary" | "temporary";
  readonly spaceId: string;
  readonly contextId: string;
}

export function isBotTurnSpaceRoute(value: unknown): value is BotTurnSpaceRoute {
  return exact(value, { mode: oneOf(["primary", "temporary"]), spaceId: isBotSpaceId, contextId: isBotSpaceId });
}

// ---------------------------------------------------------------------------
// Signed policy section (Gateway → node, inside `bot-policy` account entries)
// ---------------------------------------------------------------------------

/**
 * Trusted upper bound of one account's spaces on one node. Gateway signs it; the node intersects it
 * with live local state (connections, credentials, topic bindings). Gateway never stores or sends
 * note titles, indexes, bodies or tokens. Absent on nodes that did not report `spaces: true`.
 */
export const BOT_SPACE_RESOURCE_TYPES = ["knowledge-library", "dsh-host", "connector"] as const;
export type BotSpaceResourceType = (typeof BOT_SPACE_RESOURCE_TYPES)[number];
export const BOT_KNOWLEDGE_PROVIDERS = ["notion", "obsidian"] as const;
export type BotKnowledgeProvider = (typeof BOT_KNOWLEDGE_PROVIDERS)[number];
export const BOT_KNOWLEDGE_ACTIONS = ["read", "sync", "write", "manage"] as const;
export type BotKnowledgeAction = (typeof BOT_KNOWLEDGE_ACTIONS)[number];
/** Upper bound only. The Gateway gates expanded Obsidian grants on node support. */
export const BOT_KNOWLEDGE_PROVIDER_ACTIONS: Readonly<Record<BotKnowledgeProvider, readonly BotKnowledgeAction[]>> = {
  notion: ["read", "write", "manage"],
  obsidian: BOT_KNOWLEDGE_ACTIONS,
};
/** Account-level connectors a space may additionally bind. Unbound connectors are not mounted in routed turns. */
export const BOT_SPACE_CONNECTOR_IDS = ["google", "mail", "cli", "mcp", "gitlab", "cteam"] as const;
export type BotSpaceConnectorId = (typeof BOT_SPACE_CONNECTOR_IDS)[number];
export const BOT_SPACE_CONNECTOR_ACTIONS = ["read", "write"] as const;
export const BOT_SPACE_POLICY_MAX_SPACES = 64;
export const BOT_SPACE_POLICY_MAX_RESOURCES = 32;

export type BotSpacePolicyResource =
  | {
    readonly resourceType: "knowledge-library";
    /** Opaque library ID; upstream location and credentials stay on the node. */
    readonly resourceId: string;
    readonly provider: BotKnowledgeProvider;
    readonly actions: readonly BotKnowledgeAction[];
    /** Strictly increasing per space and resource, including revoke then re-grant. */
    readonly revision: number;
  }
  | {
    readonly resourceType: "dsh-host";
    /** Must be one of the account's signed `dshHosts`. */
    readonly resourceId: string;
    readonly actions: readonly ["dispatch"];
    readonly revision: number;
  }
  | {
    readonly resourceType: "connector";
    readonly resourceId: BotSpaceConnectorId;
    readonly actions: readonly ("read" | "write")[];
    readonly revision: number;
  };

export interface BotSpacePolicyGrant {
  readonly botId: string;
  readonly spaceId: string;
  readonly kind: BotSpaceKind;
  /** Bumped whenever this space's limits, resources or grant change, including revoke then re-grant. */
  readonly revision: number;
  readonly enabled: boolean;
  /** Whether minimal content may leave this space through a confirmed transfer. */
  readonly egress: boolean;
  readonly resources: readonly BotSpacePolicyResource[];
}

export interface BotAccountSpacePolicy {
  /** Monotonic per node and account; bumped on every change of any item. */
  readonly revision: number;
  readonly items: readonly BotSpacePolicyGrant[];
}

const actionsOf = (allowed: readonly string[]): Check => v =>
  Array.isArray(v) && v.length >= 1 && v.length <= allowed.length && v.every(a => typeof a === "string" && allowed.includes(a))
  && new Set(v).size === v.length;

export function checkBotSpacePolicyResource(value: unknown): value is BotSpacePolicyResource {
  if (!record(value)) return false;
  switch (value.resourceType) {
    case "knowledge-library": {
      const provider = value.provider as BotKnowledgeProvider;
      return exact(value, {
        resourceType: v => v === "knowledge-library",
        resourceId: isBotSpaceId,
        provider: oneOf(BOT_KNOWLEDGE_PROVIDERS),
        actions: v => (BOT_KNOWLEDGE_PROVIDERS as readonly string[]).includes(provider)
          && actionsOf(BOT_KNOWLEDGE_PROVIDER_ACTIONS[provider])(v)
          && (provider !== "obsidian" || (Array.isArray(v) && (!v.includes("write") || v.includes("manage"))
            && (!v.includes("manage") || v.includes("read")))),
        revision: positive,
      });
    }
    case "dsh-host":
      return exact(value, {
        resourceType: v => v === "dsh-host",
        resourceId: isBotSpaceId,
        actions: actionsOf(["dispatch"]),
        revision: positive,
      });
    case "connector":
      return exact(value, {
        resourceType: v => v === "connector",
        resourceId: oneOf(BOT_SPACE_CONNECTOR_IDS),
        actions: v => actionsOf(BOT_SPACE_CONNECTOR_ACTIONS)(v) && (v as string[]).includes("read"),
        revision: positive,
      });
    default:
      return false;
  }
}

export function checkBotSpacePolicyGrant(value: unknown): value is BotSpacePolicyGrant {
  return exact(value, {
    botId: isBotSpaceId,
    spaceId: isBotSpaceId,
    kind,
    revision: positive,
    enabled: bool,
    egress: bool,
    resources: v => Array.isArray(v) && v.length <= BOT_SPACE_POLICY_MAX_RESOURCES && v.every(checkBotSpacePolicyResource)
      && new Set(v.map(r => `${(r as BotSpacePolicyResource).resourceType}\0${(r as BotSpacePolicyResource).resourceId}`)).size === v.length,
  });
}

export function checkBotAccountSpacePolicy(value: unknown): value is BotAccountSpacePolicy {
  return exact(value, {
    revision: positive,
    items: v => Array.isArray(v) && v.length <= BOT_SPACE_POLICY_MAX_SPACES && v.every(checkBotSpacePolicyGrant)
      && new Set(v.map(g => `${(g as BotSpacePolicyGrant).botId}\0${(g as BotSpacePolicyGrant).spaceId}`)).size === v.length,
  });
}

export function parseBotAccountSpacePolicy(value: unknown): BotAccountSpacePolicy | null {
  return parse(value, checkBotAccountSpacePolicy);
}

// ---------------------------------------------------------------------------
// App → Gateway space policy management (registered App requests)
// ---------------------------------------------------------------------------

export const PLATFORM_APP_BOT_SPACES_LIST_PATH = "/api/v1/app/bot-spaces/list" as const;
export const PLATFORM_APP_BOT_SPACES_POLICY_PATH = "/api/v1/app/bot-spaces/policy" as const;
/** Web console / admin equivalent of design 09's `POST /api/v1/resources/spaces/policy`. */
export const PLATFORM_SPACES_POLICY_PATH = "/api/v1/resources/spaces/policy" as const;

/** Resource request without revision: Gateway assigns resource and space revisions. */
export type BotSpacePolicyResourceInput =
  | { readonly resourceType: "knowledge-library"; readonly resourceId: string; readonly provider: BotKnowledgeProvider; readonly actions: readonly BotKnowledgeAction[] }
  | { readonly resourceType: "dsh-host"; readonly resourceId: string; readonly actions: readonly ["dispatch"] }
  | { readonly resourceType: "connector"; readonly resourceId: BotSpaceConnectorId; readonly actions: readonly ("read" | "write")[] };

export interface PlatformBotSpacePolicyRequest {
  readonly registrationId?: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly kind: BotSpaceKind;
  readonly enabled: boolean;
  readonly egress: boolean;
  readonly resources: readonly BotSpacePolicyResourceInput[];
  /** Current space revision for compare-and-set; `0` creates the space. */
  readonly expectedRevision: number;
}

export interface PlatformBotSpacePolicyResponse {
  readonly spaceId: string;
  readonly revision: number;
  /** The account's `spaces.revision` that the next signed node policy carries. */
  readonly policyRevision: number;
}

export interface PlatformBotSpaceListRequest {
  readonly registrationId?: string;
  readonly nodeId: string;
  readonly botId: string;
}

export interface PlatformBotSpaceListResponse {
  readonly policyRevision: number;
  readonly items: readonly BotSpacePolicyGrant[];
}

const resourceInput: Check = v => record(v) && checkBotSpacePolicyResource({ ...v, revision: 1 }) && !Object.hasOwn(v, "revision");

export function parsePlatformBotSpacePolicyRequest(value: unknown): PlatformBotSpacePolicyRequest | null {
  return parse(value, v => exact(v, {
    nodeId: isBotSpaceId,
    botId: isBotSpaceId,
    spaceId: isBotSpaceId,
    kind,
    enabled: bool,
    egress: bool,
    resources: list => Array.isArray(list) && list.length <= BOT_SPACE_POLICY_MAX_RESOURCES && list.every(resourceInput)
      && new Set(list.map(r => `${(r as BotSpacePolicyResourceInput).resourceType}\0${(r as BotSpacePolicyResourceInput).resourceId}`)).size === list.length,
    expectedRevision: revision,
  }, { registrationId: isBotSpaceId }));
}

export function parsePlatformBotSpacePolicyResponse(value: unknown): PlatformBotSpacePolicyResponse | null {
  return parse(value, v => exact(v, { spaceId: isBotSpaceId, revision: positive, policyRevision: positive }));
}

export function parsePlatformBotSpaceListRequest(value: unknown): PlatformBotSpaceListRequest | null {
  return parse(value, v => exact(v, { nodeId: isBotSpaceId, botId: isBotSpaceId }, { registrationId: isBotSpaceId }));
}

export function parsePlatformBotSpaceListResponse(value: unknown): PlatformBotSpaceListResponse | null {
  return parse(value, v => exact(v, {
    policyRevision: revision,
    items: list => Array.isArray(list) && list.length <= BOT_SPACE_POLICY_MAX_SPACES && list.every(checkBotSpacePolicyGrant),
  }));
}
