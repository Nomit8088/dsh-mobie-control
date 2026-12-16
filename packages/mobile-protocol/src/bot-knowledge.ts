import { platformParseData } from "./platform-data.ts";
import { BOT_KNOWLEDGE_PROVIDERS, isBotSpaceId, type BotKnowledgeAction, type BotKnowledgeProvider } from "./bot-spaces.ts";

/**
 * P6 knowledge libraries per space (design 08). Optional capability `bot/v1/knowledge`, offered only
 * together with `bot/v1/spaces` and only when the node configuration enables knowledge; the accepted
 * context then carries `knowledge: true`.
 *
 * Every method is owner-only in a private chat. `spaceId` only selects one of the spaces the live
 * signed policy already allows for this account and Bot; it never widens a grant. `libraryId` must be
 * a knowledge-library resource of that space. Upstream locations, tokens and note content never
 * travel to Gateway. Errors: `permission/denied` (`scope/denied`) for scope, ownership, revoke and
 * stale-revision refusals; `capability/unavailable` without negotiation or when the provider is not
 * configured on the node; `protocol/args-invalid` for rejected frames. Provider failures are returned
 * as `permission/denied` with message `knowledge/<reason>` (see {@link BOT_KNOWLEDGE_REASONS}).
 */
export const BOT_CAP_KNOWLEDGE = "bot/v1/knowledge" as const;

export const BOT_KNOWLEDGE_RPC_METHODS = [
  "bot/knowledge/list",
  "bot/knowledge/connection",
  "bot/knowledge/roots",
  "bot/knowledge/roots/select",
  "bot/knowledge/query",
  "bot/knowledge/sync",
  "bot/knowledge/template/preview",
  "bot/knowledge/template/confirm",
] as const;
export type BotKnowledgeRpcMethod = (typeof BOT_KNOWLEDGE_RPC_METHODS)[number];

export function isBotKnowledgeRpcMethod(method: unknown): method is BotKnowledgeRpcMethod {
  return typeof method === "string" && (BOT_KNOWLEDGE_RPC_METHODS as readonly string[]).includes(method);
}

/**
 * `unconnected`: no node connection. `awaiting_roots`: Notion authorized but no root selected.
 * `ready`: last verification succeeded. `stale`: offline but authorized, last verified copy only.
 * `conflict`: Git replica refused (local commits, dirty tree, divergence). `revoked`: upstream or
 * policy access lost; nothing is readable. `error`: unknown failure; nothing is readable.
 */
export const BOT_KNOWLEDGE_STATES = ["unconnected", "awaiting_roots", "ready", "stale", "conflict", "revoked", "error"] as const;
export type BotKnowledgeState = (typeof BOT_KNOWLEDGE_STATES)[number];
export const BOT_KNOWLEDGE_REASONS = [
  "disconnected", "select-roots", "denied", "rate-limited", "truncated", "unsupported", "conflict", "unavailable",
  "offline", "callback", "preview", "unknown", "unverified", "busy",
] as const;
export type BotKnowledgeReason = (typeof BOT_KNOWLEDGE_REASONS)[number];
export const BOT_KNOWLEDGE_TEMPLATES = ["inbox", "ideas", "learning", "plans"] as const;
export type BotKnowledgeTemplate = (typeof BOT_KNOWLEDGE_TEMPLATES)[number];
export const BOT_KNOWLEDGE_CONNECTION_ACTIONS = ["view", "connect", "disconnect"] as const;
export type BotKnowledgeConnectionAction = (typeof BOT_KNOWLEDGE_CONNECTION_ACTIONS)[number];

export const BOT_KNOWLEDGE_MAX_LIBRARIES = 32;
export const BOT_KNOWLEDGE_MAX_ROOTS = 64;
export const BOT_KNOWLEDGE_MAX_ITEMS = 100;
export const BOT_KNOWLEDGE_TITLE_MAX = 512;
export const BOT_KNOWLEDGE_QUERY_MAX = 512;
/** Upper bound of one returned note or page body (UTF-16 code units). */
export const BOT_KNOWLEDGE_CONTENT_MAX = 65_536;
export const BOT_KNOWLEDGE_URL_MAX = 2048;

export interface BotKnowledgeRoot { readonly rootId: string; readonly title: string }

export interface BotKnowledgeLibraryView {
  readonly libraryId: string;
  readonly spaceId: string;
  readonly provider: BotKnowledgeProvider;
  /** Effective actions: signed policy ∩ provider limits ∩ live connection. */
  readonly actions: readonly BotKnowledgeAction[];
  readonly state: BotKnowledgeState;
  /** Selected Notion roots (title as last verified); absent for Obsidian. */
  readonly roots?: readonly BotKnowledgeRoot[];
  readonly lastSyncedAt?: number;
  readonly reason?: BotKnowledgeReason;
  /** Binding revision from the signed policy; changes whenever the grant changes. */
  readonly revision: number;
}

export interface BotKnowledgeListArgs { readonly threadId: string; readonly spaceId: string }
export interface BotKnowledgeListResponse { readonly items: readonly BotKnowledgeLibraryView[] }

interface LibraryArgs { readonly threadId: string; readonly spaceId: string; readonly libraryId: string }

export interface BotKnowledgeConnectionArgs extends LibraryArgs { readonly action: BotKnowledgeConnectionAction }
export interface BotKnowledgeConnectionResponse {
  readonly library: BotKnowledgeLibraryView;
  /** Notion `connect` only: one-time authorization URL whose callback lands on the node. */
  readonly authUrl?: string;
}

export interface BotKnowledgeRootsArgs extends LibraryArgs { readonly cursor?: string }
export interface BotKnowledgeRootsResponse { readonly items: readonly BotKnowledgeRoot[]; readonly nextCursor?: string }

export interface BotKnowledgeSelectRootsArgs extends LibraryArgs {
  readonly rootIds: readonly string[];
  /** `library.revision` the selection was made against. */
  readonly expectedRevision: number;
}
export interface BotKnowledgeSelectRootsResponse { readonly library: BotKnowledgeLibraryView }

export type BotKnowledgeQueryArgs = LibraryArgs & (
  | { readonly query: string; readonly ref?: never }
  | { readonly ref: string; readonly query?: never }
);
export interface BotKnowledgeItem {
  /** Opaque reference: a vault-relative note path or a Notion page ID inside an authorized root. */
  readonly ref: string;
  readonly title: string;
  readonly snippet?: string;
  readonly content?: string;
  readonly truncated?: boolean;
}
export interface BotKnowledgeQueryResponse {
  readonly items: readonly BotKnowledgeItem[];
  readonly freshness: "fresh" | "stale";
  readonly lastSyncedAt?: number;
}

export type BotKnowledgeSyncArgs = LibraryArgs;
export interface BotKnowledgeSyncResponse {
  readonly status: "updated" | "unchanged" | "offline" | "conflict";
  readonly library: BotKnowledgeLibraryView;
}

export interface BotKnowledgeTemplatePreviewArgs extends LibraryArgs {
  /** Authorized page the template is created under. */
  readonly parentId: string;
  readonly template: BotKnowledgeTemplate;
}
export interface BotKnowledgeTemplatePreviewResponse {
  readonly previewId: string;
  readonly parentId: string;
  readonly title: string;
  /** Exactly the text a confirmed write creates. */
  readonly text: string;
}

export interface BotKnowledgeTemplateConfirmArgs extends LibraryArgs {
  readonly previewId: string;
  readonly decision: "approve" | "cancel";
}
export interface BotKnowledgeTemplateConfirmResponse {
  /** `unknown`: the upstream may have committed; the same preview is never offered again. */
  readonly state: "written" | "cancelled" | "unknown";
  /** Present exactly for `written`. */
  readonly pageId?: string;
}

export interface BotKnowledgeRpcArgsMap {
  "bot/knowledge/list": BotKnowledgeListArgs;
  "bot/knowledge/connection": BotKnowledgeConnectionArgs;
  "bot/knowledge/roots": BotKnowledgeRootsArgs;
  "bot/knowledge/roots/select": BotKnowledgeSelectRootsArgs;
  "bot/knowledge/query": BotKnowledgeQueryArgs;
  "bot/knowledge/sync": BotKnowledgeSyncArgs;
  "bot/knowledge/template/preview": BotKnowledgeTemplatePreviewArgs;
  "bot/knowledge/template/confirm": BotKnowledgeTemplateConfirmArgs;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Check = (value: unknown) => boolean;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function exact(value: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}): boolean {
  if (!record(value)) return false;
  for (const key of Object.keys(required)) if (!Object.hasOwn(value, key)) return false;
  return Object.keys(value).every(key => {
    const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : undefined;
    return check !== undefined && check(value[key]);
  });
}
const oneOf = (list: readonly string[]): Check => v => typeof v === "string" && list.includes(v);
const bool: Check = v => typeof v === "boolean";
const nonNegative: Check = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const positive: Check = v => nonNegative(v) && (v as number) >= 1;
const threadId: Check = v => isBotSpaceId(v) && !(v as string).startsWith("group:");
const title: Check = v => typeof v === "string" && v.length <= BOT_KNOWLEDGE_TITLE_MAX && !/[\p{Cc}\p{Cs}]/u.test(v);
const text = (max: number, min = 0): Check => v =>
  typeof v === "string" && v.length >= min && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v);
/** Note paths and page IDs: printable, no traversal, bounded. */
export function isBotKnowledgeRef(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 1024 && value.trim() === value
    && !/[\p{Cc}\p{Cs}\\]/u.test(value) && !value.split("/").some(part => part === "" || part === "." || part === "..");
}
const cursor: Check = v => typeof v === "string" && v.length >= 1 && v.length <= 512 && /^[\w.:@+/=-]+$/.test(v);
const actions: Check = v => Array.isArray(v) && v.length <= 4 && v.every(oneOf(["read", "sync", "write", "manage"]))
  && new Set(v).size === v.length;
const root: Check = v => exact(v, { rootId: isBotSpaceId, title });
const rootList: Check = v => Array.isArray(v) && v.length <= BOT_KNOWLEDGE_MAX_ROOTS && v.every(root)
  && new Set(v.map(r => (r as BotKnowledgeRoot).rootId)).size === v.length;
const library: LibraryShape = { threadId, spaceId: isBotSpaceId, libraryId: isBotSpaceId };
type LibraryShape = Record<string, Check>;

export function checkBotKnowledgeLibraryView(value: unknown): value is BotKnowledgeLibraryView {
  if (!exact(value, {
    libraryId: isBotSpaceId,
    spaceId: isBotSpaceId,
    provider: oneOf(BOT_KNOWLEDGE_PROVIDERS),
    actions,
    state: oneOf(BOT_KNOWLEDGE_STATES),
    revision: positive,
  }, { roots: rootList, lastSyncedAt: nonNegative, reason: oneOf(BOT_KNOWLEDGE_REASONS) })) return false;
  const view = value as BotKnowledgeLibraryView;
  return view.provider === "notion" || view.roots === undefined;
}

function parse<T>(value: unknown, check: Check): T | null {
  return platformParseData<T>(value, check);
}

export function parseBotKnowledgeRpcArgs(method: BotKnowledgeRpcMethod, value: unknown): unknown {
  switch (method) {
    case "bot/knowledge/list":
      return parse<BotKnowledgeListArgs>(value, v => exact(v, { threadId, spaceId: isBotSpaceId }));
    case "bot/knowledge/connection":
      return parse<BotKnowledgeConnectionArgs>(value, v => exact(v, { ...library, action: oneOf(BOT_KNOWLEDGE_CONNECTION_ACTIONS) }));
    case "bot/knowledge/roots":
      return parse<BotKnowledgeRootsArgs>(value, v => exact(v, library, { cursor }));
    case "bot/knowledge/roots/select":
      return parse<BotKnowledgeSelectRootsArgs>(value, v => exact(v, {
        ...library,
        rootIds: l => Array.isArray(l) && l.length <= BOT_KNOWLEDGE_MAX_ROOTS && l.every(isBotSpaceId) && new Set(l).size === l.length,
        expectedRevision: positive,
      }));
    case "bot/knowledge/query":
      return parse<BotKnowledgeQueryArgs>(value, v => exact(v, library, {
        query: text(BOT_KNOWLEDGE_QUERY_MAX, 1),
        ref: isBotKnowledgeRef,
      }) && (Object.hasOwn(v as object, "query") !== Object.hasOwn(v as object, "ref")));
    case "bot/knowledge/sync":
      return parse<BotKnowledgeSyncArgs>(value, v => exact(v, library));
    case "bot/knowledge/template/preview":
      return parse<BotKnowledgeTemplatePreviewArgs>(value, v => exact(v, {
        ...library, parentId: isBotSpaceId, template: oneOf(BOT_KNOWLEDGE_TEMPLATES),
      }));
    case "bot/knowledge/template/confirm":
      return parse<BotKnowledgeTemplateConfirmArgs>(value, v => exact(v, {
        ...library, previewId: isBotSpaceId, decision: oneOf(["approve", "cancel"]),
      }));
    default:
      return null;
  }
}

export function parseBotKnowledgeListResponse(value: unknown): BotKnowledgeListResponse | null {
  return parse(value, v => exact(v, {
    items: l => Array.isArray(l) && l.length <= BOT_KNOWLEDGE_MAX_LIBRARIES && l.every(checkBotKnowledgeLibraryView)
      && new Set(l.map(item => (item as BotKnowledgeLibraryView).libraryId)).size === l.length,
  }));
}

export function parseBotKnowledgeConnectionResponse(value: unknown): BotKnowledgeConnectionResponse | null {
  return parse(value, v => exact(v, { library: checkBotKnowledgeLibraryView }, {
    authUrl: u => typeof u === "string" && u.length <= BOT_KNOWLEDGE_URL_MAX && /^https:\/\/[^\s]+$/.test(u),
  }));
}

export function parseBotKnowledgeRootsResponse(value: unknown): BotKnowledgeRootsResponse | null {
  return parse(value, v => exact(v, { items: rootList }, { nextCursor: cursor }));
}

export function parseBotKnowledgeSelectRootsResponse(value: unknown): BotKnowledgeSelectRootsResponse | null {
  return parse(value, v => exact(v, { library: checkBotKnowledgeLibraryView }));
}

const item: Check = v => exact(v, { ref: isBotKnowledgeRef, title }, {
  snippet: text(4096),
  content: text(BOT_KNOWLEDGE_CONTENT_MAX),
  truncated: bool,
});

export function parseBotKnowledgeQueryResponse(value: unknown): BotKnowledgeQueryResponse | null {
  return parse(value, v => exact(v, {
    items: l => Array.isArray(l) && l.length <= BOT_KNOWLEDGE_MAX_ITEMS && l.every(item),
    freshness: oneOf(["fresh", "stale"]),
  }, { lastSyncedAt: nonNegative }));
}

export function parseBotKnowledgeSyncResponse(value: unknown): BotKnowledgeSyncResponse | null {
  return parse(value, v => exact(v, {
    status: oneOf(["updated", "unchanged", "offline", "conflict"]),
    library: checkBotKnowledgeLibraryView,
  }));
}

export function parseBotKnowledgeTemplatePreviewResponse(value: unknown): BotKnowledgeTemplatePreviewResponse | null {
  return parse(value, v => exact(v, {
    previewId: isBotSpaceId, parentId: isBotSpaceId, title: v2 => title(v2) && (v2 as string).length > 0,
    text: text(BOT_KNOWLEDGE_CONTENT_MAX),
  }));
}

export function parseBotKnowledgeTemplateConfirmResponse(value: unknown): BotKnowledgeTemplateConfirmResponse | null {
  return parse(value, v => exact(v, { state: oneOf(["written", "cancelled", "unknown"]) }, { pageId: isBotSpaceId })
    && (Object.hasOwn(v as object, "pageId") === ((v as BotKnowledgeTemplateConfirmResponse).state === "written")));
}
