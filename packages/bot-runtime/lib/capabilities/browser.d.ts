import { type BrowserContext, type Page } from "playwright-core";
import { type BotBrowserConfig } from "../config.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
import { type EgressDnsResolver, type EgressSocketConnector, type RunningEgressProxy } from "./egress-proxy.ts";
import type { BotToolMap } from "./registry.ts";
import { type BotSandboxFs } from "./sandbox-fs.ts";
export interface BotBrowserManagerOptions {
    readonly nodeId: string;
    readonly config?: Partial<BotBrowserConfig>;
    readonly ledger: BotLedger;
    readonly sandbox: BotSandboxFs;
    /** Optional DNS resolver override (for offline deterministic security testing). */
    readonly resolve?: EgressDnsResolver;
    /** Optional socket connector override (invoked ONLY with validated public IPs). */
    readonly connect?: EgressSocketConnector;
    /** Optional injectable clock (defaults to `Date.now`). */
    readonly now?: () => number;
    /** Optional per-turn browser time budget override in ms (defaults to `scope.quotas.maxBrowserMinutesPerTurn * 60_000`). */
    readonly turnBrowserBudgetMs?: number;
    /** Optional sliding rate-limit window override in ms (defaults to `60_000`). */
    readonly rateLimitWindowMs?: number;
}
export interface BrowserTurnContextOptions {
    readonly signal?: AbortSignal;
    readonly turnBudgetMs?: number;
}
interface ManagedBrowserContext {
    readonly contextKey: string;
    readonly botId: string;
    readonly accountId: string;
    readonly profileDir: string;
    readonly context: BrowserContext;
    readonly proxyUsername: string;
    primaryPage: Page | null;
    internalDownloadPage: Page | null;
    creatingInternalDownloadPage: boolean;
    allowManagedDownload: boolean;
    lastActivityAt: number;
    activeOperations: number;
    idleTimer: NodeJS.Timeout | null;
    lastRouteBlockedReason: string | null;
    closed: boolean;
}
interface TurnBrowserBudgetTracker {
    readonly budgetMs: number;
    startedAt: number | null;
}
export interface BrowserOpenResult {
    readonly url: string;
    readonly title: string;
    readonly status: number;
    readonly textSummary: string;
    readonly truncated: boolean;
}
export interface BrowserExtractResult {
    readonly url: string;
    readonly title: string;
    readonly mode: "text" | "headings" | "links";
    readonly content: unknown;
    readonly truncated: boolean;
    readonly bytes: number;
}
export interface BrowserScreenshotResult {
    readonly deliverableId: string;
    readonly mediaType: "image/png" | "image/jpeg";
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
}
export interface BrowserDownloadResult {
    readonly deliverableId: string;
    readonly fileName: string;
    readonly mediaType: string;
    readonly byteLength: number;
    readonly sha256: string;
    readonly savedPath: string;
}
/**
 * Safely cleans stale Chromium lock files (`SingletonLock`, `SingletonSocket`, `SingletonCookie`)
 * inside a verified, confined `browser-profile/` directory prior to cold launch.
 *
 * Security invariants:
 * - Only inspects direct children inside `profileDirReal` via `lstat` (never follows symlinks).
 * - Removes regular files and Unix sockets cleanly via `unlink`.
 * - For Chromium's single-token dangling metadata symlinks (`<hostname>-<pid>` / `<cookie>`
 *   containing no `/`, `\`, or `..`), removes only the symlink entry itself.
 * - Rejects any symlink whose target contains path separators or `..` (preventing symlink
 *   escape attacks) with `deliverable/forbidden` without touching the external target.
 */
export declare function cleanupStaleChromiumLocks(userRootReal: string): Promise<string[]>;
/**
 * Managed multi-tenant isolated Playwright Chromium manager for `bot-runtime` (M2 / ADR-4).
 *
 * Enforces all five browser guardrails:
 * 1. In-process per-context anti-SSRF / anti-DNS-rebinding filtering proxy with `<-loopback>`,
 *    disabled non-proxied WebRTC UDP, domain allow/blocklists, per-domain rate limits, and
 *    dynamic credential revocation.
 * 2. Pre-navigation & `context.route` catch-all hard scheme/URL blocking + popup/tab caps
 *    + controlled download interception into `bots/<botId>/users/<accountId>/downloads/`.
 * 3. Per-`(botId, accountId)` directory-level `userDataDir` confinement under `browser-profile/`
 *    with safe stale lock cleanup and explicit-only `--no-sandbox`.
 * 4. Node-wide concurrent context limit (`maxConcurrentContexts`, never preempts active users),
 *    idle auto-reclaim timer, navigation timeout, per-turn time budget, and daily page quota.
 * 5. V1 read-only whitelist tools (`bot_browser_open`, `bot_browser_extract`,
 *    `bot_browser_screenshot`, and approval-gated `bot_browser_download`) with ZERO arbitrary JS eval.
 */
export declare class BotBrowserManager {
    #private;
    constructor(options: BotBrowserManagerOptions);
    get config(): BotBrowserConfig;
    get proxy(): RunningEgressProxy | null;
    get activeContextCount(): number;
    hasActiveContext(botId: string, accountId: string): boolean;
    listActiveContextUsers(): Array<{
        readonly botId: string;
        readonly accountId: string;
    }>;
    /**
     * Starts the in-process anti-SSRF filtering proxy if not already running.
     * Safe to call multiple times (idempotent).
     */
    start(): Promise<RunningEgressProxy>;
    private validateTargetUrlOrThrow;
    private checkTurnBudget;
    private scheduleIdleTimer;
    private inspectDisallowedNonHttpFrameUrl;
    private handleDisallowedFrameNavigation;
    private schedulePageNeutralization;
    private attachPageGuards;
    /**
     * Acquires (or launches) the isolated persistent Chromium context for `(botId, accountId)`.
     * Enforces `maxConcurrentContexts` fail-closed without preempting active users.
     */
    acquireContext(botId: string, accountId: string): Promise<ManagedBrowserContext>;
    private ensurePrimaryPage;
    private withContextOperation;
    private classifyBlockedOrNavError;
    private throwIfProxyBlockedResponse;
    openPage(scope: BotActorScope, input: {
        readonly url: string;
        readonly waitUntil?: "domcontentloaded" | "load" | "networkidle";
    }, opts?: {
        readonly signal?: AbortSignal;
        readonly budget?: TurnBrowserBudgetTracker;
    }): Promise<BrowserOpenResult>;
    extractPage(scope: BotActorScope, input: {
        readonly mode?: "text" | "headings" | "links";
        readonly selector?: string;
        readonly maxBytes?: number;
    }, opts?: {
        readonly signal?: AbortSignal;
        readonly budget?: TurnBrowserBudgetTracker;
    }): Promise<BrowserExtractResult>;
    captureScreenshot(scope: BotActorScope, input?: {
        readonly format?: "png" | "jpeg";
        readonly fullPage?: boolean;
        readonly quality?: number;
        readonly fileName?: string;
    }, opts?: {
        readonly signal?: AbortSignal;
        readonly budget?: TurnBrowserBudgetTracker;
    }): Promise<BrowserScreenshotResult>;
    /**
     * Pre-approval fail-closed validation for `bot_browser_download`:
     * validates scheme, public hostname, port, node domain allow/blocklist, AND DNS records
     * BEFORE Mastra emits `tool-call-approval`, guaranteeing SSRF / `file://` / internal
     * requests NEVER create a user confirmation card.
     */
    preValidateDownloadTarget(scope: BotActorScope, rawUrl: string): Promise<{
        readonly allowed: true;
    } | {
        readonly allowed: false;
        readonly reason: string;
    }>;
    /**
     * Controlled external file download inside the user's isolated browser context.
     * Executes ONLY through the per-context egress proxy + `context.route`, enforces
     * sanitized filename, MIME whitelist, single-file size cap, and sandbox total quota,
     * and writes exclusively to `bots/<botId>/users/<accountId>/downloads/` (never executed).
     */
    downloadFile(scope: BotActorScope, input: {
        readonly url: string;
        readonly fileName?: string;
    }, opts?: {
        readonly signal?: AbortSignal;
        readonly budget?: TurnBrowserBudgetTracker;
    }): Promise<BrowserDownloadResult>;
    /**
     * Immediately revokes proxy credentials (severing active egress connections)
     * and closes the isolated Chromium persistent context for `(botId, accountId)`.
     */
    closeUserContext(botId: string, accountId: string, reason?: string): Promise<boolean>;
    /**
     * Gracefully closes ALL active Chromium contexts and shuts down the in-process
     * filtering proxy (`server.closeAllConnections()`), leaving zero stray Chromium processes.
     */
    closeAll(): Promise<void>;
    createToolsForTurn(scope: BotActorScope, opts?: BrowserTurnContextOptions): BotToolMap;
}
export {};
