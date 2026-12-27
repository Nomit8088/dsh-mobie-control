import { platformParseData } from "./platform-data.ts";
import { isBotVaultPath } from "./bot-app-connections.ts";
import { BOT_DSH_MAX_HOSTS } from "./bot-dsh.ts";
import { BOT_KNOWLEDGE_PROVIDERS, BOT_SPACE_ID_MAX, isBotSpaceId, type BotKnowledgeAction, type BotKnowledgeProvider } from "./bot-spaces.ts";
import { isBotCoordTopicId } from "./bot-threads.ts";
import { utf8 } from "./util.ts";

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
export const BOT_CAP_KNOWLEDGE_HUB = "bot/v1/knowledge-hub" as const;

export const BOT_KNOWLEDGE_HUB_RPC_METHODS = [
  "bot/knowledge/catalog",
  "bot/knowledge/register",
  "bot/knowledge/forget",
  "bot/knowledge/default",
  "bot/knowledge/settings",
  "bot/knowledge/browse",
  "bot/knowledge/status",
  "bot/knowledge/pull",
  "bot/knowledge/preview",
  "bot/knowledge/confirm",
  "bot/knowledge/receipt",
] as const;
export type BotKnowledgeHubRpcMethod = (typeof BOT_KNOWLEDGE_HUB_RPC_METHODS)[number];

export function isBotKnowledgeHubRpcMethod(method: unknown): method is BotKnowledgeHubRpcMethod {
  return typeof method === "string" && (BOT_KNOWLEDGE_HUB_RPC_METHODS as readonly string[]).includes(method);
}

export const BOT_KNOWLEDGE_RPC_METHODS = [
  "bot/knowledge/list",
  "bot/knowledge/connection",
  "bot/knowledge/roots",
  "bot/knowledge/roots/select",
  "bot/knowledge/query",
  "bot/knowledge/sync",
  "bot/knowledge/template/preview",
  "bot/knowledge/template/confirm",
  ...BOT_KNOWLEDGE_HUB_RPC_METHODS,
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
/** Owner registrations plus preconfigured libraries across spaces. */
export const BOT_KNOWLEDGE_MAX_CATALOG = 2 * BOT_KNOWLEDGE_MAX_LIBRARIES;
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

// Only catalog, registration, unbound removal and default selection may precede a space binding.
export interface BotKnowledgeCatalogArgs { readonly threadId: string; readonly spaceId?: string }
export type BotKnowledgeWriteMode = "read" | "bot" | "dsh";
interface LibrarySettings {
  readonly mode: BotKnowledgeWriteMode;
  readonly autoSync: boolean;
  readonly suggest: boolean;
}
export interface BotKnowledgeCatalogItem extends LibrarySettings {
  readonly libraryId: string;
  readonly provider: BotKnowledgeProvider;
  readonly label: string;
  readonly revision: number;
  /** Preconfigured by the operator. Credentials and repository URLs stay on the node. */
  readonly managed: boolean;
  readonly branch?: string;
  readonly notesSubdir?: string;
}
export interface BotKnowledgeCatalogResponse {
  readonly items: readonly BotKnowledgeCatalogItem[];
  readonly notionAvailable: boolean;
  readonly defaultSpaceId?: string;
}
export type BotKnowledgeRegisterArgs = BotKnowledgeCatalogArgs & (
  | { readonly provider: "notion"; readonly label: string }
  | { readonly provider: "obsidian"; readonly label: string; readonly remoteUrl: string; readonly branch: string;
      readonly notesSubdir?: string; readonly token?: string; readonly intranet?: boolean }
);
export interface BotKnowledgeRegisterResponse { readonly item: BotKnowledgeCatalogItem }
export interface BotKnowledgeForgetArgs extends BotKnowledgeCatalogArgs { readonly libraryId: string; readonly expectedRevision: number }
export interface BotKnowledgeForgetResponse { readonly removed: true }
export interface BotKnowledgeDefaultResponse { readonly defaultSpaceId: string | null }
export type BotKnowledgeDefaultArgs = BotKnowledgeCatalogArgs & BotKnowledgeDefaultResponse;
export interface BotKnowledgeSettingsArgs extends LibraryArgs, LibrarySettings { readonly expectedRevision: number }
export type BotKnowledgeSettingsResponse = BotKnowledgeRegisterResponse;

export interface BotKnowledgeBrowseArgs extends LibraryArgs { readonly prefix?: string; readonly cursor?: string }
export interface BotKnowledgeEntry { readonly kind: "folder" | "note"; readonly ref: string; readonly title: string }
export interface BotKnowledgeBrowseResponse {
  readonly items: readonly BotKnowledgeEntry[];
  readonly nextCursor?: string;
  readonly freshness: "fresh" | "stale";
  readonly lastSyncedAt?: number;
}
export type BotKnowledgeStatusArgs = LibraryArgs;
export interface BotKnowledgeStatusResponse {
  readonly botCommit?: string;
  readonly remoteCommit?: string;
  readonly lastSyncedAt?: number;
  readonly hosts: readonly {
    readonly hostId: string;
    readonly label: string;
    readonly commit?: string;
    readonly state: "current" | "behind" | "dirty" | "offline" | "unknown" | "conflict";
  }[];
  readonly events: readonly { readonly at: number; readonly state: string; readonly commit?: string }[];
}
export interface BotKnowledgePullArgs extends LibraryArgs { readonly hostId: string; readonly baseVersion: string }
export interface BotKnowledgePullResponse {
  readonly state: "pulled" | "conflict" | "failed" | "unknown";
  readonly commit?: string;
}

interface NoteDraft {
  readonly libraryId: string;
  readonly ref: string;
  readonly title: string;
  /** Exact content for the confirmed write, including whitespace. */
  readonly text: string;
  readonly hostId?: string;
}
export type BotKnowledgePreviewArgs = LibraryArgs & NoteDraft;
export interface BotKnowledgePreviewResponse extends NoteDraft {
  readonly previewId: string;
  readonly mode: "bot" | "dsh";
  readonly baseVersion: string;
  readonly expiresAt: number;
}
export type BotKnowledgeConfirmArgs = BotKnowledgeTemplateConfirmArgs;
export interface BotKnowledgeReceiptArgs extends LibraryArgs { readonly previewId: string }
export interface BotKnowledgeConfirmResponse {
  readonly previewId: string;
  readonly state: "cancelled" | "written" | "pushed" | "indexed" | "conflict" | "unknown" | "pending" | "failed";
  /** For an unknown Git outcome this is a candidate commit, not proof of delivery. */
  readonly commit?: string;
  readonly pageId?: string;
}
export type BotKnowledgeReceiptResponse = BotKnowledgeConfirmResponse;

export interface BotKnowledgeRpcArgsMap {
  "bot/knowledge/list": BotKnowledgeListArgs;
  "bot/knowledge/connection": BotKnowledgeConnectionArgs;
  "bot/knowledge/roots": BotKnowledgeRootsArgs;
  "bot/knowledge/roots/select": BotKnowledgeSelectRootsArgs;
  "bot/knowledge/query": BotKnowledgeQueryArgs;
  "bot/knowledge/sync": BotKnowledgeSyncArgs;
  "bot/knowledge/template/preview": BotKnowledgeTemplatePreviewArgs;
  "bot/knowledge/template/confirm": BotKnowledgeTemplateConfirmArgs;
  "bot/knowledge/catalog": BotKnowledgeCatalogArgs;
  "bot/knowledge/register": BotKnowledgeRegisterArgs;
  "bot/knowledge/forget": BotKnowledgeForgetArgs;
  "bot/knowledge/default": BotKnowledgeDefaultArgs;
  "bot/knowledge/settings": BotKnowledgeSettingsArgs;
  "bot/knowledge/browse": BotKnowledgeBrowseArgs;
  "bot/knowledge/status": BotKnowledgeStatusArgs;
  "bot/knowledge/pull": BotKnowledgePullArgs;
  "bot/knowledge/preview": BotKnowledgePreviewArgs;
  "bot/knowledge/confirm": BotKnowledgeConfirmArgs;
  "bot/knowledge/receipt": BotKnowledgeReceiptArgs;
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
const text = (max: number, min = 0) => (v: unknown): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v);
/** Note paths and page IDs: printable, no traversal, bounded. */
export function isBotKnowledgeRef(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 1024 && value.trim() === value
    && !/[\p{Cc}\p{Cs}\\]/u.test(value) && !value.split("/").some(part => part === "" || part === "." || part === "..");
}
export function isBotKnowledgeCommit(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}
export function isBotKnowledgeBranch(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && value !== "HEAD" && !value.includes("..")
    && value.split("/").every(part => /^\w[\w.-]*$/u.test(part) && !part.endsWith(".") && !part.endsWith(".lock"));
}
/** Both Git writers must be able to address the exact path shown at confirmation. */
export function isKnowledgeWritePath(v: unknown): v is string {
  if (!isBotVaultPath(v) || utf8(v).length > 1024 || v.split("/").length > 48) return false;
  return v.split("/").every(part => {
    const key = part.normalize("NFKC").toLowerCase();
    return utf8(part).length <= 255 && !/\p{Default_Ignorable_Code_Point}/u.test(key)
      && !key.startsWith(".") && key !== "skills" && key !== "git~1"
      && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/u.test(key);
  });
}

export const isKnowledgeWriteText = text(BOT_KNOWLEDGE_CONTENT_MAX, 1);

const cursor: Check = v => typeof v === "string" && v.length >= 1 && v.length <= 512 && /^[\w.:@+/=-]+$/.test(v);
const actions: Check = v => Array.isArray(v) && v.length <= 4 && v.every(oneOf(["read", "sync", "write", "manage"]))
  && new Set(v).size === v.length;
const root: Check = v => exact(v, { rootId: isBotSpaceId, title });
const rootList: Check = v => Array.isArray(v) && v.length <= BOT_KNOWLEDGE_MAX_ROOTS && v.every(root)
  && new Set(v.map(r => (r as BotKnowledgeRoot).rootId)).size === v.length;
const library: LibraryShape = { threadId, spaceId: isBotSpaceId, libraryId: isBotSpaceId };
type LibraryShape = Record<string, Check>;
const privateThread: Check = v => threadId(v) && !isBotCoordTopicId(v);
const hubLibrary = { ...library, threadId: privateThread };
const optionalSpace = { spaceId: isBotSpaceId };
const defaultSpaceId: Check = v => v === null || isBotSpaceId(v);
const label: Check = v => typeof v === "string" && v.length >= 1 && v.length <= BOT_SPACE_ID_MAX
  && v.trim() === v && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v);
const hostId: Check = v => typeof v === "string" && /^h_[a-f0-9]{32}$/u.test(v);
const settings = { mode: oneOf(["read", "bot", "dsh"]), autoSync: bool, suggest: bool };
const markdown = /\.md$/iu;
const draft = {
  ref: (v: unknown) => isBotKnowledgeRef(v) && (markdown.test(v) ? isKnowledgeWritePath(v) : isBotSpaceId(v)),
  title: (v: unknown) => title(v) && (v as string).trim().length > 0,
  text: isKnowledgeWriteText,
};

/** Syntax only. The node enforces the connector allowlist and pins the approved address. */
function remoteUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length > BOT_KNOWLEDGE_URL_MAX
    || !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/(?:[\w.-]+\/)*[\w.-]+\/?$/u.test(value)) return false;
  const url = new URL(value);
  return url.href === value && !/^[\d.]+$/.test(url.hostname)
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname);
}

function registration(value: unknown): boolean {
  if (!record(value)) return false;
  const input = { threadId: privateThread, label };
  if (value.provider === "notion") return exact(value, { ...input, provider: oneOf(["notion"]) }, optionalSpace);
  return exact(value, { ...input, provider: oneOf(["obsidian"]), remoteUrl, branch: isBotKnowledgeBranch }, {
    ...optionalSpace, notesSubdir: isBotVaultPath, intranet: bool,
    token: v => typeof v === "string" && /^[\x21-\x7e]{1,2048}$/u.test(v),
  });
}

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

export function parseBotKnowledgeRpcArgs<M extends BotKnowledgeRpcMethod>(method: M, value: unknown): BotKnowledgeRpcArgsMap[M] | null;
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
    case "bot/knowledge/catalog":
      return parse<BotKnowledgeCatalogArgs>(value, v => exact(v, { threadId: privateThread }, optionalSpace));
    case "bot/knowledge/register":
      return parse<BotKnowledgeRegisterArgs>(value, registration);
    case "bot/knowledge/forget":
      return parse<BotKnowledgeForgetArgs>(value, v => exact(v, { threadId: privateThread, libraryId: isBotSpaceId, expectedRevision: positive }, optionalSpace));
    case "bot/knowledge/default":
      return parse<BotKnowledgeDefaultArgs>(value, v => exact(v, { threadId: privateThread, defaultSpaceId }, optionalSpace));
    case "bot/knowledge/settings":
      return parse<BotKnowledgeSettingsArgs>(value, v => exact(v, { ...hubLibrary, ...settings, expectedRevision: positive }));
    case "bot/knowledge/browse":
      return parse<BotKnowledgeBrowseArgs>(value, v => exact(v, hubLibrary, { prefix: isBotKnowledgeRef, cursor }));
    case "bot/knowledge/status":
      return parse<BotKnowledgeStatusArgs>(value, v => exact(v, hubLibrary));
    case "bot/knowledge/pull":
      return parse<BotKnowledgePullArgs>(value, v => exact(v, { ...hubLibrary, hostId, baseVersion: isBotKnowledgeCommit }));
    case "bot/knowledge/preview":
      return parse<BotKnowledgePreviewArgs>(value, v => exact(v, { ...hubLibrary, ...draft }, { hostId })
        && (!Object.hasOwn(v as object, "hostId") || markdown.test((v as BotKnowledgePreviewArgs).ref)));
    case "bot/knowledge/confirm":
      return parse<BotKnowledgeConfirmArgs>(value, v => exact(v, {
        ...hubLibrary, previewId: isBotSpaceId, decision: oneOf(["approve", "cancel"]),
      }));
    case "bot/knowledge/receipt":
      return parse<BotKnowledgeReceiptArgs>(value, v => exact(v, { ...hubLibrary, previewId: isBotSpaceId }));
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

function catalogItem(value: unknown): boolean {
  if (!exact(value, {
    libraryId: isBotSpaceId, provider: oneOf(BOT_KNOWLEDGE_PROVIDERS), label, ...settings, revision: positive, managed: bool,
  }, { branch: isBotKnowledgeBranch, notesSubdir: isBotVaultPath })) return false;
  const item = value as BotKnowledgeCatalogItem;
  if (item.provider === "notion") return !item.autoSync && item.mode !== "dsh" && item.branch === undefined && item.notesSubdir === undefined;
  return !item.managed || item.mode !== "bot";
}

export function parseBotKnowledgeCatalogResponse(value: unknown): BotKnowledgeCatalogResponse | null {
  return parse(value, v => exact(v, {
    items: list => Array.isArray(list) && list.length <= BOT_KNOWLEDGE_MAX_CATALOG && list.every(catalogItem)
      && new Set(list.map(item => item.libraryId)).size === list.length,
    notionAvailable: bool,
  }, { defaultSpaceId: isBotSpaceId }));
}

export function parseBotKnowledgeRegisterResponse(value: unknown): BotKnowledgeRegisterResponse | null {
  return parse(value, v => exact(v, { item: catalogItem }));
}

export const parseBotKnowledgeSettingsResponse = parseBotKnowledgeRegisterResponse;

export function parseBotKnowledgeForgetResponse(value: unknown): BotKnowledgeForgetResponse | null {
  return parse(value, v => exact(v, { removed: flag => flag === true }));
}

export function parseBotKnowledgeDefaultResponse(value: unknown): BotKnowledgeDefaultResponse | null {
  return parse(value, v => exact(v, { defaultSpaceId }));
}

const entry: Check = v => exact(v, { kind: oneOf(["folder", "note"]), ref: isBotKnowledgeRef, title });

export function parseBotKnowledgeBrowseResponse(value: unknown): BotKnowledgeBrowseResponse | null {
  return parse(value, v => exact(v, {
    items: list => Array.isArray(list) && list.length <= BOT_KNOWLEDGE_MAX_ITEMS && list.every(entry)
      && new Set(list.map(item => item.ref)).size === list.length,
    freshness: oneOf(["fresh", "stale"]),
  }, { nextCursor: cursor, lastSyncedAt: nonNegative }));
}

const host: Check = v => exact(v, {
  hostId, label: x => title(x) && (x as string).length > 0,
  state: oneOf(["current", "behind", "dirty", "offline", "unknown", "conflict"]),
}, { commit: isBotKnowledgeCommit });
const event: Check = v => exact(v, { at: nonNegative, state: isBotSpaceId }, { commit: isBotKnowledgeCommit });

export function parseBotKnowledgeStatusResponse(value: unknown): BotKnowledgeStatusResponse | null {
  return parse(value, v => exact(v, {
    hosts: list => Array.isArray(list) && list.length <= BOT_DSH_MAX_HOSTS && list.every(host)
      && new Set(list.map(item => item.hostId)).size === list.length,
    events: list => Array.isArray(list) && list.length <= BOT_KNOWLEDGE_MAX_ITEMS && list.every(event),
  }, { botCommit: isBotKnowledgeCommit, remoteCommit: isBotKnowledgeCommit, lastSyncedAt: nonNegative }));
}

export function parseBotKnowledgePullResponse(value: unknown): BotKnowledgePullResponse | null {
  return parse(value, v => exact(v, { state: oneOf(["pulled"]), commit: isBotKnowledgeCommit })
    || exact(v, { state: oneOf(["conflict", "failed", "unknown"]) }));
}

export function parseBotKnowledgePreviewResponse(value: unknown): BotKnowledgePreviewResponse | null {
  return parse(value, v => {
    if (!exact(v, {
      previewId: isBotSpaceId, libraryId: isBotSpaceId, ...draft, mode: oneOf(["bot", "dsh"]), baseVersion: isBotSpaceId, expiresAt: positive,
    }, { hostId })) return false;
    const preview = v as BotKnowledgePreviewResponse;
    if (preview.mode === "bot") return preview.hostId === undefined;
    return preview.hostId !== undefined && markdown.test(preview.ref) && isBotKnowledgeCommit(preview.baseVersion);
  });
}

export function parseBotKnowledgeConfirmResponse(value: unknown): BotKnowledgeConfirmResponse | null {
  return parse(value, v => {
    if (!exact(v, {
      previewId: isBotSpaceId, state: oneOf(["cancelled", "written", "pushed", "indexed", "conflict", "unknown", "pending", "failed"]),
    }, { commit: isBotKnowledgeCommit, pageId: isBotSpaceId })) return false;
    const result = v as BotKnowledgeConfirmResponse;
    if (result.state === "written") return result.pageId !== undefined && result.commit === undefined;
    if (result.pageId !== undefined) return false;
    if (result.state === "pushed" || result.state === "indexed") return result.commit !== undefined;
    return result.state === "unknown" || result.commit === undefined;
  });
}

export const parseBotKnowledgeReceiptResponse = parseBotKnowledgeConfirmResponse;
