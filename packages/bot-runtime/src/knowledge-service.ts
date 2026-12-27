import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { rmdir } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  BOT_KNOWLEDGE_MAX_LIBRARIES, BOT_KNOWLEDGE_PROVIDER_ACTIONS, BOT_KNOWLEDGE_REASONS, BOT_KNOWLEDGE_TITLE_MAX,
  BotError, isBotKnowledgeRef, isBotSpaceId, isBotVaultPath, parseBotKnowledgeConnectionResponse,
  parseBotKnowledgeListResponse, parseBotKnowledgeQueryResponse, parseBotKnowledgeRootsResponse,
  parseBotKnowledgeRpcArgs, parseBotKnowledgeSelectRootsResponse, parseBotKnowledgeSyncResponse,
  parseBotKnowledgeTemplateConfirmResponse, parseBotKnowledgeTemplatePreviewResponse,
  type BotKnowledgeAction, type BotKnowledgeItem, type BotKnowledgeLibraryView, type BotKnowledgeReason,
  type BotKnowledgeRoot, type BotKnowledgeRpcArgsMap, type BotKnowledgeRpcMethod, type BotKnowledgeState,
  type BotKnowledgeTemplate, type BotKnowledgeStatusResponse, type BotKnowledgeConfirmResponse,
  type BotKnowledgePreviewArgs, type BotKnowledgePullArgs, type KnowledgeHostTarget,
  isBotKnowledgeHubRpcMethod, parseBotKnowledgeCatalogResponse, parseBotKnowledgeDefaultResponse,
  parseBotKnowledgeRegisterResponse, parseBotKnowledgeSettingsResponse, parseBotKnowledgeBrowseResponse,
  parseBotKnowledgeStatusResponse, parseBotKnowledgePreviewResponse, parseBotKnowledgePullResponse,
} from "@dsh-mobile/protocol";
import type { BotToolMap } from "./capabilities/registry.ts";
import { parseConnectorBaseUrl, resolveConnectorDestination, type ConnectorDnsLookup } from "./connector-http.ts";
import type { IntranetHostRule } from "./config.ts";
import { KnowledgeGit } from "./knowledge-git.ts";
import { KnowledgeCatalog, type KnowledgeCatalogScope } from "./knowledge-catalog.ts";
import { KnowledgeOperations, type KnowledgeDraft, type KnowledgeHosts } from "./knowledge-operations.ts";
import { isKnowledgeNotePath, writeKnowledgeNote } from "./knowledge-writer.ts";
import { KnowledgeNode } from "./knowledge-node.ts";
import { KnowledgeNotion, type NotionPreviewSlot, type NotionUpstream } from "./knowledge-notion.ts";
import { authorizeKnowledge, type KnowledgeAction, type KnowledgeBinding, type KnowledgeProvider, type KnowledgeSession } from "./knowledge-scope.ts";
import { ObsidianVaultError, validateObsidianRemote, type ObsidianGitRunner } from "./obsidian-git.ts";
import type { SpacePolicy, SpaceRoute } from "./space-scope.ts";
import type { SpaceTransferRecord, SpaceTransferTarget, SpaceTransferWriter } from "./space-transfer.ts";

/**
 * P6 node knowledge service (design 08). One instance per node. It owns the dedicated Notion
 * connector (one-time OAuth state, sealed tokens, selected roots), the read-only Obsidian replicas
 * derived from the signed space policy, the owner `bot/knowledge/*` handlers and the read-only model
 * tools of routed turns. Everything is off unless `spaces.knowledge.enabled === true`.
 */

// ---------------------------------------------------------------------------
// Node configuration
// ---------------------------------------------------------------------------

export const KNOWLEDGE_NOTION_CALLBACK_PATH = "/oauth/notion/callback";
/** Node route the App opens first. It sets the flow cookie and redirects to the upstream consent page. */
export const KNOWLEDGE_NOTION_START_PATH = "/oauth/notion/start";
export const KNOWLEDGE_NOTION_COOKIE = "cetus_notion_oauth";
export const KNOWLEDGE_NOTION_DEFAULT_AUTHORIZE_URL = "https://api.notion.com/v1/oauth/authorize";
const STATE_TTL_DEFAULT_MS = 10 * 60_000;
const STATE_TTL_MIN_MS = 60_000;
const STATE_TTL_MAX_MS = 30 * 60_000;

export interface KnowledgeNotionConfig {
  /** HTTPS authorization endpoint of the dedicated public integration. */
  readonly authorizeUrl: string;
  /** Public OAuth client ID. The client secret and every token stay out of the configuration. */
  readonly clientId: string;
  /** Registered HTTPS redirect whose path is {@link KNOWLEDGE_NOTION_CALLBACK_PATH}. */
  readonly redirectUri: string;
  readonly stateTtlMs: number;
  /** Send an RFC 7636 S256 challenge and the verifier at code exchange. Default false. */
  readonly pkce: boolean;
}

export interface KnowledgeObsidianLibraryConfig {
  /** Opaque library ID of the signed policy resource. */
  readonly libraryId: string;
  /**
   * Accounts this node-held repository belongs to (required, non-empty). A signed policy that names
   * the libraryId for any other account is treated as if the library were not configured.
   */
  readonly accountIds: readonly string[];
  /** Optional Bot allowlist within those accounts. Absent = every Bot of a listed account. */
  readonly botIds?: readonly string[];
  /** Trusted HTTPS Git remote on the node. Never sent to Gateway or the App. */
  readonly remoteUrl: string;
  readonly branch: string;
  readonly notesSubdir?: string;
  /** Environment variable holding a read-only Git token. Absent for public remotes. */
  readonly credentialEnv?: string;
  /** Route through `intranetHostAllowlist` (rule must allow `gitlab`). Default false. */
  readonly intranet?: boolean;
}

export interface KnowledgeNodeConfig {
  readonly enabled: boolean;
  readonly notion?: KnowledgeNotionConfig;
  readonly obsidian?: {
    readonly libraries: readonly KnowledgeObsidianLibraryConfig[];
    readonly gitBinaryPath?: string;
    readonly maxVaultBytes?: number;
    readonly maxNoteBytes?: number;
  };
}

function invalidConfig(field: string): never {
  throw new BotError("protocol/args-invalid", `spaces.knowledge.${field} is invalid`);
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function onlyKeys(value: Record<string, unknown>, keys: readonly string[], field: string) {
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalidConfig(`${field}.${key}`);
}

function httpsUrl(raw: unknown, field: string): string {
  if (typeof raw !== "string" || raw.length > 2048) invalidConfig(field);
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.hash || /[\s\p{Cc}]/u.test(raw)) invalidConfig(field);
  return url.href;
}

/** Validates `spaces.knowledge`. `undefined` stays `undefined` (feature absent and off). */
export function validateKnowledgeConfig(raw: unknown): KnowledgeNodeConfig | undefined {
  if (raw === undefined) return undefined;
  if (!record(raw)) invalidConfig("");
  onlyKeys(raw, ["enabled", "notion", "obsidian"], "");
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") invalidConfig("enabled");
  let notion: KnowledgeNotionConfig | undefined;
  if (raw.notion !== undefined) {
    const value = raw.notion;
    if (!record(value)) invalidConfig("notion");
    onlyKeys(value, ["authorizeUrl", "clientId", "redirectUri", "stateTtlMs", "pkce"], "notion");
    if (value.pkce !== undefined && typeof value.pkce !== "boolean") invalidConfig("notion.pkce");
    const authorizeUrl = httpsUrl(value.authorizeUrl ?? KNOWLEDGE_NOTION_DEFAULT_AUTHORIZE_URL, "notion.authorizeUrl");
    if (URL.parse(authorizeUrl)!.search) invalidConfig("notion.authorizeUrl");
    const redirectUri = httpsUrl(value.redirectUri, "notion.redirectUri");
    const redirect = URL.parse(redirectUri)!;
    if (redirect.pathname !== KNOWLEDGE_NOTION_CALLBACK_PATH || redirect.search) invalidConfig("notion.redirectUri");
    if (typeof value.clientId !== "string" || !/^[\w.:-]{1,256}$/.test(value.clientId)) invalidConfig("notion.clientId");
    const ttl = value.stateTtlMs ?? STATE_TTL_DEFAULT_MS;
    if (!Number.isSafeInteger(ttl) || (ttl as number) < STATE_TTL_MIN_MS || (ttl as number) > STATE_TTL_MAX_MS) invalidConfig("notion.stateTtlMs");
    notion = { authorizeUrl, clientId: value.clientId, redirectUri, stateTtlMs: ttl as number, pkce: value.pkce === true };
  }
  let obsidian: KnowledgeNodeConfig["obsidian"];
  if (raw.obsidian !== undefined) {
    const value = raw.obsidian;
    if (!record(value)) invalidConfig("obsidian");
    onlyKeys(value, ["libraries", "gitBinaryPath", "maxVaultBytes", "maxNoteBytes"], "obsidian");
    if (!Array.isArray(value.libraries) || value.libraries.length > BOT_KNOWLEDGE_MAX_LIBRARIES) invalidConfig("obsidian.libraries");
    const libraries = value.libraries.map((entry: unknown, index: number): KnowledgeObsidianLibraryConfig => {
      const field = `obsidian.libraries[${index}]`;
      if (!record(entry)) invalidConfig(field);
      onlyKeys(entry, ["libraryId", "accountIds", "botIds", "remoteUrl", "branch", "notesSubdir", "credentialEnv", "intranet"], field);
      if (!isBotSpaceId(entry.libraryId)) invalidConfig(`${field}.libraryId`);
      const ids = (list: unknown, name: string, required: boolean) => {
        if (list === undefined && !required) return undefined;
        if (!Array.isArray(list) || list.length < 1 || list.length > 64 || !list.every(isBotSpaceId) || new Set(list).size !== list.length) {
          invalidConfig(`${field}.${name}`);
        }
        return [...list] as string[];
      };
      const accountIds = ids(entry.accountIds, "accountIds", true)!;
      const botIds = ids(entry.botIds, "botIds", false);
      const remoteUrl = entry.remoteUrl;
      try {
        if (typeof remoteUrl !== "string") throw new Error();
        parseConnectorBaseUrl(remoteUrl, "obsidian");
        // Syntax only; the pinned address is resolved for every attachment.
        validateObsidianRemote({ url: remoteUrl, pinnedIp: "192.0.2.1", branch: String(entry.branch) });
      } catch { invalidConfig(`${field}.remoteUrl`); }
      if (entry.notesSubdir !== undefined && !isBotVaultPath(entry.notesSubdir)) invalidConfig(`${field}.notesSubdir`);
      if (entry.credentialEnv !== undefined && (typeof entry.credentialEnv !== "string" || !/^[A-Z][A-Z0-9_]{0,127}$/.test(entry.credentialEnv))) {
        invalidConfig(`${field}.credentialEnv`);
      }
      if (entry.intranet !== undefined && typeof entry.intranet !== "boolean") invalidConfig(`${field}.intranet`);
      return {
        libraryId: entry.libraryId, accountIds, ...(botIds ? { botIds } : {}), remoteUrl: remoteUrl as string, branch: entry.branch as string,
        ...(entry.notesSubdir !== undefined ? { notesSubdir: entry.notesSubdir as string } : {}),
        ...(entry.credentialEnv !== undefined ? { credentialEnv: entry.credentialEnv as string } : {}),
        ...(entry.intranet === true ? { intranet: true } : {}),
      };
    });
    if (new Set(libraries.map(item => item.libraryId)).size !== libraries.length) invalidConfig("obsidian.libraries");
    for (const key of ["maxVaultBytes", "maxNoteBytes"] as const) {
      if (value[key] !== undefined && (!Number.isSafeInteger(value[key]) || (value[key] as number) < 1)) invalidConfig(`obsidian.${key}`);
    }
    if (value.gitBinaryPath !== undefined && (typeof value.gitBinaryPath !== "string" || !value.gitBinaryPath.startsWith("/"))) {
      invalidConfig("obsidian.gitBinaryPath");
    }
    obsidian = {
      libraries,
      ...(value.gitBinaryPath !== undefined ? { gitBinaryPath: value.gitBinaryPath as string } : {}),
      ...(value.maxVaultBytes !== undefined ? { maxVaultBytes: value.maxVaultBytes as number } : {}),
      ...(value.maxNoteBytes !== undefined ? { maxNoteBytes: value.maxNoteBytes as number } : {}),
    };
  }
  return { enabled: raw.enabled === true, ...(notion ? { notion } : {}), ...(obsidian ? { obsidian } : {}) };
}

// ---------------------------------------------------------------------------
// Storage (`ledger.sqlite` or a dedicated node database)
// ---------------------------------------------------------------------------

type ConnectionState = "unconnected" | "connected" | "revoked";

interface ConnectionRow {
  account_id: string; bot_id: string; space_id: string; library_id: string;
  provider: KnowledgeProvider; connection_id: string; revision: number; state: ConnectionState;
  fingerprint: string | null; sealed: string | null; updated_at: number;
}

interface FlowRow {
  flow_id: string; session_hash: string;
  account_id: string; bot_id: string; space_id: string; library_id: string;
  binding_revision: number; connection_revision: number;
  stage: "issued" | "started" | "pending"; cookie_hash: string | null; sealed: string | null; expires_at: number;
}

interface ReplicaRow {
  storage_key: string; binding_key: string; account_id: string; bot_id: string; space_id: string; library_id: string;
  remote_url: string; branch: string; notes_subdir: string | null; status: "active" | "held"; updated_at: number;
}

interface NotionSecret { token: string; expiresAt: number; roots: BotKnowledgeRoot[] }

function migrate(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_connections (
      account_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL, library_id TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('notion', 'obsidian')),
      connection_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      state TEXT NOT NULL CHECK (state IN ('unconnected', 'connected', 'revoked')),
      fingerprint TEXT,
      sealed TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, bot_id, space_id, library_id)
    ) STRICT;
    -- Unreleased first draft without session binding; never carried credentials.
    DROP TABLE IF EXISTS knowledge_oauth_states;
    -- One Notion authorization flow: issued (start link) -> started (cookie set, upstream state)
    -- -> pending (sealed token awaiting confirmation by the same App session). Secrets are hashed.
    CREATE TABLE IF NOT EXISTS knowledge_oauth_flows (
      flow_id TEXT PRIMARY KEY,
      start_hash TEXT UNIQUE,
      state_hash TEXT UNIQUE,
      cookie_hash TEXT,
      session_hash TEXT NOT NULL,
      account_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL, library_id TEXT NOT NULL,
      binding_revision INTEGER NOT NULL, connection_revision INTEGER NOT NULL,
      stage TEXT NOT NULL CHECK (stage IN ('issued', 'started', 'pending')),
      sealed TEXT,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS knowledge_replicas (
      storage_key TEXT PRIMARY KEY,
      binding_key TEXT NOT NULL,
      account_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL, library_id TEXT NOT NULL,
      remote_url TEXT NOT NULL, branch TEXT NOT NULL, notes_subdir TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'held')),
      updated_at INTEGER NOT NULL
    ) STRICT;
  `);
}

// ---------------------------------------------------------------------------
// Errors and sanitizing
// ---------------------------------------------------------------------------

const REASONS = new Set<string>(BOT_KNOWLEDGE_REASONS);

function deny(reason: BotKnowledgeReason): BotError {
  return new BotError("permission/denied", `knowledge/${reason}`);
}

function scopeDenied(): BotError {
  return new BotError("permission/denied", "scope/denied");
}

function obsidianReason(code: string): BotKnowledgeReason {
  switch (code) {
    case "offline": return "offline";
    case "authentication-failed": case "invalid-path": case "not-found": case "invalid-note": return "denied";
    case "unsafe-vault": return "conflict";
    case "not-connected": return "unverified";
    case "aborted": return "denied";
    default: return "unavailable";
  }
}

/** Maps any internal failure to the wire error. Messages never carry upstream text. */
function asBotError(error: unknown): BotError {
  if (error instanceof BotError) return error;
  if (error instanceof ObsidianVaultError) return deny(obsidianReason(error.code));
  const message = error instanceof Error ? error.message : "";
  if (message === "scope/denied") return scopeDenied();
  const [prefix, reason] = message.split("/", 2);
  if ((prefix === "notion" || prefix === "knowledge") && reason && REASONS.has(reason)) return deny(reason as BotKnowledgeReason);
  return deny("unavailable");
}

function reasonOf(error: unknown): BotKnowledgeReason | "scope" {
  const mapped = asBotError(error);
  if (mapped.message === "scope/denied") return "scope";
  const reason = mapped.message.startsWith("knowledge/") ? mapped.message.slice(10) : "unavailable";
  return REASONS.has(reason) ? reason as BotKnowledgeReason : "unavailable";
}

function wellFormedSlice(value: string, max: number): { text: string; truncated: boolean } {
  let text = value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
  if (text.length <= max) return { text, truncated: false };
  text = text.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  return { text, truncated: true };
}

function cleanTitle(value: string): string {
  return wellFormedSlice(String(value).replace(/\p{Cc}/gu, " "), BOT_KNOWLEDGE_TITLE_MAX).text;
}

function cleanText(value: string, max: number) {
  return wellFormedSlice(String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "\uFFFD"), max);
}

function checked<T>(value: T, parse: (value: unknown) => unknown): T {
  // Responses are built here; a failing shape is a node bug, never partial data on the wire.
  if (parse(value) === null) throw deny("unknown");
  return value;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const TEMPLATES: Readonly<Record<BotKnowledgeTemplate, { title: string; text: string }>> = {
  inbox: { title: "收集箱", text: "快速记录待整理的想法、链接和待办。\n每周整理一次，移入对应页面。" },
  ideas: { title: "灵感", text: "一条灵感一行，写下触发场景。\n值得展开的灵感另建页面。" },
  learning: { title: "学习笔记", text: "主题、来源和要点。\n用自己的话总结，并记下待复习的问题。" },
  plans: { title: "计划", text: "目标、截止时间和下一步。\n每周回顾一次进展。" },
};

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface KnowledgeServiceLog {
  (event: string, fields: Readonly<Record<string, string | number | boolean>>): void;
}

export interface BotKnowledgeServiceOptions {
  /** Node SQLite database (e.g. the ledger connection). Tables are created on construction. */
  readonly db: DatabaseSync;
  /** 32-byte key for AES-256-GCM sealing of Notion credentials. */
  readonly key: Uint8Array;
  readonly dataDir: string;
  readonly config: KnowledgeNodeConfig | undefined;
  /** Operator protection is node-wide. Owner registrations only guard that account. */
  readonly legacy: {
    protectKnowledgeGit(url: string, ownerAccountId?: string): Promise<void>;
    assertKnowledgeGitAvailable?(url: string, accountId: string): void;
  };
  /** Dedicated OAuth connector. Without the configured upstream no connection action is offered. */
  readonly notionUpstream?: NotionUpstream;
  readonly network?: {
    readonly allowlist?: readonly IntranetHostRule[];
    readonly excludedHosts?: readonly string[];
    readonly resolve?: ConnectorDnsLookup;
  };
  /** Trusted fixture injection only. */
  readonly gitRunner?: ObsidianGitRunner;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  /** Optional precise lookup of approved transfers; otherwise the target must be unambiguous. */
  readonly transferRecords?: { get(transferId: string): SpaceTransferRecord | null };
  /** Redacted operational log. Never receives codes, states, tokens, titles or content. */
  readonly log?: KnowledgeServiceLog;
}

export interface KnowledgeConnectionInfo {
  readonly connectionId: string;
  readonly connectionRevision: number;
  readonly connected: boolean;
}

export interface KnowledgeOAuthResult {
  readonly status: number;
  readonly html: string;
  readonly headers: Readonly<Record<string, string>>;
}

type LibraryKey = { accountId: string; botId: string; spaceId: string; libraryId: string };
type Attached = { key: string; storageKey: string; cleanup: () => Promise<void> };
type ObsidianStatus = { kind: "ok" } | { kind: "conflict" } | { kind: "error"; reason: BotKnowledgeReason } | { kind: "revoked" };
type Mount = { libraryId: string; provider: KnowledgeProvider; check: () => void };

const OAUTH_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
});

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The single flow cookie of a `Cookie` header, or `undefined` when absent, repeated or malformed. */
function flowCookie(header: string | null | undefined): string | undefined {
  if (typeof header !== "string" || header.length > 8192) return undefined;
  const values = header.split(";").map(part => part.trim()).filter(part => part.startsWith(`${KNOWLEDGE_NOTION_COOKIE}=`))
    .map(part => part.slice(KNOWLEDGE_NOTION_COOKIE.length + 1));
  return values.length === 1 && TOKEN.test(values[0]!) ? values[0] : undefined;
}

function page(status: number, message: string, extra: Readonly<Record<string, string>> = {}): KnowledgeOAuthResult {
  // Static text only: these pages never echo state, code, error, cookies or any upstream value.
  return {
    status,
    headers: { ...OAUTH_HEADERS, ...extra },
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
      + `<title>Cetus</title></head><body style="font-family:sans-serif;padding:2em"><p>${message}</p></body></html>`,
  };
}

function rowKey(item: LibraryKey): string {
  return JSON.stringify([item.accountId, item.botId, item.spaceId, item.libraryId]);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export class BotKnowledgeService {
  readonly #db: DatabaseSync;
  readonly #key: Buffer;
  readonly #dataDir: string;
  readonly #config: KnowledgeNodeConfig | undefined;
  readonly #upstream?: NotionUpstream;
  readonly #options: BotKnowledgeServiceOptions;
  readonly #now: () => number;
  readonly #node: KnowledgeNode;
  readonly #catalog: KnowledgeCatalog;
  readonly #operations: KnowledgeOperations;
  readonly #policies = new Map<string, SpacePolicy>();
  readonly #attached = new Map<string, Attached>();
  readonly #held = new Map<string, () => Promise<void>>();
  readonly #obsidian = new Map<string, ObsidianStatus>();
  readonly #slots = new Map<string, NotionPreviewSlot>();
  readonly #active = new Set<Promise<unknown>>();
  #queue: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(options: BotKnowledgeServiceOptions) {
    if (options.key.byteLength !== 32) throw new Error("knowledge service requires a 32-byte encryption key");
    this.#options = options;
    this.#db = options.db;
    this.#key = Buffer.from(options.key);
    this.#dataDir = options.dataDir;
    this.#config = options.config;
    this.#upstream = options.notionUpstream;
    this.#now = options.now ?? Date.now;
    this.#node = new KnowledgeNode(options.legacy);
    migrate(this.#db);
    this.#catalog = new KnowledgeCatalog({ db: this.#db, key: this.#key, config: this.#config ?? { enabled: false }, legacy: options.legacy });
    this.#operations = new KnowledgeOperations(this.#db, this.#now);
  }

  hasGitTarget(scope: Omit<KnowledgeCatalogScope, "botId">, remoteUrl: string) {
    return this.#catalog.hasGitTarget(scope, remoteUrl);
  }

  get enabled(): boolean {
    return this.#config?.enabled === true && !this.#closed;
  }

  get hasActiveWork() { return this.#active.size > 0; }

  #notionConfigured(): boolean {
    return this.enabled && this.#config?.notion !== undefined && this.#upstream !== undefined;
  }

  /** Static allowlist or the owner's registered repository, gated by the applied policy. */
  #library(libraryId: string, accountId: string, botId: string) {
    if (!this.enabled) return undefined;
    const scope = this.#scope(accountId, botId);
    if (!scope) return undefined;
    const config = this.#catalog.git(scope, libraryId);
    if (config?.intranet && !scope.intranet && !this.#catalog.get(scope, libraryId)?.managed) return undefined;
    return config;
  }

  // ---- storage -----------------------------------------------------------

  // New Notion libraries are registered once per owner+Bot. Space IDs still gate every use,
  // including OAuth callbacks. Pre-hub per-space connections never implicitly become shared.
  #storage(item: LibraryKey): LibraryKey {
    const scope = this.#scope(item.accountId, item.botId);
    return scope && this.#catalog.get(scope, item.libraryId)?.provider === "notion" ? { ...item, spaceId: "" } : item;
  }

  #row(item: LibraryKey): ConnectionRow | undefined {
    item = this.#storage(item);
    return this.#db.prepare(`SELECT * FROM knowledge_connections WHERE account_id = ? AND bot_id = ? AND space_id = ? AND library_id = ?`)
      .get(item.accountId, item.botId, item.spaceId, item.libraryId) as ConnectionRow | undefined;
  }

  #aad(policy: { platformId: string; nodeId: string }, row: Pick<ConnectionRow, "account_id" | "bot_id" | "space_id" | "library_id" | "connection_id">, revision: number) {
    return Buffer.from(JSON.stringify(["cetus-knowledge-notion-v1", policy.platformId, policy.nodeId, row.account_id, row.bot_id,
      row.space_id, row.library_id, "notion", row.connection_id, revision]));
  }

  #seal(scope: { platformId: string; nodeId: string }, row: Pick<ConnectionRow, "account_id" | "bot_id" | "space_id" | "library_id" | "connection_id">, revision: number, secret: NotionSecret): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(this.#aad(scope, row, revision));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(secret), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  }

  #open(row: ConnectionRow): NotionSecret | undefined {
    if (row.provider !== "notion" || row.state !== "connected" || row.sealed === null) return undefined;
    const scope = this.#scope(row.account_id, row.bot_id);
    if (!scope) return undefined;
    try {
      const bytes = Buffer.from(row.sealed, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
      decipher.setAAD(this.#aad(scope, row, row.revision));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      try {
        const value = JSON.parse(plaintext.toString("utf8")) as NotionSecret;
        if (typeof value?.token !== "string" || !Number.isFinite(value.expiresAt) || !Array.isArray(value.roots)) return undefined;
        return value;
      } finally {
        plaintext.fill(0);
      }
    } catch {
      return undefined;
    }
  }

  /** Compare-and-set on the connection revision. Always bumps the revision, so every derived grant changes. */
  #writeRow(item: LibraryKey, provider: KnowledgeProvider, expected: number, patch: {
    state: ConnectionState; fingerprint?: string | null; secret?: NotionSecret | null; connectionId?: string;
  }): number | undefined {
    item = this.#storage(item);
    const current = this.#row(item);
    if ((current?.revision ?? 0) !== expected || (current && current.provider !== provider)) return undefined;
    const revision = expected + 1;
    const connectionId = current?.connection_id ?? patch.connectionId ?? `${provider}:${randomUUID()}`;
    const names = { account_id: item.accountId, bot_id: item.botId, space_id: item.spaceId, library_id: item.libraryId, connection_id: connectionId };
    let sealed: string | null = null;
    if (patch.secret) {
      const scope = this.#scope(item.accountId, item.botId);
      if (!scope) return undefined;
      sealed = this.#seal(scope, names, revision, patch.secret);
    }
    const fingerprint = patch.fingerprint === undefined ? current?.fingerprint ?? null : patch.fingerprint;
    const result = current
      ? this.#db.prepare(`UPDATE knowledge_connections SET revision = ?, state = ?, fingerprint = ?, sealed = ?, updated_at = ?
          WHERE account_id = ? AND bot_id = ? AND space_id = ? AND library_id = ? AND revision = ?`)
        .run(revision, patch.state, fingerprint, sealed, this.#now(), item.accountId, item.botId, item.spaceId, item.libraryId, expected)
      : this.#db.prepare(`INSERT OR IGNORE INTO knowledge_connections
          (account_id, bot_id, space_id, library_id, provider, connection_id, revision, state, fingerprint, sealed, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(item.accountId, item.botId, item.spaceId, item.libraryId, provider, connectionId, revision, patch.state, fingerprint, sealed, this.#now());
    if (Number(result.changes) !== 1) return undefined;
    // Previews and pending authorizations belong to the replaced connection revision.
    this.#invalidate(item);
    return revision;
  }

  #invalidate(item: LibraryKey) {
    this.#operations.invalidate(item);
    for (const key of this.#slots.keys()) {
      const [account, bot, , library] = JSON.parse(key) as string[];
      if (account === item.accountId && bot === item.botId && library === item.libraryId) this.#slots.delete(key);
    }
  }

  #clearNotion(item: LibraryKey, state: "unconnected" | "revoked"): void {
    item = this.#storage(item);
    const row = this.#row(item);
    this.#db.prepare(`DELETE FROM knowledge_oauth_flows WHERE account_id = ? AND bot_id = ? AND (space_id = ? OR ? = '') AND library_id = ?`)
      .run(item.accountId, item.botId, item.spaceId, item.spaceId, item.libraryId);
    this.#invalidate(item);
    if (!row || row.provider !== "notion" || (row.state === state && row.sealed === null)) return;
    this.#db.prepare(`UPDATE knowledge_connections SET revision = revision + 1, state = ?, sealed = NULL, updated_at = ?
      WHERE account_id = ? AND bot_id = ? AND space_id = ? AND library_id = ?`)
      .run(state, this.#now(), item.accountId, item.botId, item.spaceId, item.libraryId);
    this.#log("knowledge.notion.cleared", { libraryId: item.libraryId, state });
  }

  #log(event: string, fields: Record<string, string | number | boolean>) {
    try { this.#options.log?.(event, fields); } catch { /* logging never affects authorization */ }
  }

  // ---- policy ------------------------------------------------------------

  #scope(accountId: string, botId: string): SpacePolicy | undefined {
    return this.#policies.get(JSON.stringify([accountId, botId]));
  }

  /** Live signed binding for a library, from the last applied policy. */
  #binding(item: LibraryKey): KnowledgeBinding | undefined {
    const policy = this.#scope(item.accountId, item.botId);
    if (!policy) return undefined;
    const space = policy.spaces.find(entry => entry.spaceId === item.spaceId);
    const matches = policy.bindings.filter(binding => binding.spaceId === item.spaceId && binding.libraryId === item.libraryId);
    const binding = matches[0];
    if (!space || space.enabled !== true || matches.length !== 1 || binding!.enabled !== true ||
        binding!.accountId !== item.accountId || binding!.botId !== item.botId) return undefined;
    return binding;
  }

  /** Synchronous connection lookup for the policy source. `undefined` = no node record. */
  connection(accountId: string, botId: string, spaceId: string, libraryId: string): KnowledgeConnectionInfo | undefined {
    if (!this.enabled) return undefined;
    const item = { accountId, botId, spaceId, libraryId };
    const row = this.#row(item);
    if (!row) return undefined;
    if (row.provider === "notion") {
      const secret = this.#notionConfigured() ? this.#open(row) : undefined;
      return { connectionId: row.connection_id, connectionRevision: row.revision, connected: Boolean(secret && secret.expiresAt > this.#now()) };
    }
    if (!this.#library(libraryId, accountId, botId)) return undefined;
    const attached = this.#attached.get(rowKey(item));
    return { connectionId: row.connection_id, connectionRevision: row.revision,
      connected: Boolean(attached && this.#node.describe(attached.key).attached) };
  }

  /**
   * Applies the complete set of derived space policies of this node. Accounts or Bots missing from
   * the list lose everything: Notion credentials and roots are cleared, Obsidian replicas detached
   * and removed (or kept and marked `held` when they contain unpublished content).
   */
  applyPolicy(policies: readonly SpacePolicy[]): Promise<void> {
    return this.#enqueue(() => this.#apply(policies));
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.catch(() => {}).then(task);
    this.#queue = run;
    return run;
  }

  async #apply(policies: readonly SpacePolicy[]) {
    this.#policies.clear();
    if (this.enabled) {
      for (const policy of policies) {
        if (policy && Array.isArray(policy.spaces) && Array.isArray(policy.bindings)) {
          this.#policies.set(JSON.stringify([policy.accountId, policy.botId]), policy);
        }
      }
    }
    // Notion: clear every connection whose library is no longer granted with `manage`.
    const rows = this.#db.prepare("SELECT * FROM knowledge_connections").all() as unknown as ConnectionRow[];
    for (const row of rows) {
      const item = { accountId: row.account_id, botId: row.bot_id, spaceId: row.space_id, libraryId: row.library_id };
      if (row.provider === "notion" && row.space_id === "" && this.#scope(item.accountId, item.botId)?.bindings.some(b =>
        b.provider === "notion" && b.libraryId === item.libraryId && b.actions.includes("manage")
          && this.#binding({ ...item, spaceId: b.spaceId }) === b)) continue;
      const binding = this.#binding(item);
      if (row.provider === "notion" && (!binding || binding.provider !== "notion" || !binding.actions.includes("manage"))) {
        this.#clearNotion(item, "revoked");
      }
    }
    this.#db.prepare("DELETE FROM knowledge_oauth_flows WHERE expires_at <= ?").run(this.#now());

    // Obsidian: detach replicas whose binding key changed or disappeared, then attach the rest.
    const desired = new Map<string, { item: LibraryKey; binding: KnowledgeBinding; config: KnowledgeObsidianLibraryConfig }>();
    for (const policy of this.#policies.values()) {
      for (const binding of policy.bindings) {
        const item = { accountId: policy.accountId, botId: policy.botId, spaceId: binding.spaceId, libraryId: binding.libraryId };
        const config = this.#library(binding.libraryId, policy.accountId, policy.botId);
        if (binding.provider !== "obsidian" || !config || this.#binding(item) !== binding) continue;
        desired.set(rowKey(item), { item, binding, config });
      }
    }
    for (const [key, attached] of [...this.#attached]) {
      const next = desired.get(key);
      const row = next && this.#row(next.item);
      if (next && row && row.fingerprint === this.#fingerprint(next.config) &&
          attached.key === this.#bindingKey(next.binding, row)) continue;
      this.#attached.delete(key);
      this.#obsidian.delete(attached.key);
      await this.#retire(attached.storageKey, attached.cleanup);
    }
    for (const [key, next] of desired) {
      if (this.#attached.has(key)) continue;
      await this.#attach(next.item, next.binding, next.config).catch(() => {});
    }
    // Replica directories of earlier processes or revisions that no live binding owns.
    const live = new Set([...this.#attached.values()].map(item => item.storageKey));
    const manifest = this.#db.prepare("SELECT * FROM knowledge_replicas").all() as unknown as ReplicaRow[];
    for (const row of manifest) {
      if (live.has(row.storage_key)) continue;
      const handle = this.#held.get(row.storage_key) ?? (() => this.#reclaim(row));
      await this.#retire(row.storage_key, handle);
    }
  }

  #fingerprint(config: KnowledgeObsidianLibraryConfig): string {
    return sha256(JSON.stringify([config.remoteUrl, config.branch, config.notesSubdir ?? null, config.credentialEnv ?? null,
      config.intranet === true]));
  }

  #nodeSession(binding: KnowledgeBinding, row: ConnectionRow): KnowledgeSession {
    // The node's own provisioning context. Only the binding key matters for later turns.
    const session = {
      threadId: `policy:${binding.spaceId}`, sessionId: "node-policy", scopeRevision: 1,
      platformId: binding.platformId, nodeId: binding.nodeId, accountId: binding.accountId, botId: binding.botId,
      spaceId: binding.spaceId, private: true, owner: true, capability: true, connectors: true,
      bindings: [{ ...binding, connectionId: row.connection_id, connectionRevision: row.revision, connected: true,
        actions: ["read", "sync"] as const }],
    };
    return () => session;
  }

  #bindingKey(binding: KnowledgeBinding, row: ConnectionRow): string {
    return authorizeKnowledge(this.#nodeSession(binding, row), binding.libraryId, "obsidian", "read").key;
  }

  async #attach(item: LibraryKey, binding: KnowledgeBinding, config: KnowledgeObsidianLibraryConfig) {
    const statusKey = rowKey(item);
    try {
      let row = this.#row(item);
      const fingerprint = this.#fingerprint(config);
      if (!row || row.provider !== "obsidian" || row.fingerprint !== fingerprint) {
        if (row && row.provider !== "obsidian") throw new Error("knowledge/conflict");
        if (this.#writeRow(item, "obsidian", row?.revision ?? 0, { state: "connected", fingerprint }) === undefined) throw new Error("knowledge/conflict");
        row = this.#row(item)!;
      }
      const remote = await this.#remote(config);
      const session = this.#nodeSession(binding, row);
      const key = authorizeKnowledge(session, item.libraryId, "obsidian", "read").key;
      const gitOptions = this.#gitOptions(config);
      // `attach` registers the legacy protection for this remote before building the replica.
      const managed = this.#catalog.get(binding, item.libraryId)?.managed;
      const cleanup = await this.#node.attach(session, item.libraryId, { ...gitOptions, remote }, managed ? undefined : item.accountId);
      const storageKey = sha256(JSON.stringify([key, config.remoteUrl, config.branch, config.notesSubdir ?? null]));
      // The binding key (it already contains every revision) rebuilds the same directory after a restart.
      this.#db.prepare(`INSERT INTO knowledge_replicas (storage_key, binding_key, account_id, bot_id, space_id, library_id,
          remote_url, branch, notes_subdir, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
        ON CONFLICT(storage_key) DO UPDATE SET status = 'active', remote_url = excluded.remote_url, updated_at = excluded.updated_at`)
        .run(storageKey, key, item.accountId, item.botId, item.spaceId, item.libraryId,
          managed ? config.remoteUrl : this.#sealRemote(storageKey, config.remoteUrl), config.branch,
          config.notesSubdir ?? null, this.#now());
      this.#attached.set(statusKey, { key, storageKey, cleanup });
      this.#obsidian.delete(statusKey);
      this.#log("knowledge.obsidian.attached", { libraryId: item.libraryId });
    } catch (error) {
      this.#obsidian.set(statusKey, { kind: "error", reason: reasonOf(error) === "scope" ? "denied" : reasonOf(error) as BotKnowledgeReason });
      throw error;
    }
  }

  async #remote(config: KnowledgeObsidianLibraryConfig & { readonly token?: string }) {
    const network = this.#options.network;
    const destination = await resolveConnectorDestination(config.remoteUrl, "obsidian", config.intranet === true, {
      allowlist: network?.allowlist ?? [], excludedHosts: network?.excludedHosts, resolve: network?.resolve,
    }, AbortSignal.timeout(10_000));
    const token = config.credentialEnv ? (this.#options.env ?? process.env)[config.credentialEnv] : config.token;
    if (config.credentialEnv && !token) throw deny("unavailable");
    return { url: config.remoteUrl, branch: config.branch, pinnedIp: destination.pinnedIp,
      ...(token ? { authorization: `Basic ${Buffer.from(`oauth2:${token}`, "utf8").toString("base64")}` } : {}) };
  }

  #gitOptions(config: Pick<KnowledgeObsidianLibraryConfig, "notesSubdir">) {
    const obsidian = this.#config?.obsidian;
    return {
      dataDir: this.#dataDir,
      ...(config.notesSubdir !== undefined ? { notesSubdir: config.notesSubdir } : {}),
      ...(obsidian?.gitBinaryPath ? { gitBin: obsidian.gitBinaryPath } : {}),
      ...(obsidian?.maxVaultBytes ? { maxVaultBytes: obsidian.maxVaultBytes } : {}),
      ...(obsidian?.maxNoteBytes ? { maxNoteBytes: obsidian.maxNoteBytes } : {}),
      ...(this.#options.gitRunner ? { gitRunner: this.#options.gitRunner } : {}),
    };
  }

  /** Removes a replica directory, or keeps it and marks it `held` when it holds unpublished content. */
  async #retire(storageKey: string, cleanup: () => Promise<void>) {
    try {
      await cleanup();
      // The vault removal leaves the per-replica parent; drop it only when it is empty.
      await rmdir(join(this.#dataDir, "knowledge-git", "accounts", storageKey)).catch(() => {});
      this.#held.delete(storageKey);
      this.#db.prepare("DELETE FROM knowledge_replicas WHERE storage_key = ?").run(storageKey);
    } catch {
      this.#held.set(storageKey, cleanup);
      this.#db.prepare("UPDATE knowledge_replicas SET status = 'held', updated_at = ? WHERE storage_key = ?").run(this.#now(), storageKey);
      this.#log("knowledge.obsidian.held", { replica: storageKey.slice(0, 12) });
    }
  }

  /** Cleanup after disconnect must be possible without keeping the catalog entry or credentials. */
  #sealRemote(storageKey: string, url: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(Buffer.from(`cetus-replica-v1:${storageKey}`));
    const data = Buffer.concat([cipher.update(url, 'utf8'), cipher.final()]);
    return 'sealed:' + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
  }

  #openRemote(row: ReplicaRow) {
    if (!row.remote_url.startsWith('sealed:')) return row.remote_url; // existing operator manifests
    const data = Buffer.from(row.remote_url.slice(7), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(`cetus-replica-v1:${row.storage_key}`));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
  }

  /** Cleanup of a directory left by an earlier process. The binding key is kept in the manifest. */
  async #reclaim(row: ReplicaRow) {
    const git = new KnowledgeGit({
      ...this.#gitOptions(row.notes_subdir !== null ? { notesSubdir: row.notes_subdir } : {}),
      storageKey: row.binding_key,
      // No network is used by cleanup; the address only satisfies remote validation.
      remote: { url: this.#openRemote(row), branch: row.branch, pinnedIp: "192.0.2.1" },
    });
    await git.cleanup();
  }

  // ---- views -------------------------------------------------------------

  #view(session: ReturnType<KnowledgeSession> & object, binding: KnowledgeBinding): BotKnowledgeLibraryView {
    const item = { accountId: session.accountId, botId: session.botId, spaceId: binding.spaceId, libraryId: binding.libraryId };
    const granted = binding.actions.filter(action => BOT_KNOWLEDGE_PROVIDER_ACTIONS[binding.provider].includes(action)
      && (session.hub || binding.provider !== "obsidian" || action === "read" || action === "sync"));
    const base = { libraryId: binding.libraryId, spaceId: binding.spaceId, provider: binding.provider, revision: binding.bindingRevision };
    if (binding.provider === "notion") {
      if (!this.#notionConfigured() || session.owner !== true) {
        return { ...base, actions: [], state: "unconnected", reason: "unavailable" };
      }
      const row = this.#row(item);
      const manage = granted.filter(action => action === "manage");
      if (!row || row.provider !== "notion" || row.state === "unconnected") return { ...base, actions: manage, state: "unconnected" };
      if (row.state === "revoked") return { ...base, actions: manage, state: "revoked", reason: "denied" };
      const secret = this.#open(row);
      if (!secret || secret.expiresAt <= this.#now()) return { ...base, actions: manage, state: "revoked", reason: "disconnected" };
      const roots = secret.roots.map(root => ({ rootId: root.rootId, title: root.title }));
      if (!roots.length) return { ...base, actions: manage, state: "awaiting_roots", reason: "select-roots", roots };
      return { ...base, actions: granted, state: "ready", roots };
    }
    if (!this.#library(binding.libraryId, session.accountId, session.botId)) return { ...base, actions: [], state: "unconnected", reason: "unavailable" };
    const attached = this.#attached.get(rowKey(item));
    const described = attached ? this.#node.describe(attached.key) : { attached: false };
    const status = this.#obsidian.get(attached?.key ?? rowKey(item)) ?? this.#obsidian.get(rowKey(item));
    const sync = granted.filter(action => action === "sync" || action === "manage");
    if (!described.attached) {
      if (status?.kind === "error") return { ...base, actions: sync, state: "error", reason: status.reason };
      return { ...base, actions: sync, state: "unconnected", reason: "unverified" };
    }
    if (status?.kind === "conflict") return { ...base, actions: sync, state: "conflict", reason: "conflict" };
    if (status?.kind === "revoked") return { ...base, actions: sync, state: "revoked", reason: "denied" };
    const verified = described.verified;
    if (!verified) {
      if (status?.kind === "error") return { ...base, actions: sync, state: "error", reason: status.reason };
      return { ...base, actions: sync, state: "unconnected", reason: "unverified" };
    }
    const lastSyncedAt = Math.max(0, Math.floor(verified.lastSyncedAt));
    if (verified.stale) return { ...base, actions: granted, state: "stale", reason: "offline", lastSyncedAt };
    return { ...base, actions: granted as BotKnowledgeAction[], state: "ready", lastSyncedAt };
  }

  // ---- Notion clients ----------------------------------------------------

  #slot(item: LibraryKey): NotionPreviewSlot {
    const key = rowKey(item);
    let slot = this.#slots.get(key);
    if (!slot) this.#slots.set(key, slot = {});
    return slot;
  }

  #tokenLifecycle(item: LibraryKey, row: ConnectionRow, secret: NotionSecret) {
    const current = () => {
      const next = this.#row(item);
      return next?.revision === row.revision && next.connection_id === row.connection_id ? this.#open(next) : undefined;
    };
    return {
      rotateToken: (previous: string, next: string) => {
        const fresh = current();
        const scope = this.#scope(item.accountId, item.botId);
        if (!scope || !fresh || this.#closed || !next || next.length > 4096 || (fresh.token !== previous && fresh.token !== next)) {
          throw deny("disconnected");
        }
        if (fresh.token !== next) {
          const sealed = this.#seal(scope, row, row.revision, { ...fresh, token: next });
          const swapped = this.#db.prepare(`UPDATE knowledge_connections SET sealed = ?, updated_at = ?
            WHERE account_id = ? AND bot_id = ? AND space_id = ? AND library_id = ? AND revision = ? AND sealed = ?`)
            .run(sealed, this.#now(), row.account_id, row.bot_id, row.space_id, row.library_id, row.revision, row.sealed);
          if (!swapped.changes) throw deny("disconnected");
          row.sealed = sealed;
        }
        secret.token = next;
      },
      onRevoked: () => { if (current()?.token === secret.token) this.#clearNotion(item, "revoked"); },
    };
  }

  #canWriteNotion(binding: KnowledgeBinding) {
    const item = this.#catalog.get(binding, binding.libraryId);
    // Pre-hub Notion connections retain their signed template grant.
    return binding.provider === "notion" && binding.actions.includes("write")
      && (!item || (item.provider === "notion" && item.mode === "bot"));
  }

  /**
   * Fresh client bound to the caller's live session and the stored connection revision. Every guard
   * re-authorizes the session and re-reads the stored revision, so concurrent disconnects, root
   * changes or policy changes stop it.
   */
  #notion(session: KnowledgeSession, libraryId: string, action: "manage" | "read" | "write", previews?: NotionPreviewSlot) {
    if (!this.#notionConfigured()) throw new BotError("capability/unavailable");
    const base = authorizeKnowledge(session, libraryId, "notion", action);
    const live = session()!;
    const item = { accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId };
    const row = this.#row(item);
    const binding = live.bindings.find(entry => entry.libraryId === libraryId)!;
    const preference = this.#catalog.get(live, libraryId);
    if (preference && preference.provider !== "notion") throw scopeDenied();
    if (!row || row.provider !== "notion" || binding.connectionId !== row.connection_id || binding.connectionRevision !== row.revision) {
      throw deny("disconnected");
    }
    const secret = this.#open(row);
    if (!secret || secret.expiresAt <= this.#now()) throw deny("disconnected");
    const stored = () => {
      const current = this.#row(item);
      if (!current || current.revision !== row.revision || current.state !== "connected" || this.#closed) throw new Error("notion/disconnected");
    };
    const guard = (needed: "manage" | "read" | "write") => () => {
      const grant = authorizeKnowledge(session, libraryId, "notion", needed);
      if (needed === "write" && (!this.#canWriteNotion(binding)
          || this.#catalog.get(live, libraryId)?.revision !== preference?.revision)) throw scopeDenied();
      if (grant.key !== base.key || grant.turn !== base.turn) throw new Error("scope/denied");
      stored();
    };
    const client = new KnowledgeNotion({
      upstream: this.#upstream!, manage: guard("manage"), read: guard("read"), write: guard("write"), now: this.#now,
      restore: { token: secret.token, expiresAt: secret.expiresAt, roots: secret.roots.map(root => root.rootId) },
      previews: previews ?? this.#slot(item),
      ...this.#tokenLifecycle(item, row, secret),
    });
    return { client, item, row, secret, check: base.check };
  }

  // ---- RPC ---------------------------------------------------------------

  /** Filter on every authorization check, including model calls already in progress during a revoke. */
  #restricted(current: KnowledgeSession): KnowledgeSession {
    return () => {
      const live = current();
      if (!live || live.intranet || !live.bindings.length) return live;
      const bindings = live.bindings.filter(binding => binding.provider !== 'obsidian'
        || !this.#catalog.git(live, binding.libraryId)?.intranet || this.#catalog.get(live, binding.libraryId)?.managed);
      return bindings.length === live.bindings.length ? live : { ...live, bindings };
    };
  }

  async handle(method: BotKnowledgeRpcMethod, session: KnowledgeSession, raw: unknown, hosts?: KnowledgeHosts): Promise<unknown> {
    const request = this.#handle(method, session, raw, hosts);
    this.#active.add(request);
    try { return await request; } finally { this.#active.delete(request); }
  }

  async #handle(method: BotKnowledgeRpcMethod, session: KnowledgeSession, raw: unknown, hosts?: KnowledgeHosts): Promise<unknown> {
    if (!this.enabled) throw new BotError("capability/unavailable");
    const parsed = parseBotKnowledgeRpcArgs(method, raw);
    if (parsed === null) throw new BotError("protocol/args-invalid");
    if (typeof session !== "function") throw scopeDenied();
    session = this.#restricted(session);
    const live = session();
    const args = parsed as { spaceId?: string; libraryId?: string };
    if (!live || live.private !== true || live.capability !== true || live.connectors !== true || live.spaceId !== (args.spaceId ?? "")) {
      throw scopeDenied();
    }
    try {
      if (isBotKnowledgeHubRpcMethod(method)) {
        if (!live.hub || !live.owner) throw scopeDenied();
        const allowed = (id: string) => this.#scope(live.accountId, live.botId)?.spaces.some(space => space.enabled && space.spaceId === id);
        if (method === "bot/knowledge/catalog") {
          const id = this.#catalog.defaultSpace(live);
          return checked({ items: this.#catalog.list(live), notionAvailable: this.#notionConfigured(),
            ...(id && allowed(id) ? { defaultSpaceId: id } : {}) }, parseBotKnowledgeCatalogResponse);
        }
        if (method === "bot/knowledge/default") {
          const { defaultSpaceId } = parsed as BotKnowledgeRpcArgsMap[typeof method];
          if (defaultSpaceId && !allowed(defaultSpaceId)) throw scopeDenied();
          this.#catalog.setDefault(live, defaultSpaceId);
          return checked({ defaultSpaceId }, parseBotKnowledgeDefaultResponse);
        }
        if (method === "bot/knowledge/forget") {
          const { libraryId, expectedRevision } = parsed as BotKnowledgeRpcArgsMap[typeof method];
          return await this.#enqueue(async () => {
            const active = session();
            if (!active?.hub || !active.owner || active.sessionId !== live.sessionId || active.botId !== live.botId
              || active.accountId !== live.accountId || !active.connectors) throw scopeDenied();
            const entry = this.#catalog.get(live, libraryId);
            if (!entry || entry.managed || entry.revision !== expectedRevision || this.#scope(live.accountId, live.botId)?.bindings
              .some(b => b.enabled && b.libraryId === libraryId)) throw deny("conflict");
            this.#catalog.disconnect(live, libraryId);
            this.#invalidate({ ...live, libraryId });
            for (const table of ["knowledge_oauth_flows", "knowledge_connections"]) {
              this.#db.prepare(`DELETE FROM ${table} WHERE account_id=? AND bot_id=? AND library_id=?`)
                .run(live.accountId, live.botId, libraryId);
            }
            return { removed: true };
          });
        }
        if (method === "bot/knowledge/register") {
          const request = parsed as BotKnowledgeRpcArgsMap[typeof method];
          if (request.provider === "notion" && !this.#notionConfigured()) throw new BotError("capability/unavailable");
          if (request.provider === "obsidian") {
            if (request.intranet && !live.intranet) throw scopeDenied();
            parseConnectorBaseUrl(request.remoteUrl, "obsidian");
          }
          const item = await this.#catalog.register(live, request);
          return checked({ item }, parseBotKnowledgeRegisterResponse);
        }
      }
      if (method === "bot/knowledge/list") {
        const items = live.bindings.filter(binding => binding.spaceId === live.spaceId).slice(0, BOT_KNOWLEDGE_MAX_LIBRARIES)
          .map(binding => this.#view(live, binding));
        return checked({ items }, parseBotKnowledgeListResponse);
      }
      const matches = live.bindings.filter(binding => binding.libraryId === args.libraryId && binding.spaceId === live.spaceId);
      if (matches.length !== 1) throw scopeDenied();
      const binding = matches[0]!;
      const library = this.#catalog.get(live, binding.libraryId);
      if (library && library.provider !== binding.provider) throw scopeDenied();
      this.#requireConnection(method, session, binding);
      switch (method) {
        case "bot/knowledge/settings": {
          const request = parsed as BotKnowledgeRpcArgsMap[typeof method];
          authorizeKnowledge(session, binding.libraryId, binding.provider, "manage");
          if (request.mode !== "read" && !binding.actions.includes("write")) throw scopeDenied();
          if (request.autoSync && !binding.actions.includes("sync")) throw scopeDenied();
          const item = this.#catalog.settings(live, request);
          this.#invalidate(binding);
          return checked({ item }, parseBotKnowledgeSettingsResponse);
        }
        case "bot/knowledge/browse": {
          const request = parsed as BotKnowledgeRpcArgsMap[typeof method];
          if (binding.provider === "notion") {
            if (request.prefix) throw deny("unsupported");
            const { client } = this.#notion(session, binding.libraryId, "read");
            const page = await client.browse(request.cursor);
            return checked({ items: page.items.map(p => ({ kind: "note", ref: p.id, title: cleanTitle(p.title) })),
              ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), freshness: "fresh" }, parseBotKnowledgeBrowseResponse);
          }
          if (!request.cursor) await this.#refreshIfDue(session, binding);
          return checked(await this.#node.browse(session, binding.libraryId, request), parseBotKnowledgeBrowseResponse);
        }
        case "bot/knowledge/status":
          return await this.#status(session, binding, hosts);
        case "bot/knowledge/pull":
          return await this.#pull(session, binding, parsed as BotKnowledgePullArgs, hosts);
        case "bot/knowledge/preview":
          return await this.#draft(session, binding, parsed as BotKnowledgePreviewArgs, hosts);
        case "bot/knowledge/confirm":
        case "bot/knowledge/receipt": {
          const request = parsed as BotKnowledgeRpcArgsMap[typeof method];
          if (live.threadId !== request.threadId) throw scopeDenied();
          const grant = this.#writing(session, binding);
          if (method === "bot/knowledge/receipt") {
            const receipt = this.#operations.receipt(binding, live.threadId, request.previewId);
            if (!receipt) throw deny("preview");
            return receipt;
          }
          const response = await this.#operations.confirm(binding, live.threadId, request.previewId,
            "decision" in request && request.decision === "approve", grant, draft => this.#publish(session, binding, draft, hosts));
          grant.check();
          return response;
        }
        case "bot/knowledge/connection":
          return await this.#connectionRpc(session, binding, parsed as BotKnowledgeRpcArgsMap[typeof method]);
        case "bot/knowledge/roots":
          return await this.#roots(session, binding, parsed as BotKnowledgeRpcArgsMap[typeof method]);
        case "bot/knowledge/roots/select":
          return await this.#selectRoots(session, binding, parsed as BotKnowledgeRpcArgsMap[typeof method]);
        case "bot/knowledge/query":
          return await this.#query(session, binding, parsed as BotKnowledgeRpcArgsMap[typeof method]);
        case "bot/knowledge/sync":
          return await this.#sync(session, binding);
        case "bot/knowledge/template/preview":
          return await this.#preview(session, binding, parsed as BotKnowledgeRpcArgsMap[typeof method]);
        case "bot/knowledge/template/confirm":
          return await this.#confirm(session, binding, parsed as BotKnowledgeRpcArgsMap[typeof method]);
        default:
          throw new BotError("protocol/args-invalid");
      }
    } catch (error) {
      throw asBotError(error);
    }
  }

  /**
   * Separates "authorized but not connected yet" from real authorization failures. Every grant field
   * except the live connection flag is checked with the unchanged `authorizeKnowledge` (failures stay
   * `scope/denied`); a library that is merely unconnected, revoked upstream, unsynced or waiting for
   * roots then answers `knowledge/<reason>` so the App can prompt instead of dropping the space.
   * The relaxed copy only chooses the error; every operation still authorizes the real session.
   */
  #requireConnection(method: BotKnowledgeRpcMethod, session: KnowledgeSession, binding: KnowledgeBinding) {
    const live = session()!;
    const item = { accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId: binding.libraryId };
    const probe = (action: KnowledgeAction) => {
      const connected: KnowledgeSession = () => {
        const current = session();
        return current && { ...current, bindings: current.bindings.map(entry =>
          entry.libraryId === binding.libraryId ? { ...entry, connected: true } : entry) };
      };
      authorizeKnowledge(connected, binding.libraryId, binding.provider, action);
    };
    if (binding.provider === "notion") {
      const action: Partial<Record<BotKnowledgeRpcMethod, KnowledgeAction>> = {
        "bot/knowledge/query": "read", "bot/knowledge/template/preview": "write", "bot/knowledge/template/confirm": "manage",
        "bot/knowledge/roots": "manage", "bot/knowledge/roots/select": "manage",
      };
      const needed = action[method];
      if (!needed || !this.#notionConfigured()) return;
      probe(needed);
      const row = this.#row(item);
      if (!row || row.provider !== "notion" || row.state === "unconnected") throw deny("disconnected");
      if (row.state === "revoked") throw deny("denied");
      const secret = this.#open(row);
      if (!secret || secret.expiresAt <= this.#now()) throw deny("disconnected");
      if (!secret.roots.length && (method === "bot/knowledge/query" || method === "bot/knowledge/template/preview")) throw deny("select-roots");
      return;
    }
    if (method !== "bot/knowledge/query" && method !== "bot/knowledge/sync") return;
    // Unlisted accounts and Bots see an unconfigured library, never an authorization hint.
    if (!this.#library(binding.libraryId, live.accountId, live.botId)) throw new BotError("capability/unavailable");
    probe(method === "bot/knowledge/sync" ? "sync" : "read");
    if (method === "bot/knowledge/query") {
      const attached = this.#attached.get(rowKey(item));
      if (!attached || !this.#node.describe(attached.key).verified) throw deny("unverified");
    }
  }

  #liveView(session: KnowledgeSession, libraryId: string): BotKnowledgeLibraryView {
    const live = session();
    const binding = live?.bindings.find(entry => entry.libraryId === libraryId && entry.spaceId === live.spaceId);
    if (!live || !binding) throw scopeDenied();
    return this.#view(live, binding);
  }

  async #connectionRpc(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgeRpcArgsMap["bot/knowledge/connection"]) {
    const live = session()!;
    const respond = (value: { library: BotKnowledgeLibraryView; authUrl?: string }) => checked(value, parseBotKnowledgeConnectionResponse);
    if (args.action === "view") {
      if (binding.provider === "notion" && this.#notionConfigured()) this.#adoptPending(session, binding);
      return respond({ library: this.#liveView(session, binding.libraryId) });
    }
    if (binding.provider === "obsidian" && live.hub && live.owner && args.action === "disconnect") {
      authorizeKnowledge(session, binding.libraryId, "obsidian", "manage");
      await this.#enqueue(async () => {
        authorizeKnowledge(session, binding.libraryId, "obsidian", "manage");
        this.#catalog.disconnect(live, binding.libraryId);
        this.#invalidate(binding);
        this.#db.prepare(`DELETE FROM knowledge_connections WHERE account_id=? AND bot_id=? AND library_id=? AND provider='obsidian'`)
          .run(live.accountId, live.botId, binding.libraryId);
        await this.#apply([...this.#policies.values()]);
      });
      return respond({ library: this.#liveView(session, binding.libraryId) });
    }
    if (binding.provider !== "notion") throw deny("unsupported");
    if (!this.#notionConfigured()) throw new BotError("capability/unavailable");
    authorizeKnowledge(session, binding.libraryId, "notion", "manage");
    const item = { accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId: binding.libraryId };
    if (args.action === "disconnect") {
      this.#clearNotion(item, "unconnected");
      return respond({ library: this.#liveView(session, binding.libraryId) });
    }
    const notion = this.#config!.notion!;
    const row = this.#row(item);
    if (row && row.provider !== "notion") throw deny("conflict");
    const start = randomBytes(32).toString("base64url");
    const now = this.#now();
    // One flow per library; a new connect supersedes any earlier start link, callback or pending token.
    const storage = this.#storage(item);
    this.#db.prepare("DELETE FROM knowledge_oauth_flows WHERE expires_at <= ? OR (account_id = ? AND bot_id = ? AND (space_id = ? OR ? = '') AND library_id = ?)")
      .run(now, item.accountId, item.botId, storage.spaceId, storage.spaceId, item.libraryId);
    const flow: FlowRow = {
      flow_id: randomUUID(), session_hash: sha256(live.sessionId), account_id: item.accountId, bot_id: item.botId,
      space_id: item.spaceId, library_id: item.libraryId, binding_revision: binding.bindingRevision,
      connection_revision: row?.revision ?? 0, stage: "issued", cookie_hash: null, sealed: null, expires_at: now + notion.stateTtlMs,
    };
    const verifier = notion.pkce ? this.#sealFlow(flow, "verifier", { verifier: randomBytes(32).toString("base64url") }) : null;
    this.#db.prepare(`INSERT INTO knowledge_oauth_flows (flow_id, start_hash, session_hash, account_id, bot_id, space_id, library_id,
        binding_revision, connection_revision, stage, sealed, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?)`)
      .run(flow.flow_id, sha256(start), flow.session_hash, flow.account_id, flow.bot_id, flow.space_id, flow.library_id,
        flow.binding_revision, flow.connection_revision, verifier, flow.expires_at);
    const url = new URL(KNOWLEDGE_NOTION_START_PATH, notion.redirectUri);
    url.searchParams.set("state", start);
    this.#log("knowledge.notion.authorize", { libraryId: item.libraryId });
    return respond({ library: this.#view(live, binding), authUrl: url.href });
  }

  /**
   * A completed callback only parks a sealed token. It becomes the connection when the same App
   * login session that issued the start link views the connection again; any other session, an
   * expired flow, a changed binding or connection revision, or a lost `manage` grant discards it.
   */
  #adoptPending(session: KnowledgeSession, binding: KnowledgeBinding) {
    const live = session();
    if (!live) return;
    const item = { accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId: binding.libraryId };
    const flow = this.#db.prepare(`DELETE FROM knowledge_oauth_flows WHERE account_id = ? AND bot_id = ? AND space_id = ? AND library_id = ?
      AND stage = 'pending' RETURNING *`).get(item.accountId, item.botId, item.spaceId, item.libraryId) as FlowRow | undefined;
    if (!flow) return;
    let manage = false;
    try { authorizeKnowledge(session, binding.libraryId, "notion", "manage"); manage = true; } catch { /* discarded below */ }
    const secret = this.#openFlow<{ token: string; expiresAt: number }>(flow, "pending");
    const sameSession = safeEqual(flow.session_hash, sha256(live.sessionId));
    if (!manage || !sameSession || !secret || flow.expires_at <= this.#now() || secret.expiresAt <= this.#now() ||
        binding.bindingRevision !== flow.binding_revision || !this.#flowCurrent(flow)) {
      this.#log("knowledge.notion.pending", { libraryId: item.libraryId, outcome: "discarded" });
      return;
    }
    const revision = this.#writeRow(item, "notion", flow.connection_revision, {
      state: "connected", secret: { token: secret.token, expiresAt: secret.expiresAt, roots: [] },
    });
    this.#log("knowledge.notion.pending", { libraryId: item.libraryId, outcome: revision === undefined ? "discarded" : "connected" });
  }

  async #roots(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgeRpcArgsMap["bot/knowledge/roots"]) {
    if (binding.provider !== "notion") throw deny("unsupported");
    const { client } = this.#notion(session, binding.libraryId, "manage");
    const result = await client.candidates(args.cursor);
    const items = result.items.filter(entry => isBotSpaceId(entry.id)).map(entry => ({ rootId: entry.id, title: cleanTitle(entry.title) }));
    const nextCursor = result.nextCursor !== null && /^[\w.:@+/=-]{1,512}$/.test(result.nextCursor) ? result.nextCursor : undefined;
    if (result.nextCursor !== null && nextCursor === undefined) throw deny("truncated");
    return checked({ items, ...(nextCursor ? { nextCursor } : {}) }, parseBotKnowledgeRootsResponse);
  }

  async #selectRoots(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgeRpcArgsMap["bot/knowledge/roots/select"]) {
    if (binding.provider !== "notion") throw deny("unsupported");
    if (args.expectedRevision !== binding.bindingRevision) throw deny("conflict");
    const { client, item, row } = this.#notion(session, binding.libraryId, "manage");
    const verified = await client.selectRoots(args.rootIds);
    const roots = verified.map(entry => ({ rootId: entry.id, title: cleanTitle(entry.title) }));
    const current = this.#row(item);
    const secret = current?.revision === row.revision ? this.#open(current) : undefined;
    if (!secret) throw deny("conflict");
    if (this.#writeRow(item, "notion", row.revision, { state: "connected", secret: { ...secret, roots } }) === undefined) throw deny("conflict");
    this.#log("knowledge.notion.roots", { libraryId: item.libraryId, count: roots.length });
    return checked({ library: this.#liveView(session, binding.libraryId) }, parseBotKnowledgeSelectRootsResponse);
  }

  async #query(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgeRpcArgsMap["bot/knowledge/query"]) {
    const result = await this.#read(session, binding.libraryId, binding.provider, args.query !== undefined ? { query: args.query } : { ref: args.ref! });
    return checked({ items: result.items, freshness: result.freshness,
      ...(result.lastSyncedAt !== undefined ? { lastSyncedAt: result.lastSyncedAt } : {}) }, parseBotKnowledgeQueryResponse);
  }

  /** Shared by RPC and tools. Items are already shaped for the wire. */
  async #read(session: KnowledgeSession, libraryId: string, provider: KnowledgeProvider, request: { query: string } | { ref: string }) {
    if (provider === "notion") {
      const { client } = this.#notion(session, libraryId, "read");
      if ("query" in request) {
        const hits = await client.search(request.query);
        return { items: hits.slice(0, 100).map(hit => ({ ref: hit.id, title: cleanTitle(hit.title) })), freshness: "fresh" as const };
      }
      if (!isBotSpaceId(request.ref)) throw deny("denied");
      const found = await client.readPage(request.ref);
      const content = cleanText(found.text, 65_536);
      return { items: [{ ref: found.id, title: cleanTitle(found.title), content: content.text, truncated: content.truncated }],
        freshness: "fresh" as const };
    }
    const live = session();
    if (!live) throw scopeDenied();
    if (!this.#library(libraryId, live.accountId, live.botId)) throw new BotError("capability/unavailable");
    const binding = live.bindings.find(entry => entry.libraryId === libraryId);
    if (binding) await this.#refreshIfDue(session, binding);
    let result;
    try {
      result = await this.#node.query(session, libraryId, "query" in request ? { query: request.query } : { path: request.ref });
    } catch (error) {
      this.#noteObsidianError(live, libraryId, error);
      throw error;
    }
    const items: BotKnowledgeItem[] = [];
    for (const entry of result.items as Array<{ path: string; content?: string; snippet?: string; truncated?: boolean }>) {
      if (!isBotKnowledgeRef(entry.path) || items.length >= 100) continue;
      const title = cleanTitle(entry.path.split("/").at(-1)!.replace(/\.md$/i, ""));
      if (entry.content !== undefined) {
        const content = cleanText(entry.content, 65_536);
        items.push({ ref: entry.path, title, content: content.text, truncated: Boolean(entry.truncated) || content.truncated });
      } else {
        items.push({ ref: entry.path, title, snippet: cleanText(entry.snippet ?? "", 4096).text });
      }
    }
    return { items, freshness: result.stale ? "stale" as const : "fresh" as const, lastSyncedAt: Math.max(0, Math.floor(result.lastSyncedAt)) };
  }

  #noteObsidianError(live: NonNullable<ReturnType<KnowledgeSession>>, libraryId: string, error: unknown) {
    const attached = this.#attached.get(rowKey({ accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId }));
    if (!attached || !(error instanceof ObsidianVaultError)) return;
    if (error.code === "authentication-failed") this.#obsidian.set(attached.key, { kind: "revoked" });
    else if (error.code !== "offline") this.#obsidian.set(attached.key, { kind: "error", reason: obsidianReason(error.code) });
  }

  #verified(binding: KnowledgeBinding) {
    const attached = this.#attached.get(rowKey(binding));
    return attached ? this.#node.describe(attached.key).verified : undefined;
  }

  async #refreshIfDue(session: KnowledgeSession, binding: KnowledgeBinding) {
    if (!binding.actions.includes("sync") || !this.#catalog.get(binding, binding.libraryId)?.autoSync) return;
    const verified = this.#verified(binding);
    if (!verified || verified.stale || this.#now() - verified.lastSyncedAt > 60_000) await this.#sync(session, binding);
  }

  async #sync(session: KnowledgeSession, binding: KnowledgeBinding) {
    if (binding.provider !== "obsidian") throw deny("unsupported");
    const live = session()!;
    const config = this.#library(binding.libraryId, live.accountId, live.botId);
    if (!config) throw new BotError("capability/unavailable");
    const item = { accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId: binding.libraryId };
    if (!this.#attached.has(rowKey(item))) {
      // A failed attachment (e.g. DNS) is retried on the owner's explicit request only.
      const trusted = this.#binding(item);
      if (!trusted || trusted.provider !== "obsidian") throw scopeDenied();
      await this.#enqueue(async () => {
        if (!this.#attached.has(rowKey(item)) && this.#binding(item) === trusted) await this.#attach(item, trusted, config);
      }).catch(() => { /* recorded by #attach; reported below as knowledge/<reason> */ });
      if (!this.#attached.has(rowKey(item))) throw deny(this.#view(live, binding).reason ?? "unavailable");
    }
    // The real session must now be authorized, including the live connection flag.
    authorizeKnowledge(session, binding.libraryId, "obsidian", "sync");
    const attached = this.#attached.get(rowKey(item))!;
    let status: "updated" | "unchanged" | "offline" | "conflict";
    try {
      const receipt = await this.#node.sync(session, binding.libraryId);
      if (receipt.status === "conflict") {
        this.#obsidian.set(attached.key, { kind: "conflict" });
        status = "conflict";
      } else {
        this.#obsidian.set(attached.key, { kind: "ok" });
        status = receipt.status === "synced" ? "updated" : receipt.status;
      }
    } catch (error) {
      this.#noteObsidianError(live, binding.libraryId, error);
      this.#operations.event(binding, "failed");
      throw error;
    }
    this.#operations.event(binding, status, this.#verified(binding)?.commit);
    return checked({ status, library: this.#liveView(session, binding.libraryId) }, parseBotKnowledgeSyncResponse);
  }

  #hostTarget(binding: KnowledgeBinding): KnowledgeHostTarget {
    const { accountId, botId, spaceId, libraryId } = binding;
    const repository = this.#library(libraryId, accountId, botId);
    if (!repository || binding.provider !== "obsidian") throw scopeDenied();
    return { accountId, botId, spaceId, libraryId, branch: repository.branch, remoteHash: sha256(repository.remoteUrl),
      ...(repository.notesSubdir ? { notesSubdir: repository.notesSubdir } : {}) };
  }

  #hostRevision(session: KnowledgeSession, hosts: KnowledgeHosts | undefined, hostId: string) {
    if (!hosts || !session()?.hostIds?.includes(hostId)) throw scopeDenied();
    const entry = hosts.list().find(h => h.hostId === hostId);
    if (!entry) throw scopeDenied();
    return entry.revision;
  }

  async #status(session: KnowledgeSession, binding: KnowledgeBinding, hosts?: KnowledgeHosts) {
    const grant = authorizeKnowledge(session, binding.libraryId, "obsidian", "read");
    const target = this.#hostTarget(binding);
    const allowed = session()?.hostIds ?? [];
    const candidates = hosts?.list().filter(h => allowed.includes(h.hostId)) ?? [];
    const replies: BotKnowledgeStatusResponse["hosts"][number][] = [];
    const remotes = new Set<string>();
    const signal = AbortSignal.timeout(10_000);
    // Avoid dialing the entire fleet at once. A missing probe never counts as a synchronized PC.
    let index = 0;
    const worker = async () => {
      while (index < candidates.length) {
        const i = index++;
        const { hostId, label, revision } = candidates[i]!;
        const view = { hostId, label: cleanTitle(label) || hostId };
        const check = () => {
          grant.check();
          if (this.#hostRevision(session, hosts, hostId) !== revision) throw scopeDenied();
        };
        if (signal.aborted) { replies[i] = { ...view, state: "unknown" }; continue; }
        check();
        const result = await hosts!.call(hostId, { ...target, action: "status" }, signal, check).catch(() => undefined);
        check();
        if (result?.remoteCommit) remotes.add(result.remoteCommit);
        const state = !result ? "offline" : result.state === "dirty" ? "dirty" : result.state === "conflict" ? "conflict"
          : result.state !== "clean" || !result.remoteCommit ? "unknown" : result.commit === result.remoteCommit ? "current" : "behind";
        replies[i] = { ...view, state, ...(result?.commit ? { commit: result.commit } : {}) };
      }
    };
    const probes = Array.from({ length: Math.min(4, candidates.length) }, worker);
    if (binding.actions.includes("sync")) {
      probes.push(this.#node.remoteHead(session, binding.libraryId, signal).then(commit => {
        remotes.add(commit);
      }, error => {
        grant.check();
        this.#noteObsidianError(session()!, binding.libraryId, error);
      }));
    }
    await Promise.all(probes);
    grant.check();
    const head = this.#verified(binding);
    const latest = remotes.size === 1 ? [...remotes][0] : undefined;
    if (remotes.size > 1) for (const [index, host] of replies.entries()) {
      if (host.state === "current" || host.state === "behind") replies[index] = { ...host, state: "unknown" };
    }
    return checked({ hosts: replies, events: this.#operations.events(binding), ...(latest ? { remoteCommit: latest } : {}),
      ...(head ? { botCommit: head.commit, lastSyncedAt: head.lastSyncedAt } : {}) }, parseBotKnowledgeStatusResponse);
  }

  #writing(session: KnowledgeSession, binding: KnowledgeBinding) {
    if (!session()?.hub || !session()?.owner) throw scopeDenied();
    const grants = (["manage", "read", "write", ...(binding.provider === "obsidian" ? ["sync"] as const : [])] as const)
      .map(action => authorizeKnowledge(session, binding.libraryId, binding.provider, action));
    return { key: grants[0]!.key, turn: grants[0]!.turn, check: () => {
      if (this.#closed) throw scopeDenied();
      for (const grant of grants) grant.check();
    } };
  }

  async #pull(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgePullArgs, hosts?: KnowledgeHosts) {
    const grant = this.#writing(session, binding);
    const { hostId, baseVersion } = args;
    const revision = this.#hostRevision(session, hosts, hostId);
    const check = () => {
      grant.check();
      if (this.#hostRevision(session, hosts, hostId) !== revision) throw scopeDenied();
      const head = this.#verified(binding);
      if (!head || head.stale || head.commit !== baseVersion) throw deny("conflict");
    };
    check();
    const response = await hosts!.call(hostId, { ...this.#hostTarget(binding), action: "pull", baseVersion },
      AbortSignal.timeout(40_000), check).catch(() => undefined);
    grant.check();
    const result = response?.state === "pulled" && response.commit === baseVersion ? { state: "pulled", commit: baseVersion }
      : { state: response?.state === "conflict" || response?.state === "failed" ? response.state : "unknown" };
    this.#operations.event(binding, result.state, result.commit);
    return checked(result, parseBotKnowledgePullResponse);
  }

  async #draft(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgePreviewArgs, hosts?: KnowledgeHosts) {
    const { libraryId, ref, title, text, hostId } = args;
    if (session()?.threadId !== args.threadId) throw scopeDenied();
    const grant = this.#writing(session, binding);
    const item = this.#catalog.get(binding, libraryId);
    if (!item || item.mode === "read" || (item.mode === "dsh") !== Boolean(hostId)) throw scopeDenied();
    const check = () => {
      grant.check();
      if (this.#catalog.get(binding, libraryId)?.revision !== item.revision) throw deny("conflict");
    };
    let previewId: string = randomUUID();
    let baseVersion: string;
    let notion: NotionPreviewSlot | undefined;
    let hostRevision: string | undefined;
    if (binding.provider === "notion") {
      notion = {};
      const { client, secret } = this.#notion(session, libraryId, "write", notion);
      if (!secret.roots.some(root => root.rootId === ref)) throw scopeDenied();
      const draft = await client.previewTemplate(ref, title, text);
      if (!notion.value || draft.text !== text || draft.title !== title) throw deny("preview");
      previewId = draft.previewId;
      baseVersion = sha256(JSON.stringify([binding.connectionRevision, notion.value.revision, notion.value.targetVersion]));
    } else {
      if (!isKnowledgeNotePath(ref, item.notesSubdir)) throw deny("denied");
      const head = this.#verified(binding);
      if (!head || head.stale) throw deny(head ? "offline" : "unverified");
      baseVersion = head.commit;
      if (hostId) {
        hostRevision = this.#hostRevision(session, hosts, hostId);
        const reply = await hosts!.call(hostId, { ...this.#hostTarget(binding), action: "prepare", operationId: previewId, ref, text,
          baseVersion }, AbortSignal.timeout(30_000), check);
        if (this.#hostRevision(session, hosts, hostId) !== hostRevision || reply.state !== "ready" || reply.commit !== baseVersion) {
          throw deny(reply.state === "unknown" ? "unknown" : "conflict");
        }
      }
    }
    check();
    const preview = parseBotKnowledgePreviewResponse({ previewId, libraryId, ref, title, text, mode: item.mode, baseVersion,
      expiresAt: this.#now() + 300_000, ...(hostId ? { hostId } : {}) });
    if (!preview) throw deny("preview");
    return this.#operations.stage({ preview, accountId: binding.accountId, botId: binding.botId,
      grant: grant.key, turn: grant.turn, settings: item.revision,
      ...(hostRevision ? { hostRevision } : {}), ...(notion ? { notion } : {}) });
  }

  async #publish(session: KnowledgeSession, binding: KnowledgeBinding, draft: KnowledgeDraft,
    hosts?: KnowledgeHosts): Promise<BotKnowledgeConfirmResponse> {
    const { previewId, libraryId, hostId, baseVersion, mode, ref, text, expiresAt } = draft.preview;
    const grant = this.#writing(session, binding);
    const check = () => {
      grant.check();
      const item = this.#catalog.get(binding, libraryId);
      if (this.#now() >= expiresAt || !item || item.revision !== draft.settings || item.mode !== mode
        || (hostId && this.#hostRevision(session, hosts, hostId) !== draft.hostRevision)) throw deny("preview");
    };
    check();
    if (binding.provider === "notion") {
      if (!draft.notion) throw deny("preview");
      const { client } = this.#notion(session, libraryId, "write", draft.notion);
      try {
        const page = await client.confirmTemplate(previewId, check);
        return { previewId, state: "written", pageId: page.id };
      } catch (error) {
        const reason = reasonOf(error);
        if (reason === "scope") throw scopeDenied();
        return { previewId, state: reason === "unknown" ? "unknown" : reason === "conflict" || reason === "preview" ? "conflict" : "failed" };
      }
    }
    const head = this.#verified(binding);
    if (!head || head.stale || head.commit !== baseVersion) return { previewId, state: "conflict" };
    const config = this.#library(libraryId, binding.accountId, binding.botId);
    if (!config) throw scopeDenied();
    const signal = AbortSignal.timeout(60_000);
    let commit: string;
    if (hostId) {
      const request = { ...this.#hostTarget(binding), operationId: previewId, ref, text, baseVersion };
      let reply = await hosts!.call(hostId, { ...request, action: "confirm" }, signal, check).catch(() => undefined);
      if (!reply || reply.state === "unknown") {
        check();
        reply = await hosts!.call(hostId, { ...request, action: "receipt" }, AbortSignal.timeout(10_000), check).catch(() => undefined);
      }
      if (reply?.state !== "pushed") return { previewId, state: reply?.state === "conflict" || reply?.state === "failed" ? reply.state : "unknown" };
      commit = reply.commit;
    } else {
      if (mode !== "bot" || this.#catalog.get(binding, libraryId)?.managed) throw scopeDenied();
      const remote = await this.#remote(config);
      check();
      const result = await writeKnowledgeNote({ ...this.#gitOptions(config), remote, check }, { ref, text, baseVersion, previewId }, signal);
      if (result.state !== "pushed" || !result.commit) return { previewId, state: result.state === "pushed" ? "unknown" : result.state,
        ...(result.state === "unknown" && result.commit ? { commit: result.commit } : {}) };
      commit = result.commit;
    }
    // A push receipt is not proof that the replica (or another PC) has fetched this commit.
    try {
      grant.check();
      const sync = await this.#sync(session, binding);
      if ((sync.status === "updated" || sync.status === "unchanged") && this.#verified(binding)?.commit === commit) {
        return { previewId, state: "indexed", commit };
      }
    } catch { /* preserve the confirmed push even when refresh fails */ }
    return { previewId, state: "pushed", commit };
  }

  async #preview(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgeRpcArgsMap["bot/knowledge/template/preview"]) {
    if (binding.provider !== "notion") throw deny("unsupported");
    // Owner action: needs manage as well as write before anything is drafted.
    authorizeKnowledge(session, binding.libraryId, "notion", "manage");
    const { client } = this.#notion(session, binding.libraryId, "write");
    const template = TEMPLATES[args.template];
    const draft = await client.previewTemplate(args.parentId, template.title, template.text);
    return checked({ previewId: draft.previewId, parentId: draft.parentId, title: draft.title, text: draft.text },
      parseBotKnowledgeTemplatePreviewResponse);
  }

  async #confirm(session: KnowledgeSession, binding: KnowledgeBinding, args: BotKnowledgeRpcArgsMap["bot/knowledge/template/confirm"]) {
    if (binding.provider !== "notion") throw deny("unsupported");
    const { client } = this.#notion(session, binding.libraryId, "manage");
    const respond = (value: { state: "written" | "cancelled" | "unknown"; pageId?: string }) =>
      checked(value, parseBotKnowledgeTemplateConfirmResponse);
    if (args.decision === "cancel") {
      client.cancelTemplate(args.previewId);
      return respond({ state: "cancelled" });
    }
    try {
      const created = await client.confirmTemplate(args.previewId);
      return respond(isBotSpaceId(created.id) ? { state: "written", pageId: created.id } : { state: "unknown" });
    } catch (error) {
      if ((error as Error).message === "notion/unknown") return respond({ state: "unknown" });
      throw error;
    }
  }

  // ---- OAuth start and callback ------------------------------------------

  #flowAad(flow: FlowRow, kind: "verifier" | "pending") {
    return Buffer.from(JSON.stringify(["cetus-knowledge-oauth-v1", kind, flow.flow_id, flow.session_hash, flow.account_id, flow.bot_id,
      flow.space_id, flow.library_id, flow.binding_revision, flow.connection_revision]));
  }

  #sealFlow(flow: FlowRow, kind: "verifier" | "pending", value: object): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(this.#flowAad(flow, kind));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  }

  #openFlow<T>(flow: FlowRow, kind: "verifier" | "pending"): T | undefined {
    if (flow.sealed === null) return undefined;
    try {
      const bytes = Buffer.from(flow.sealed, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
      decipher.setAAD(this.#flowAad(flow, kind));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      try { return JSON.parse(plaintext.toString("utf8")) as T; }
      finally { plaintext.fill(0); }
    } catch {
      return undefined;
    }
  }

  /** The flow still matches the live signed grant (`manage`, same binding revision) and the stored connection revision. */
  #flowCurrent(flow: FlowRow): boolean {
    const item = { accountId: flow.account_id, botId: flow.bot_id, spaceId: flow.space_id, libraryId: flow.library_id };
    const binding = this.#binding(item);
    const stored = this.#row(item);
    return Boolean(binding && binding.provider === "notion" && binding.actions.includes("manage") &&
      binding.bindingRevision === flow.binding_revision && (stored?.revision ?? 0) === flow.connection_revision &&
      (!stored || stored.provider === "notion") && !this.#closed);
  }

  #dropFlow(flow: FlowRow, outcome: string) {
    this.#db.prepare("DELETE FROM knowledge_oauth_flows WHERE flow_id = ?").run(flow.flow_id);
    this.#log("knowledge.notion.callback", { libraryId: flow.library_id, outcome });
  }

  /**
   * `GET /oauth/notion/start?state=<start>`: the App opens this link from the connect response. It is
   * single use; it sets a short-lived HttpOnly cookie on `/oauth/notion` and redirects (302) to the
   * upstream consent page with a fresh upstream state (and the PKCE challenge when enabled).
   */
  async handleOAuthStart(url: URL): Promise<KnowledgeOAuthResult> {
    if (!this.#notionConfigured() || url.pathname !== KNOWLEDGE_NOTION_START_PATH) return page(404, "页面不存在。");
    const starts = url.searchParams.getAll("state");
    const start = starts[0];
    if (starts.length !== 1 || !start || !TOKEN.test(start) || [...url.searchParams.keys()].some(key => key !== "state")) {
      return page(400, "连接链接无效。请回到 Cetus App 重新连接。");
    }
    const cookie = randomBytes(32).toString("base64url");
    const upstreamState = randomBytes(32).toString("base64url");
    const flow = this.#db.prepare(`UPDATE knowledge_oauth_flows SET start_hash = NULL, stage = 'started', state_hash = ?, cookie_hash = ?
      WHERE start_hash = ? AND stage = 'issued' RETURNING *`).get(sha256(upstreamState), sha256(cookie), sha256(start)) as FlowRow | undefined;
    if (!flow) return page(400, "连接链接无效或已使用。请回到 Cetus App 重新连接。");
    const remaining = flow.expires_at - this.#now();
    if (remaining <= 0) {
      this.#dropFlow(flow, "expired");
      return page(400, "连接链接已过期。请回到 Cetus App 重新连接。");
    }
    if (!this.#flowCurrent(flow)) {
      this.#dropFlow(flow, "rejected");
      return page(409, "授权已失效。请回到 Cetus App 重新连接。");
    }
    const notion = this.#config!.notion!;
    const target = new URL(notion.authorizeUrl);
    target.searchParams.set("client_id", notion.clientId);
    target.searchParams.set("response_type", "code");
    target.searchParams.set("owner", "user");
    target.searchParams.set("redirect_uri", notion.redirectUri);
    target.searchParams.set("state", upstreamState);
    if (notion.pkce) {
      const sealed = this.#openFlow<{ verifier: string }>(flow, "verifier");
      if (!sealed || !TOKEN.test(sealed.verifier)) {
        this.#dropFlow(flow, "rejected");
        return page(409, "授权已失效。请回到 Cetus App 重新连接。");
      }
      target.searchParams.set("code_challenge", createHash("sha256").update(sealed.verifier).digest("base64url"));
      target.searchParams.set("code_challenge_method", "S256");
    }
    this.#log("knowledge.notion.start", { libraryId: flow.library_id });
    const maxAge = Math.max(1, Math.floor(remaining / 1000));
    return page(302, "正在跳转到 Notion。", {
      location: target.href,
      "set-cookie": `${KNOWLEDGE_NOTION_COOKIE}=${cookie}; Max-Age=${maxAge}; Path=/oauth/notion; HttpOnly; Secure; SameSite=Lax`,
    });
  }

  /**
   * `GET /oauth/notion/callback?state&code|error` with the request `Cookie` header. The flow cookie set
   * by {@link handleOAuthStart} must match. A good callback only parks the sealed token as pending;
   * the initiating App session adopts it on its next `bot/knowledge/connection {action:"view"}`.
   */
  async handleOAuthCallback(url: URL, request: { readonly cookie?: string } = {}): Promise<KnowledgeOAuthResult> {
    if (!this.#notionConfigured() || url.pathname !== KNOWLEDGE_NOTION_CALLBACK_PATH) return page(404, "页面不存在。");
    const clear = { "set-cookie": `${KNOWLEDGE_NOTION_COOKIE}=; Max-Age=0; Path=/oauth/notion; HttpOnly; Secure; SameSite=Lax` };
    const params = url.searchParams;
    const states = params.getAll("state");
    const codes = params.getAll("code");
    const errors = params.getAll("error");
    const state = states[0];
    if (states.length !== 1 || !state || !TOKEN.test(state) || codes.length + errors.length !== 1) {
      return page(400, "授权链接无效。请回到 Cetus App 重新连接。", clear);
    }
    const flow = this.#db.prepare(`UPDATE knowledge_oauth_flows SET state_hash = NULL WHERE state_hash = ? AND stage = 'started' RETURNING *`)
      .get(sha256(state)) as FlowRow | undefined;
    if (!flow) return page(400, "授权链接无效或已使用。请回到 Cetus App 重新连接。", clear);
    const presented = flowCookie(request?.cookie);
    if (!presented || !flow.cookie_hash || !safeEqual(sha256(presented), flow.cookie_hash)) {
      this.#dropFlow(flow, "cookie-mismatch");
      return page(400, "请在发起连接的同一浏览器中完成授权。请回到 Cetus App 重新连接。", clear);
    }
    if (flow.expires_at <= this.#now()) {
      this.#dropFlow(flow, "expired");
      return page(400, "授权链接已过期。请回到 Cetus App 重新连接。", clear);
    }
    if (errors.length) {
      this.#dropFlow(flow, "declined");
      return page(400, "授权未完成。可以回到 Cetus App 重新连接。", clear);
    }
    const code = codes[0]!;
    if (code.length < 1 || code.length > 1024 || /[\s\p{Cc}]/u.test(code) || !this.#flowCurrent(flow)) {
      this.#dropFlow(flow, "rejected");
      return page(409, "授权已失效。请回到 Cetus App 重新连接。", clear);
    }
    let verifier: string | undefined;
    if (this.#config!.notion!.pkce) {
      verifier = this.#openFlow<{ verifier: string }>(flow, "verifier")?.verifier;
      if (!verifier) {
        this.#dropFlow(flow, "rejected");
        return page(409, "授权已失效。请回到 Cetus App 重新连接。", clear);
      }
    }
    let result: { token: string; expiresAt: number };
    try {
      result = await this.#upstream!.exchange(code, verifier);
    } catch {
      this.#dropFlow(flow, "exchange-failed");
      return page(502, "暂时无法完成授权。请回到 Cetus App 重新连接。", clear);
    }
    if (!this.#flowCurrent(flow) || typeof result?.token !== "string" || !result.token.trim() || result.token.length > 4096 ||
        !Number.isFinite(result.expiresAt) || result.expiresAt <= this.#now()) {
      this.#dropFlow(flow, "rejected");
      return page(409, "授权已失效。请回到 Cetus App 重新连接。", clear);
    }
    const pending = { ...flow, stage: "pending" as const };
    const parked = this.#db.prepare(`UPDATE knowledge_oauth_flows SET stage = 'pending', cookie_hash = NULL, sealed = ?, expires_at = ?
      WHERE flow_id = ? AND stage = 'started'`)
      .run(this.#sealFlow(pending, "pending", { token: result.token, expiresAt: result.expiresAt }),
        this.#now() + this.#config!.notion!.stateTtlMs, flow.flow_id);
    if (Number(parked.changes) !== 1) return page(409, "授权已失效。请回到 Cetus App 重新连接。", clear);
    this.#log("knowledge.notion.callback", { libraryId: flow.library_id, outcome: "pending" });
    return page(200, "授权已完成。请返回 Cetus App 完成连接。", clear);
  }

  // ---- tools -------------------------------------------------------------

  /**
   * Read-only tools for a routed turn. Parameters carry only a query or an opaque reference returned
   * by search; account, space and library are fixed by the trusted route. Scheduled (unattended)
   * turns get the same two read tools and nothing else.
   */
  tools(route: Pick<SpaceRoute, "knowledge">, options: { unattended: boolean }): BotToolMap {
    void options.unattended; // Both tools are read-only; there is no write or manage tool in any mode.
    if (!this.enabled) return {};
    if (typeof route.knowledge !== "function") return {};
    const session = this.#restricted(route.knowledge);
    const live = session();
    if (!live) return {};
    const mounts: Mount[] = [];
    for (const binding of live.bindings) {
      if (binding.spaceId !== live.spaceId || !binding.actions.includes("read")) continue;
      try {
        const grant = authorizeKnowledge(session, binding.libraryId, binding.provider, "read");
        if (binding.provider === "obsidian") {
          if (!this.#library(binding.libraryId, live.accountId, live.botId)) continue;
          const attached = this.#attached.get(rowKey({ accountId: live.accountId, botId: live.botId, spaceId: live.spaceId, libraryId: binding.libraryId }));
          if (!attached || attached.key !== grant.key || !this.#node.describe(grant.key).verified) continue;
        } else {
          const { secret } = this.#notion(session, binding.libraryId, "read");
          if (!secret.roots.length) continue;
        }
        mounts.push({ libraryId: binding.libraryId, provider: binding.provider, check: grant.check });
      } catch { /* not readable now */ }
    }
    if (!mounts.length) return {};
    const lookup = (ref: string) => {
      const index = ref.indexOf("/");
      const mount = index > 0 ? mounts.find(entry => entry.libraryId === ref.slice(0, index)) : undefined;
      return mount ? { mount, inner: ref.slice(index + 1) } : undefined;
    };
    const libraries = mounts.map(mount => mount.libraryId).join(", ");
    return {
      bot_knowledge_search: createTool({
        id: "bot_knowledge_search",
        description: `Search the knowledge libraries bound to this conversation's space (${libraries}). Notion matches page titles under the owner's selected roots; Obsidian matches note paths and text in the node's read-only copy. Each result carries libraryId, freshness and a ref for bot_knowledge_read.`,
        inputSchema: z.strictObject({ query: z.string().trim().min(1).max(512) }),
        requireApproval: false,
        execute: async ({ query }) => {
          const results = [];
          const unavailable = [];
          for (const mount of mounts) {
            mount.check();
            try {
              const found = await this.#read(session, mount.libraryId, mount.provider, { query });
              results.push({ libraryId: mount.libraryId, provider: mount.provider, freshness: found.freshness,
                ...("lastSyncedAt" in found && found.lastSyncedAt !== undefined ? { lastSyncedAt: found.lastSyncedAt } : {}),
                items: found.items.map(entry => ({ ...entry, ref: `${mount.libraryId}/${entry.ref}` })) });
            } catch (error) {
              const reason = reasonOf(error);
              if (reason === "scope") throw scopeDenied();
              unavailable.push({ libraryId: mount.libraryId, reason });
            }
          }
          return { results, ...(unavailable.length ? { unavailable } : {}) };
        },
      }),
      bot_knowledge_read: createTool({
        id: "bot_knowledge_read",
        description: "Read one note or page by the ref returned from bot_knowledge_search. The result carries libraryId and freshness.",
        inputSchema: z.strictObject({ ref: z.string().min(3).max(1100) }),
        requireApproval: false,
        execute: async ({ ref }) => {
          const target = lookup(ref);
          if (!target || !isBotKnowledgeRef(target.inner)) return { error: "Use a ref returned by bot_knowledge_search." };
          target.mount.check();
          try {
            const found = await this.#read(session, target.mount.libraryId, target.mount.provider, { ref: target.inner });
            const entry = found.items[0];
            if (!entry) return { libraryId: target.mount.libraryId, error: "knowledge/denied" };
            return { libraryId: target.mount.libraryId, provider: target.mount.provider, freshness: found.freshness,
              ...("lastSyncedAt" in found && found.lastSyncedAt !== undefined ? { lastSyncedAt: found.lastSyncedAt } : {}),
              ...entry, ref };
          } catch (error) {
            const reason = reasonOf(error);
            if (reason === "scope") throw scopeDenied();
            return { libraryId: target.mount.libraryId, error: `knowledge/${reason}` };
          }
        },
      }),
    };
  }

  // ---- transfers ---------------------------------------------------------

  /** Trusted, currently selected roots of a connected personal Notion library (for `BotSpaceTransfers`). */
  transferRoots(target: SpaceTransferTarget): readonly string[] | undefined {
    if (!this.#notionConfigured()) return undefined;
    const policy = this.#scope(target.accountId, target.botId);
    const binding = this.#binding(target);
    if (!policy || policy.platformId !== target.platformId || policy.nodeId !== target.nodeId ||
        !binding || !this.#canWriteNotion(binding)) return undefined;
    const row = this.#row(target);
    const secret = row && this.#open(row);
    if (!secret || secret.expiresAt <= this.#now()) return undefined;
    return secret.roots.map(root => root.rootId);
  }

  /**
   * Writes an approved transfer draft as a new page under the bound root of the target Notion
   * library. Only the previewed title and text are sent; `check()` runs right before the create.
   * There is no fallback to any other library or provider.
   */
  transferWriter(): SpaceTransferWriter | undefined {
    if (!this.#notionConfigured()) return undefined;
    return async (draft, check) => {
      const target = this.#transferTarget(draft);
      const binding = this.#binding(target);
      const row = this.#row(target);
      const secret = row && this.#open(row);
      if (!binding || !this.#canWriteNotion(binding) || !row || !secret ||
          secret.expiresAt <= this.#now() || !secret.roots.some(root => root.rootId === draft.rootRef)) throw scopeDenied();
      const stored = () => {
        const current = this.#row(target);
        const live = this.#binding(target);
        if (!current || current.revision !== row.revision || current.state !== "connected" || this.#closed ||
            !live || live.bindingRevision !== binding.bindingRevision || live.policyRevision !== binding.policyRevision ||
            !this.#canWriteNotion(live)) throw new Error("scope/denied");
      };
      const client = new KnowledgeNotion({
        upstream: this.#upstream!, manage: stored, read: stored, write: stored, now: this.#now,
        restore: { token: secret.token, expiresAt: secret.expiresAt, roots: secret.roots.map(root => root.rootId) },
        // A private slot: transfer drafts never mix with template previews.
        previews: {},
        ...this.#tokenLifecycle(target, row, secret),
      });
      let preview;
      try {
        preview = await client.previewTemplate(draft.rootRef, draft.title, draft.text);
      } catch (error) {
        throw asBotError(error);
      }
      const page = await client.confirmTemplate(preview.previewId, check);
      return { pageId: page.id };
    };
  }

  #transferTarget(draft: { transferId: string; toSpaceId: string; libraryId: string; rootRef: string }): LibraryKey {
    const records = this.#options.transferRecords;
    if (records) {
      const row = records.get(draft.transferId);
      if (!row || row.toSpaceId !== draft.toSpaceId || row.targetRef.libraryId !== draft.libraryId ||
          row.targetRef.rootRef !== draft.rootRef || (row.state !== "consuming" && row.state !== "unknown")) throw scopeDenied();
      return { accountId: row.accountId, botId: row.botId, spaceId: row.toSpaceId, libraryId: row.targetRef.libraryId };
    }
    const matches = [...this.#policies.values()].filter(policy =>
      policy.bindings.some(binding => binding.spaceId === draft.toSpaceId && binding.libraryId === draft.libraryId));
    if (matches.length !== 1) throw scopeDenied();
    return { accountId: matches[0]!.accountId, botId: matches[0]!.botId, spaceId: draft.toSpaceId, libraryId: draft.libraryId };
  }

  /** Account or Bot deletion: forgets connections, pending states and replica records. */
  async purge(botId: string | null, accountId: string): Promise<void> {
    this.#catalog.purge(botId, accountId);
    this.#operations.purge(botId, accountId);
    const where = botId === null ? "account_id = ?" : "account_id = ? AND bot_id = ?";
    const args = botId === null ? [accountId] : [accountId, botId];
    this.#db.prepare(`DELETE FROM knowledge_oauth_flows WHERE ${where}`).run(...args);
    this.#db.prepare(`DELETE FROM knowledge_connections WHERE ${where}`).run(...args);
    for (const key of [...this.#slots.keys()]) {
      const [account, bot] = JSON.parse(key) as string[];
      if (account === accountId && (botId === null || bot === botId)) this.#slots.delete(key);
    }
    await this.#enqueue(() => this.#apply([...this.#policies.values()].filter(p => p.accountId !== accountId || (botId && p.botId !== botId))));
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled(this.#active);
    await this.#queue.catch(() => {});
    this.#slots.clear();
    this.#operations.invalidate();
  }
}
