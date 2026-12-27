import type { DatabaseSync } from "node:sqlite";
import { type BotKnowledgeRpcMethod } from "@dsh-mobile/protocol";
import type { BotToolMap } from "./capabilities/registry.ts";
import { type ConnectorDnsLookup } from "./connector-http.ts";
import type { IntranetHostRule } from "./config.ts";
import { type KnowledgeCatalogScope } from "./knowledge-catalog.ts";
import { type KnowledgeHosts } from "./knowledge-operations.ts";
import { type NotionUpstream } from "./knowledge-notion.ts";
import { type KnowledgeSession } from "./knowledge-scope.ts";
import { type ObsidianGitRunner } from "./obsidian-git.ts";
import type { SpacePolicy, SpaceRoute } from "./space-scope.ts";
import type { SpaceTransferRecord, SpaceTransferTarget, SpaceTransferWriter } from "./space-transfer.ts";
/**
 * P6 node knowledge service (design 08). One instance per node. It owns the dedicated Notion
 * connector (one-time OAuth state, sealed tokens, selected roots), the read-only Obsidian replicas
 * derived from the signed space policy, the owner `bot/knowledge/*` handlers and the read-only model
 * tools of routed turns. Everything is off unless `spaces.knowledge.enabled === true`.
 */
export declare const KNOWLEDGE_NOTION_CALLBACK_PATH = "/oauth/notion/callback";
/** Node route the App opens first. It sets the flow cookie and redirects to the upstream consent page. */
export declare const KNOWLEDGE_NOTION_START_PATH = "/oauth/notion/start";
export declare const KNOWLEDGE_NOTION_COOKIE = "cetus_notion_oauth";
export declare const KNOWLEDGE_NOTION_DEFAULT_AUTHORIZE_URL = "https://api.notion.com/v1/oauth/authorize";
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
/** Validates `spaces.knowledge`. `undefined` stays `undefined` (feature absent and off). */
export declare function validateKnowledgeConfig(raw: unknown): KnowledgeNodeConfig | undefined;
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
    readonly transferRecords?: {
        get(transferId: string): SpaceTransferRecord | null;
    };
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
export declare class BotKnowledgeService {
    #private;
    constructor(options: BotKnowledgeServiceOptions);
    hasGitTarget(scope: Omit<KnowledgeCatalogScope, "botId">, remoteUrl: string): boolean;
    get enabled(): boolean;
    get hasActiveWork(): boolean;
    /** Synchronous connection lookup for the policy source. `undefined` = no node record. */
    connection(accountId: string, botId: string, spaceId: string, libraryId: string): KnowledgeConnectionInfo | undefined;
    /**
     * Applies the complete set of derived space policies of this node. Accounts or Bots missing from
     * the list lose everything: Notion credentials and roots are cleared, Obsidian replicas detached
     * and removed (or kept and marked `held` when they contain unpublished content).
     */
    applyPolicy(policies: readonly SpacePolicy[]): Promise<void>;
    handle(method: BotKnowledgeRpcMethod, session: KnowledgeSession, raw: unknown, hosts?: KnowledgeHosts): Promise<unknown>;
    /**
     * `GET /oauth/notion/start?state=<start>`: the App opens this link from the connect response. It is
     * single use; it sets a short-lived HttpOnly cookie on `/oauth/notion` and redirects (302) to the
     * upstream consent page with a fresh upstream state (and the PKCE challenge when enabled).
     */
    handleOAuthStart(url: URL): Promise<KnowledgeOAuthResult>;
    /**
     * `GET /oauth/notion/callback?state&code|error` with the request `Cookie` header. The flow cookie set
     * by {@link handleOAuthStart} must match. A good callback only parks the sealed token as pending;
     * the initiating App session adopts it on its next `bot/knowledge/connection {action:"view"}`.
     */
    handleOAuthCallback(url: URL, request?: {
        readonly cookie?: string;
    }): Promise<KnowledgeOAuthResult>;
    /**
     * Read-only tools for a routed turn. Parameters carry only a query or an opaque reference returned
     * by search; account, space and library are fixed by the trusted route. Scheduled (unattended)
     * turns get the same two read tools and nothing else.
     */
    tools(route: Pick<SpaceRoute, "knowledge">, options: {
        unattended: boolean;
    }): BotToolMap;
    /** Trusted, currently selected roots of a connected personal Notion library (for `BotSpaceTransfers`). */
    transferRoots(target: SpaceTransferTarget): readonly string[] | undefined;
    /**
     * Writes an approved transfer draft as a new page under the bound root of the target Notion
     * library. Only the previewed title and text are sent; `check()` runs right before the create.
     * There is no fallback to any other library or provider.
     */
    transferWriter(): SpaceTransferWriter | undefined;
    /** Account or Bot deletion: forgets connections, pending states and replica records. */
    purge(botId: string | null, accountId: string): Promise<void>;
    close(): Promise<void>;
}
