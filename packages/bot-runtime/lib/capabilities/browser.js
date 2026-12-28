import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readlink, rm, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import { createTool } from "@mastra/core/tools";
import { chromium } from "playwright-core";
import { z } from "zod";
import { BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BotError, } from "@dsh-mobile/protocol";
import { DEFAULT_BOT_BROWSER_CONFIG, DEFAULT_MAX_DAILY_BROWSER_PAGES, } from "../config.js";
import { BOT_EGRESS_BLOCKED_HEADER, resolveAndValidateEgressTarget, sanitizeAuditHostname, startEgressFilterProxy, validateBrowserNavigationUrl, } from "./egress-proxy.js";
import { resolveConfinedSandboxPath, sanitizeFileName, } from "./sandbox-fs.js";
const CHROMIUM_STALE_LOCK_NAMES = [
    "SingletonLock",
    "SingletonSocket",
    "SingletonCookie",
];
const SAFE_DANGLING_LOCK_TARGET_RE = /^[A-Za-z0-9._:@-]+$/;
const NO_FOLLOW = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const MAX_FULL_PAGE_SCREENSHOT_HEIGHT = 4096;
const MAX_OPEN_SUMMARY_BYTES = 4096;
const MAX_EXTRACT_HEADINGS = 100;
const MAX_EXTRACT_LINKS = 100;
const EXTENSION_MIME_FALLBACK = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
function browserContextKey(botId, accountId) {
    return `${botId}:${accountId}`;
}
function truncateUtf8String(text, maxBytes) {
    const buf = Buffer.from(text, "utf8");
    if (buf.length <= maxBytes) {
        return { text, truncated: false, bytes: buf.length };
    }
    // Walk back from maxBytes to avoid splitting a multi-byte UTF-8 codepoint
    let end = Math.max(0, maxBytes);
    while (end > 0 && (buf[end] & 0xc0) === 0x80) {
        end--;
    }
    const sliced = buf.subarray(0, end).toString("utf8");
    return { text: sliced, truncated: true, bytes: Buffer.byteLength(sliced, "utf8") };
}
function truncateJsonArrayToByteBudget(items, maxBytes) {
    const out = [];
    let truncated = false;
    for (const item of items) {
        const candidate = [...out, item];
        const size = Buffer.byteLength(JSON.stringify(candidate), "utf8");
        if (size <= maxBytes) {
            out.push(item);
        }
        else {
            truncated = true;
            break;
        }
    }
    return {
        items: out,
        truncated,
        bytes: Buffer.byteLength(JSON.stringify(out), "utf8"),
    };
}
function readPngDimensions(buf) {
    if (buf.length < 24 ||
        buf[0] !== 0x89 ||
        buf[1] !== 0x50 ||
        buf[2] !== 0x4e ||
        buf[3] !== 0x47) {
        return null;
    }
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
    };
}
function readJpegDimensions(buf) {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8)
        return null;
    let offset = 2;
    while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
            offset++;
            continue;
        }
        while (offset < buf.length && buf[offset] === 0xff)
            offset++;
        if (offset >= buf.length)
            break;
        const marker = buf[offset];
        offset++;
        if (marker === 0xd9 || marker === 0xda)
            break;
        if (offset + 2 > buf.length)
            break;
        const segmentLen = buf.readUInt16BE(offset);
        if (segmentLen < 2 || offset + segmentLen > buf.length)
            break;
        if (marker === 0xc0 ||
            marker === 0xc1 ||
            marker === 0xc2 ||
            marker === 0xc3) {
            if (offset + 7 <= buf.length) {
                return {
                    height: buf.readUInt16BE(offset + 3),
                    width: buf.readUInt16BE(offset + 5),
                };
            }
            break;
        }
        offset += segmentLen;
    }
    return null;
}
function extractDispositionFileName(contentDisposition) {
    if (!contentDisposition)
        return null;
    const starMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(contentDisposition);
    if (starMatch?.[1]) {
        try {
            return decodeURIComponent(starMatch[1].trim().replace(/^"|"$/g, ""));
        }
        catch {
            return starMatch[1].trim().replace(/^"|"$/g, "");
        }
    }
    const plainMatch = /filename\s*=\s*"([^"\r\n]+)"|filename\s*=\s*([^;\r\n]+)/i.exec(contentDisposition);
    const raw = plainMatch?.[1] ?? plainMatch?.[2];
    return raw ? raw.trim() : null;
}
function filenameFromUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        const parts = parsed.pathname.split("/").filter(Boolean);
        const last = parts[parts.length - 1];
        if (last && last.trim().length > 0)
            return decodeURIComponent(last);
    }
    catch {
        // fallback below
    }
    return "download.bin";
}
function normalizeMimeType(rawHeader) {
    if (!rawHeader)
        return "";
    return rawHeader.split(";", 1)[0].trim().toLowerCase();
}
function inferMimeFromFileName(fileName) {
    const ext = extname(fileName).toLowerCase();
    return EXTENSION_MIME_FALLBACK[ext] ?? "";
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
export async function cleanupStaleChromiumLocks(userRootReal) {
    const profileResolved = await resolveConfinedSandboxPath(userRootReal, "browser-profile");
    if (!profileResolved.stats || profileResolved.stats.isSymbolicLink() || !profileResolved.stats.isDirectory()) {
        throw new BotError("deliverable/forbidden", "browser-profile is not a confined real directory");
    }
    const removed = [];
    for (const lockName of CHROMIUM_STALE_LOCK_NAMES) {
        const lockPath = join(profileResolved.absPath, lockName);
        const st = await lstat(lockPath).catch(() => null);
        if (!st)
            continue;
        if (st.isDirectory()) {
            throw new BotError("deliverable/forbidden", `unexpected directory at Chromium lock path "${lockName}"`);
        }
        if (st.isFile() || st.isSocket()) {
            await unlink(lockPath).catch(() => { });
            removed.push(lockName);
            continue;
        }
        if (st.isSymbolicLink()) {
            const target = await readlink(lockPath);
            if (target.includes("/") ||
                target.includes("\\") ||
                target.includes("..") ||
                !SAFE_DANGLING_LOCK_TARGET_RE.test(target)) {
                throw new BotError("deliverable/forbidden", `refusing escaping symlink at Chromium lock path "${lockName}"`);
            }
            await unlink(lockPath).catch(() => { });
            removed.push(lockName);
        }
    }
    return removed;
}
async function readConfinedTempFileBounded(absPath, maxBytes) {
    let handle;
    try {
        handle = await open(absPath, constants.O_RDONLY | NO_FOLLOW);
    }
    catch (error) {
        const code = error?.code;
        if (code === "ELOOP") {
            throw new BotError("deliverable/forbidden", "symbolic link rejected during download read");
        }
        throw new BotError("turn/failed", "failed to open downloaded staging file");
    }
    try {
        const st = await handle.stat();
        if (!st.isFile()) {
            throw new BotError("deliverable/forbidden", "downloaded artifact is not a regular file");
        }
        if (st.size > maxBytes) {
            throw new BotError("attachment/too-large", `download exceeds ${maxBytes} byte limit`, {
                bytes: st.size,
                limitBytes: maxBytes,
            });
        }
        const buf = Buffer.allocUnsafe(st.size);
        let offset = 0;
        while (offset < st.size) {
            const { bytesRead } = await handle.read(buf, offset, st.size - offset, offset);
            if (bytesRead === 0)
                break;
            offset += bytesRead;
        }
        return buf.subarray(0, offset);
    }
    finally {
        await handle.close().catch(() => { });
    }
}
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
export class BotBrowserManager {
    #nodeId;
    #config;
    #ledger;
    #sandbox;
    #allowedPorts;
    #resolve;
    #connect;
    #now;
    #turnBrowserBudgetMsOverride;
    #rateLimitWindowMs;
    #proxy = null;
    #proxyStartPromise = null;
    #contexts = new Map();
    #launching = new Map();
    #abortedLaunches = new Set();
    #guardedPages = new WeakSet();
    #pageNeutralizations = new WeakMap();
    #closed = false;
    constructor(options) {
        this.#nodeId = options.nodeId;
        this.#config = {
            ...DEFAULT_BOT_BROWSER_CONFIG,
            enabled: true,
            ...(options.config ?? {}),
        };
        this.#ledger = options.ledger;
        this.#sandbox = options.sandbox;
        this.#allowedPorts = new Set(this.#config.allowedPorts ?? [80, 443]);
        this.#resolve = options.resolve;
        this.#connect = options.connect;
        this.#now = options.now ?? (() => Date.now());
        this.#turnBrowserBudgetMsOverride = options.turnBrowserBudgetMs;
        this.#rateLimitWindowMs = options.rateLimitWindowMs;
    }
    get config() {
        return this.#config;
    }
    get proxy() {
        return this.#proxy;
    }
    get activeContextCount() {
        return this.#contexts.size;
    }
    hasActiveContext(botId, accountId) {
        const entry = this.#contexts.get(browserContextKey(botId, accountId));
        return Boolean(entry && !entry.closed);
    }
    listActiveContextUsers() {
        const out = [];
        for (const entry of this.#contexts.values()) {
            if (!entry.closed) {
                out.push({ botId: entry.botId, accountId: entry.accountId });
            }
        }
        return out;
    }
    /**
     * Starts the in-process anti-SSRF filtering proxy if not already running.
     * Safe to call multiple times (idempotent).
     */
    async start() {
        if (this.#closed) {
            throw new BotError("capability/unavailable", "browser manager has been stopped");
        }
        if (!this.#config.enabled) {
            throw new BotError("capability/unavailable", "browser capability is disabled in node configuration");
        }
        if (this.#proxy)
            return this.#proxy;
        if (this.#proxyStartPromise)
            return this.#proxyStartPromise;
        this.#proxyStartPromise = startEgressFilterProxy({
            nodeId: this.#nodeId,
            ledger: this.#ledger,
            resolve: this.#resolve,
            connect: this.#connect,
            allowedPorts: this.#allowedPorts,
            allowedDomains: this.#config.allowedDomains,
            blockedDomains: this.#config.blockedDomains,
            maxDomainRequestsPerMinute: this.#config.maxDomainRequestsPerMinute,
            rateLimitWindowMs: this.#rateLimitWindowMs,
            registerDefaultCredential: false,
            requestTimeoutMs: Math.max(5_000, this.#config.navigationTimeoutMs),
            now: this.#now,
        }).then(proxy => {
            this.#proxy = proxy;
            this.#proxyStartPromise = null;
            return proxy;
        }).catch(err => {
            this.#proxyStartPromise = null;
            throw err;
        });
        return this.#proxyStartPromise;
    }
    validateTargetUrlOrThrow(scope, rawUrl) {
        const check = validateBrowserNavigationUrl(rawUrl, {
            allowedPorts: this.#allowedPorts,
            allowedDomains: this.#config.allowedDomains,
            blockedDomains: this.#config.blockedDomains,
        });
        if (!check.ok) {
            this.#ledger.recordBrowserEgressAudit({
                at: this.#now(),
                nodeId: this.#nodeId,
                botId: scope.botId,
                accountId: scope.accountId,
                targetHost: check.host ?? `<${check.reason}>`,
                targetPort: check.port ?? 0,
                outcome: "blocked",
                reason: check.reason,
            });
            throw new BotError("capability/forbidden", `browser/blocked: ${check.reason}`, {
                browserCode: "browser/blocked",
                reason: check.reason,
            });
        }
        return { url: check.url, port: check.port };
    }
    checkTurnBudget(tracker, scope) {
        if (!tracker)
            return this.#config.navigationTimeoutMs;
        const now = this.#now();
        if (tracker.startedAt === null) {
            tracker.startedAt = now;
            return Math.min(this.#config.navigationTimeoutMs, tracker.budgetMs);
        }
        const elapsedMs = Math.max(0, now - tracker.startedAt);
        if (elapsedMs >= tracker.budgetMs) {
            this.#ledger.appendAudit({
                at: now,
                event: "browser.turn_budget_exceeded",
                nodeId: this.#nodeId,
                botId: scope.botId,
                accountId: scope.accountId,
                subject: `limit:${tracker.budgetMs}`,
                outcome: "quota_exceeded",
            });
            throw new BotError("turn/quota-exceeded", `browser/turn-budget-exceeded: per-turn browser budget (${tracker.budgetMs}ms) exceeded`, {
                browserCode: "browser/turn-budget-exceeded",
                limitMs: tracker.budgetMs,
                elapsedMs,
            });
        }
        return Math.max(1, Math.min(this.#config.navigationTimeoutMs, tracker.budgetMs - elapsedMs));
    }
    scheduleIdleTimer(entry) {
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
            entry.idleTimer = null;
        }
        if (entry.closed || entry.activeOperations > 0)
            return;
        const timer = setTimeout(() => {
            if (entry.closed || entry.activeOperations > 0)
                return;
            void this.closeUserContext(entry.botId, entry.accountId, "idle_timeout");
        }, this.#config.idleTimeoutMs);
        timer.unref?.();
        entry.idleTimer = timer;
    }
    inspectDisallowedNonHttpFrameUrl(navUrl) {
        if (!navUrl ||
            navUrl === "about:blank" ||
            navUrl.startsWith("http://") ||
            navUrl.startsWith("https://")) {
            return null;
        }
        const check = validateBrowserNavigationUrl(navUrl, {
            allowedPorts: this.#allowedPorts,
            allowedDomains: this.#config.allowedDomains,
            blockedDomains: this.#config.blockedDomains,
        });
        if (check.ok)
            return null;
        return { host: check.host, port: check.port, reason: check.reason };
    }
    handleDisallowedFrameNavigation(entry, page, navUrl) {
        if (entry.closed || page.isClosed())
            return;
        const check = this.inspectDisallowedNonHttpFrameUrl(navUrl);
        if (!check)
            return;
        entry.lastRouteBlockedReason = check.reason;
        this.#ledger.recordBrowserEgressAudit({
            at: this.#now(),
            nodeId: this.#nodeId,
            botId: entry.botId,
            accountId: entry.accountId,
            targetHost: check.host ?? `<${check.reason}>`,
            targetPort: check.port ?? 0,
            outcome: "blocked",
            reason: check.reason,
        });
        this.schedulePageNeutralization(entry, page);
    }
    schedulePageNeutralization(entry, page) {
        if (entry.closed || page.isClosed())
            return;
        let state = this.#pageNeutralizations.get(page);
        if (!state) {
            state = { running: false, pending: false };
            this.#pageNeutralizations.set(page, state);
        }
        if (state.running) {
            state.pending = true;
            return;
        }
        state.running = true;
        void (async () => {
            let failedClosed = false;
            try {
                let attempts = 0;
                do {
                    state.pending = false;
                    if (entry.closed || page.isClosed())
                        return;
                    if (!this.inspectDisallowedNonHttpFrameUrl(page.url()))
                        return;
                    attempts++;
                    try {
                        await page.goto("about:blank", {
                            waitUntil: "commit",
                            timeout: Math.min(5_000, this.#config.navigationTimeoutMs),
                        });
                    }
                    catch {
                        // Reset may be interrupted by a concurrent navigation or page close;
                        // re-check the live page URL below to retry or fail closed.
                    }
                    if (entry.closed || page.isClosed())
                        return;
                    const postCheck = this.inspectDisallowedNonHttpFrameUrl(page.url());
                    if (postCheck) {
                        if (attempts < 3) {
                            state.pending = true;
                        }
                        else {
                            failedClosed = true;
                            entry.lastRouteBlockedReason = postCheck.reason;
                            this.#ledger.appendAudit({
                                at: this.#now(),
                                event: "browser.navigation_guard_closed_page",
                                nodeId: this.#nodeId,
                                botId: entry.botId,
                                accountId: entry.accountId,
                                subject: postCheck.reason,
                                outcome: "blocked",
                            });
                            await page.close().catch(() => { });
                            return;
                        }
                    }
                } while (state.pending);
            }
            finally {
                state.running = false;
                if (!failedClosed &&
                    !entry.closed &&
                    !page.isClosed() &&
                    this.inspectDisallowedNonHttpFrameUrl(page.url())) {
                    this.schedulePageNeutralization(entry, page);
                }
            }
        })();
    }
    attachPageGuards(entry, page) {
        if (this.#guardedPages.has(page))
            return;
        this.#guardedPages.add(page);
        page.on("dialog", dialog => {
            void dialog.dismiss().catch(() => { });
        });
        // Defense-in-depth for non-http(s) schemes that Chromium does not route through Playwright
        // `context.route` (empirically verified in rev 1255: top-level `data:` and `blob:` bypass `route`).
        page.on("framenavigated", frame => {
            if (frame !== page.mainFrame())
                return;
            this.handleDisallowedFrameNavigation(entry, page, frame.url());
        });
        page.on("popup", popup => {
            this.#ledger.appendAudit({
                at: this.#now(),
                event: "browser.popup_blocked",
                nodeId: this.#nodeId,
                botId: entry.botId,
                accountId: entry.accountId,
                subject: entry.contextKey,
                outcome: "blocked",
            });
            void popup.close().catch(() => { });
        });
        page.on("download", (download) => {
            if (entry.allowManagedDownload && page === entry.internalDownloadPage) {
                return;
            }
            this.#ledger.appendAudit({
                at: this.#now(),
                event: "browser.download_unsolicited_blocked",
                nodeId: this.#nodeId,
                botId: entry.botId,
                accountId: entry.accountId,
                subject: entry.contextKey,
                outcome: "blocked",
            });
            void download.cancel().catch(() => { });
            void download.delete().catch(() => { });
        });
        // Guard against a disallowed non-HTTP(S) URL already committed before listeners attached.
        this.handleDisallowedFrameNavigation(entry, page, page.url());
    }
    /**
     * Acquires (or launches) the isolated persistent Chromium context for `(botId, accountId)`.
     * Enforces `maxConcurrentContexts` fail-closed without preempting active users.
     */
    async acquireContext(botId, accountId) {
        if (this.#closed) {
            throw new BotError("capability/unavailable", "browser manager has been stopped");
        }
        if (!this.#config.enabled) {
            throw new BotError("capability/unavailable", "browser capability is disabled in node configuration");
        }
        const key = browserContextKey(botId, accountId);
        const existing = this.#contexts.get(key);
        if (existing && !existing.closed) {
            existing.lastActivityAt = this.#now();
            return existing;
        }
        const inFlight = this.#launching.get(key);
        if (inFlight) {
            return inFlight;
        }
        // Fail-closed concurrency cap across the node: NEVER preempt another user's context!
        const currentTotal = this.#contexts.size + this.#launching.size;
        if (currentTotal >= this.#config.maxConcurrentContexts) {
            this.#ledger.appendAudit({
                at: this.#now(),
                event: "browser.concurrency_rejected",
                nodeId: this.#nodeId,
                botId,
                accountId,
                subject: `limit:${this.#config.maxConcurrentContexts}`,
                outcome: "busy",
            });
            throw new BotError("turn/busy", `browser/busy: maximum concurrent browser contexts (${this.#config.maxConcurrentContexts}) reached`, {
                browserCode: "browser/busy",
                limit: this.#config.maxConcurrentContexts,
                active: this.#contexts.size,
            });
        }
        this.#abortedLaunches.delete(key);
        const launchPromise = (async () => {
            const proxy = await this.start();
            const userRoot = await this.#sandbox.ensureUserRoot({ botId, accountId });
            const profileDir = await this.#sandbox.ensureConfinedSubdir({ botId, accountId }, "browser-profile");
            const stagingDlDir = await this.#sandbox.ensureConfinedSubdir({ botId, accountId }, "staging/browser-dl");
            // Safe stale Chromium lock cleanup before cold start (never follows escaping symlinks)
            await cleanupStaleChromiumLocks(userRoot);
            const creds = proxy.issueContextCredentials({
                contextKey: key,
                botId,
                accountId,
            });
            const launchArgs = [
                // CRITICAL (M0 §8.1): disable Chromium's implicit loopback proxy bypass
                "--proxy-bypass-list=<-loopback>",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                "--disable-background-networking",
                "--disable-sync",
                "--disable-extensions",
                "--disable-default-apps",
                "--no-first-run",
            ];
            if (this.#config.allowNoSandbox === true) {
                launchArgs.push("--no-sandbox");
                this.#ledger.appendAudit({
                    at: this.#now(),
                    event: "browser.launch_no_sandbox",
                    nodeId: this.#nodeId,
                    botId,
                    accountId,
                    subject: key,
                    outcome: "enabled_by_config",
                });
            }
            let context;
            try {
                context = await chromium.launchPersistentContext(profileDir, {
                    headless: true,
                    ...(this.#config.executablePath ? { executablePath: this.#config.executablePath } : {}),
                    viewport: { ...DEFAULT_VIEWPORT },
                    acceptDownloads: true,
                    downloadsPath: stagingDlDir,
                    proxy: {
                        server: proxy.serverUrl,
                        username: creds.username,
                        password: creds.password,
                        // CRITICAL (M0 §8.1): both proxy.bypass and --proxy-bypass-list must specify `<-loopback>`
                        bypass: "<-loopback>",
                    },
                    args: launchArgs,
                });
            }
            catch (error) {
                proxy.revokeContextCredentials(key);
                throw new BotError("turn/failed", `failed to launch isolated browser context: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (this.#closed || this.#abortedLaunches.has(key)) {
                this.#abortedLaunches.delete(key);
                proxy.revokeContextCredentials(key);
                await context.close().catch(() => { });
                throw new BotError("permission/denied", "browser context launch aborted due to revocation or shutdown");
            }
            const entry = {
                contextKey: key,
                botId,
                accountId,
                profileDir,
                context,
                proxyUsername: creds.username,
                primaryPage: null,
                internalDownloadPage: null,
                creatingInternalDownloadPage: false,
                allowManagedDownload: false,
                lastActivityAt: this.#now(),
                activeOperations: 0,
                idleTimer: null,
                lastRouteBlockedReason: null,
                closed: false,
            };
            // Hard protocol & pre-proxy URL guardrail via `context.route("**/*", ...)`
            await context.route("**/*", route => {
                const reqUrl = route.request().url();
                if (reqUrl === "about:blank") {
                    return route.continue();
                }
                const check = validateBrowserNavigationUrl(reqUrl, {
                    allowedPorts: this.#allowedPorts,
                    allowedDomains: this.#config.allowedDomains,
                    blockedDomains: this.#config.blockedDomains,
                });
                if (!check.ok) {
                    entry.lastRouteBlockedReason = check.reason;
                    this.#ledger.recordBrowserEgressAudit({
                        at: this.#now(),
                        nodeId: this.#nodeId,
                        botId,
                        accountId,
                        targetHost: check.host ?? `<${check.reason}>`,
                        targetPort: check.port ?? 0,
                        outcome: "blocked",
                        reason: check.reason,
                    });
                    return route.abort("blockedbyclient");
                }
                return route.continue();
            });
            // Enforce per-context tab limit and kill unexpected popups/tabs
            context.on("page", newPage => {
                this.attachPageGuards(entry, newPage);
                const isAllowedManaged = entry.creatingInternalDownloadPage ||
                    newPage === entry.primaryPage ||
                    newPage === entry.internalDownloadPage;
                if (!isAllowedManaged && context.pages().length > this.#config.maxPagesPerContext) {
                    this.#ledger.appendAudit({
                        at: this.#now(),
                        event: "browser.tab_limit_enforced",
                        nodeId: this.#nodeId,
                        botId,
                        accountId,
                        subject: `max:${this.#config.maxPagesPerContext}`,
                        outcome: "blocked",
                    });
                    void newPage.close().catch(() => { });
                }
            });
            for (const existingPage of context.pages()) {
                this.attachPageGuards(entry, existingPage);
            }
            const initialPage = context.pages()[0] ?? (await context.newPage());
            entry.primaryPage = initialPage;
            this.attachPageGuards(entry, initialPage);
            context.once("close", () => {
                if (!entry.closed) {
                    entry.closed = true;
                    if (entry.idleTimer) {
                        clearTimeout(entry.idleTimer);
                        entry.idleTimer = null;
                    }
                    this.#contexts.delete(key);
                    this.#proxy?.revokeContextCredentials(key);
                }
            });
            this.#contexts.set(key, entry);
            this.scheduleIdleTimer(entry);
            this.#ledger.appendAudit({
                at: this.#now(),
                event: "browser.context_opened",
                nodeId: this.#nodeId,
                botId,
                accountId,
                subject: key,
                outcome: "ok",
            });
            return entry;
        })();
        this.#launching.set(key, launchPromise);
        try {
            return await launchPromise;
        }
        finally {
            this.#launching.delete(key);
        }
    }
    async ensurePrimaryPage(entry) {
        if (entry.primaryPage && !entry.primaryPage.isClosed()) {
            return entry.primaryPage;
        }
        const existing = entry.context.pages().find(p => !p.isClosed() && p !== entry.internalDownloadPage);
        if (existing) {
            entry.primaryPage = existing;
            this.attachPageGuards(entry, existing);
            return existing;
        }
        const created = await entry.context.newPage();
        entry.primaryPage = created;
        this.attachPageGuards(entry, created);
        return created;
    }
    async withContextOperation(botId, accountId, signal, fn) {
        if (signal?.aborted) {
            throw new BotError("turn/cancelled");
        }
        const entry = await this.acquireContext(botId, accountId);
        entry.activeOperations++;
        entry.lastActivityAt = this.#now();
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
            entry.idleTimer = null;
        }
        const onAbort = () => {
            // Abort in-flight page navigation cleanly without disturbing other users
            if (entry.internalDownloadPage && !entry.internalDownloadPage.isClosed()) {
                void entry.internalDownloadPage.close().catch(() => { });
            }
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
            return await fn(entry);
        }
        finally {
            signal?.removeEventListener("abort", onAbort);
            entry.activeOperations = Math.max(0, entry.activeOperations - 1);
            entry.lastActivityAt = this.#now();
            this.scheduleIdleTimer(entry);
        }
    }
    classifyBlockedOrNavError(entry, error, signal, timeoutMs) {
        if (error instanceof BotError)
            return error;
        if (signal?.aborted) {
            return new BotError("turn/cancelled");
        }
        if (entry.closed) {
            return new BotError("permission/denied", "browser context was closed or revoked");
        }
        const proxyBlocked = this.#proxy?.getLastBlockedEvent(entry.contextKey);
        const blockedReason = proxyBlocked?.reason ?? entry.lastRouteBlockedReason;
        if (blockedReason) {
            if (blockedReason === "rate_limited") {
                return new BotError("transport/rate-limited", "browser/rate-limited: per-domain rate limit exceeded", {
                    browserCode: "browser/rate-limited",
                    reason: blockedReason,
                });
            }
            if (blockedReason === "proxy_auth_rejected" || blockedReason === "proxy_credentials_revoked") {
                return new BotError("permission/denied", "browser proxy credentials revoked");
            }
            return new BotError("capability/forbidden", `browser/blocked: ${blockedReason}`, {
                browserCode: "browser/blocked",
                reason: blockedReason,
            });
        }
        const msg = error instanceof Error ? error.message : String(error);
        if ((error instanceof Error && error.name === "TimeoutError") ||
            /Timeout \d+ms exceeded/i.test(msg)) {
            return new BotError("turn/failed", `browser/navigation-timeout: ${msg}`, {
                browserCode: "browser/navigation-timeout",
                timeoutMs,
            });
        }
        return new BotError("turn/failed", `browser operation failed: ${msg}`);
    }
    throwIfProxyBlockedResponse(response) {
        if (!response)
            return;
        const blockedReason = response.headers()[BOT_EGRESS_BLOCKED_HEADER];
        if (!blockedReason)
            return;
        if (blockedReason === "rate_limited") {
            throw new BotError("transport/rate-limited", "browser/rate-limited: per-domain rate limit exceeded", {
                browserCode: "browser/rate-limited",
                reason: blockedReason,
            });
        }
        if (blockedReason === "proxy_auth_rejected" || blockedReason === "proxy_credentials_revoked") {
            throw new BotError("permission/denied", "browser proxy credentials revoked");
        }
        throw new BotError("capability/forbidden", `browser/blocked: ${blockedReason}`, {
            browserCode: "browser/blocked",
            reason: blockedReason,
        });
    }
    // -------------------------------------------------------------------------
    // Core V1 read-only browser operations (zero arbitrary JS eval)
    // -------------------------------------------------------------------------
    async openPage(scope, input, opts = {}) {
        // 1. Pre-navigation static + domain policy validation (fail-closed BEFORE quota/launch)
        const { url: validatedUrl } = this.validateTargetUrlOrThrow(scope, input.url);
        // 2. Per-turn browser time budget check
        const stepTimeoutMs = this.checkTurnBudget(opts.budget, scope);
        // 3. Daily browser page quota (persisted in ledger.sqlite)
        const maxDailyPages = scope.quotas.maxDailyBrowserPages ?? this.#config.maxDailyBrowserPages;
        this.#ledger.checkAndConsumeBrowserPageQuota(scope.botId, scope.accountId, maxDailyPages, this.#now());
        return this.withContextOperation(scope.botId, scope.accountId, opts.signal, async (entry) => {
            const page = await this.ensurePrimaryPage(entry);
            entry.lastRouteBlockedReason = null;
            this.#proxy?.clearLastBlockedEvent(entry.contextKey);
            let response;
            try {
                response = await page.goto(validatedUrl.toString(), {
                    waitUntil: input.waitUntil ?? "domcontentloaded",
                    timeout: stepTimeoutMs,
                });
            }
            catch (error) {
                throw this.classifyBlockedOrNavError(entry, error, opts.signal, stepTimeoutMs);
            }
            this.throwIfProxyBlockedResponse(response);
            const finalUrl = page.url();
            const finalCheck = validateBrowserNavigationUrl(finalUrl, {
                allowedPorts: this.#allowedPorts,
                allowedDomains: this.#config.allowedDomains,
                blockedDomains: this.#config.blockedDomains,
            });
            if (!finalCheck.ok) {
                throw new BotError("capability/forbidden", `browser/blocked: final URL rejected (${finalCheck.reason})`, {
                    browserCode: "browser/blocked",
                    reason: finalCheck.reason,
                });
            }
            // Fixed whitelisted DOM text summary extraction — NEVER evaluates user/model JS strings!
            const rawTitle = await page.title().catch(() => "");
            const rawSummary = await page.evaluate(() => {
                const body = document.body;
                if (!body)
                    return "";
                const clone = body.cloneNode(true);
                for (const el of Array.from(clone.querySelectorAll("script, style, noscript, template"))) {
                    el.remove();
                }
                return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
            });
            const bounded = truncateUtf8String(rawSummary, Math.min(MAX_OPEN_SUMMARY_BYTES, this.#config.maxExtractBytes));
            return {
                url: finalUrl,
                title: rawTitle.slice(0, 300),
                status: response?.status() ?? 0,
                textSummary: bounded.text,
                truncated: bounded.truncated,
            };
        });
    }
    async extractPage(scope, input, opts = {}) {
        const mode = input.mode ?? "text";
        if (input.selector !== undefined && /[\u0000-\u001f\u007f]/.test(input.selector)) {
            throw new BotError("protocol/args-invalid", "invalid CSS selector");
        }
        this.checkTurnBudget(opts.budget, scope);
        const key = browserContextKey(scope.botId, scope.accountId);
        const existing = this.#contexts.get(key);
        if (!existing || existing.closed || !existing.primaryPage || existing.primaryPage.isClosed()) {
            throw new BotError("turn/failed", "no active browser page; call bot_browser_open first");
        }
        const maxBytes = Math.min(input.maxBytes ?? this.#config.maxExtractBytes, this.#config.maxExtractBytes);
        return this.withContextOperation(scope.botId, scope.accountId, opts.signal, async (entry) => {
            const page = await this.ensurePrimaryPage(entry);
            const currentUrl = page.url();
            const urlCheck = validateBrowserNavigationUrl(currentUrl, {
                allowedPorts: this.#allowedPorts,
                allowedDomains: this.#config.allowedDomains,
                blockedDomains: this.#config.blockedDomains,
            });
            if (!urlCheck.ok) {
                throw new BotError("turn/failed", "no active public page; call bot_browser_open first");
            }
            const title = (await page.title().catch(() => "")).slice(0, 300);
            const selector = input.selector ?? null;
            if (mode === "text") {
                const extracted = await page.evaluate((sel) => {
                    let root = document.body;
                    if (sel !== null) {
                        try {
                            root = document.querySelector(sel);
                        }
                        catch {
                            return { ok: false, error: "invalid_selector" };
                        }
                    }
                    if (!root)
                        return { ok: true, text: "" };
                    const clone = root.cloneNode(true);
                    for (const el of Array.from(clone.querySelectorAll("script, style, noscript, template"))) {
                        el.remove();
                    }
                    return {
                        ok: true,
                        text: (clone.textContent ?? "").replace(/\s+/g, " ").trim(),
                    };
                }, selector);
                if (!extracted.ok) {
                    throw new BotError("protocol/args-invalid", "invalid CSS selector");
                }
                const bounded = truncateUtf8String(extracted.text, maxBytes);
                return {
                    url: currentUrl,
                    title,
                    mode: "text",
                    content: bounded.text,
                    truncated: bounded.truncated,
                    bytes: bounded.bytes,
                };
            }
            if (mode === "headings") {
                const extracted = await page.evaluate((arg) => {
                    let root = document;
                    if (arg.sel !== null) {
                        try {
                            root = document.querySelector(arg.sel);
                        }
                        catch {
                            return { ok: false, error: "invalid_selector" };
                        }
                    }
                    if (!root)
                        return { ok: true, items: [] };
                    const nodes = Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"));
                    const items = [];
                    for (const node of nodes) {
                        if (items.length >= arg.maxItems)
                            break;
                        const text = (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
                        if (!text)
                            continue;
                        items.push({ level: Number(node.tagName.slice(1)) || 1, text });
                    }
                    return { ok: true, items };
                }, { sel: selector, maxItems: MAX_EXTRACT_HEADINGS });
                if (!extracted.ok) {
                    throw new BotError("protocol/args-invalid", "invalid CSS selector");
                }
                const bounded = truncateJsonArrayToByteBudget(extracted.items, maxBytes);
                return {
                    url: currentUrl,
                    title,
                    mode: "headings",
                    content: bounded.items,
                    truncated: bounded.truncated,
                    bytes: bounded.bytes,
                };
            }
            // mode === "links"
            const extracted = await page.evaluate((arg) => {
                let root = document;
                if (arg.sel !== null) {
                    try {
                        root = document.querySelector(arg.sel);
                    }
                    catch {
                        return { ok: false, error: "invalid_selector" };
                    }
                }
                if (!root)
                    return { ok: true, items: [] };
                const nodes = Array.from(root.querySelectorAll("a[href]"));
                const items = [];
                for (const node of nodes) {
                    if (items.length >= arg.maxItems)
                        break;
                    const href = node.href;
                    if (!href || (!href.startsWith("http://") && !href.startsWith("https://"))) {
                        continue;
                    }
                    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
                    items.push({ text, href: href.slice(0, 1024) });
                }
                return { ok: true, items };
            }, { sel: selector, maxItems: MAX_EXTRACT_LINKS });
            if (!extracted.ok) {
                throw new BotError("protocol/args-invalid", "invalid CSS selector");
            }
            const bounded = truncateJsonArrayToByteBudget(extracted.items, maxBytes);
            return {
                url: currentUrl,
                title,
                mode: "links",
                content: bounded.items,
                truncated: bounded.truncated,
                bytes: bounded.bytes,
            };
        });
    }
    async captureScreenshot(scope, input = {}, opts = {}) {
        const stepTimeoutMs = this.checkTurnBudget(opts.budget, scope);
        const key = browserContextKey(scope.botId, scope.accountId);
        const existing = this.#contexts.get(key);
        if (!existing || existing.closed || !existing.primaryPage || existing.primaryPage.isClosed()) {
            throw new BotError("turn/failed", "no active browser page; call bot_browser_open first");
        }
        const format = input.format ?? "png";
        const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";
        return this.withContextOperation(scope.botId, scope.accountId, opts.signal, async (entry) => {
            const page = await this.ensurePrimaryPage(entry);
            const currentUrl = page.url();
            const urlCheck = validateBrowserNavigationUrl(currentUrl, {
                allowedPorts: this.#allowedPorts,
                allowedDomains: this.#config.allowedDomains,
                blockedDomains: this.#config.blockedDomains,
            });
            if (!urlCheck.ok) {
                throw new BotError("turn/failed", "no active public page; call bot_browser_open first");
            }
            const viewport = page.viewportSize() ?? DEFAULT_VIEWPORT;
            let clip;
            let useFullPage = false;
            if (input.fullPage) {
                const docDims = await page.evaluate(() => ({
                    width: Math.max(document.documentElement?.scrollWidth ?? 0, document.body?.scrollWidth ?? 0),
                    height: Math.max(document.documentElement?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0),
                }));
                const boundedWidth = Math.min(Math.max(viewport.width, docDims.width || viewport.width), 1920);
                const boundedHeight = Math.min(Math.max(viewport.height, docDims.height || viewport.height), MAX_FULL_PAGE_SCREENSHOT_HEIGHT);
                clip = { x: 0, y: 0, width: boundedWidth, height: boundedHeight };
                useFullPage = true;
            }
            const rawBuf = await page.screenshot({
                type: format,
                ...(format === "jpeg" ? { quality: input.quality ?? 80 } : {}),
                ...(useFullPage && clip ? { clip } : {}),
                timeout: stepTimeoutMs,
            });
            const maxBytes = Math.min(this.#config.maxScreenshotBytes, this.#sandbox.limits.maxAttachmentBytes);
            if (rawBuf.length > maxBytes) {
                throw new BotError("attachment/too-large", `screenshot exceeds ${maxBytes} byte limit`, {
                    bytes: rawBuf.length,
                    limitBytes: maxBytes,
                });
            }
            const dims = (format === "png" ? readPngDimensions(rawBuf) : readJpegDimensions(rawBuf)) ??
                (clip ? { width: clip.width, height: clip.height } : { width: viewport.width, height: viewport.height });
            const defaultName = `screenshot-${this.#now()}.${format === "jpeg" ? "jpg" : "png"}`;
            const safeName = sanitizeFileName(input.fileName ?? defaultName);
            const summary = await this.#sandbox.registerDeliverable({ botId: scope.botId, accountId: scope.accountId }, {
                fileName: safeName,
                mimeType,
                data: rawBuf,
                now: this.#now(),
            });
            this.#ledger.appendAudit({
                at: this.#now(),
                event: "browser.screenshot",
                nodeId: this.#nodeId,
                botId: scope.botId,
                accountId: scope.accountId,
                subject: summary.deliverableId,
                outcome: "ok",
            });
            return {
                deliverableId: summary.deliverableId,
                mediaType: mimeType,
                byteLength: summary.bytes,
                width: dims.width,
                height: dims.height,
            };
        });
    }
    /**
     * Pre-approval fail-closed validation for `bot_browser_download`:
     * validates scheme, public hostname, port, node domain allow/blocklist, AND DNS records
     * BEFORE Mastra emits `tool-call-approval`, guaranteeing SSRF / `file://` / internal
     * requests NEVER create a user confirmation card.
     */
    async preValidateDownloadTarget(scope, rawUrl) {
        const staticCheck = validateBrowserNavigationUrl(rawUrl, {
            allowedPorts: this.#allowedPorts,
            allowedDomains: this.#config.allowedDomains,
            blockedDomains: this.#config.blockedDomains,
        });
        if (!staticCheck.ok) {
            this.#ledger.recordBrowserEgressAudit({
                at: this.#now(),
                nodeId: this.#nodeId,
                botId: scope.botId,
                accountId: scope.accountId,
                targetHost: staticCheck.host ?? `<${staticCheck.reason}>`,
                targetPort: staticCheck.port ?? 0,
                outcome: "blocked",
                reason: staticCheck.reason,
            });
            return { allowed: false, reason: staticCheck.reason };
        }
        const dnsCheck = await resolveAndValidateEgressTarget(staticCheck.url.hostname, staticCheck.port, {
            resolve: this.#resolve,
            allowedPorts: this.#allowedPorts,
            allowedDomains: this.#config.allowedDomains,
            blockedDomains: this.#config.blockedDomains,
        });
        if (!dnsCheck.allowed) {
            this.#ledger.recordBrowserEgressAudit({
                at: this.#now(),
                nodeId: this.#nodeId,
                botId: scope.botId,
                accountId: scope.accountId,
                targetHost: sanitizeAuditHostname(staticCheck.url.hostname),
                targetPort: staticCheck.port,
                outcome: "blocked",
                reason: dnsCheck.reason,
            });
            return { allowed: false, reason: dnsCheck.reason };
        }
        return { allowed: true };
    }
    /**
     * Controlled external file download inside the user's isolated browser context.
     * Executes ONLY through the per-context egress proxy + `context.route`, enforces
     * sanitized filename, MIME whitelist, single-file size cap, and sandbox total quota,
     * and writes exclusively to `bots/<botId>/users/<accountId>/downloads/` (never executed).
     */
    async downloadFile(scope, input, opts = {}) {
        const { url: validatedUrl } = this.validateTargetUrlOrThrow(scope, input.url);
        const stepTimeoutMs = this.checkTurnBudget(opts.budget, scope);
        const maxBytes = Math.min(this.#config.maxDownloadBytes, this.#sandbox.limits.maxAttachmentBytes);
        const allowedMimes = this.#config.allowedDownloadMimeTypes ?? BOT_ALLOWED_ATTACHMENT_MIME_TYPES;
        return this.withContextOperation(scope.botId, scope.accountId, opts.signal, async (entry) => {
            entry.creatingInternalDownloadPage = true;
            let dlPage;
            try {
                dlPage = await entry.context.newPage();
                entry.internalDownloadPage = dlPage;
            }
            finally {
                entry.creatingInternalDownloadPage = false;
            }
            entry.allowManagedDownload = true;
            entry.lastRouteBlockedReason = null;
            this.#proxy?.clearLastBlockedEvent(entry.contextKey);
            this.attachPageGuards(entry, dlPage);
            let capturedContentType;
            let capturedDisposition;
            let capturedContentLength = null;
            let capturedBlockedReason;
            const onResponse = (resp) => {
                if (resp.request().isNavigationRequest() && resp.request().frame() === dlPage.mainFrame()) {
                    const headers = resp.headers();
                    capturedContentType = headers["content-type"];
                    capturedDisposition = headers["content-disposition"];
                    const blocked = headers[BOT_EGRESS_BLOCKED_HEADER];
                    if (blocked)
                        capturedBlockedReason = blocked;
                    const cl = headers["content-length"];
                    if (cl && /^\d+$/.test(cl.trim())) {
                        capturedContentLength = Number(cl.trim());
                    }
                }
            };
            dlPage.on("response", onResponse);
            let downloadObj = null;
            let tempStagingFile = null;
            const downloadEventPromise = dlPage
                .waitForEvent("download", { timeout: stepTimeoutMs })
                .then(dl => {
                downloadObj = dl;
                return dl;
            })
                .catch(() => null);
            try {
                let navResponse = null;
                let navError = null;
                try {
                    navResponse = await dlPage.goto(validatedUrl.toString(), {
                        waitUntil: "domcontentloaded",
                        timeout: stepTimeoutMs,
                    });
                }
                catch (err) {
                    navError = err;
                }
                // Wait for Playwright's `download` event if navigation triggered an attachment download
                const isDownloadStartingErr = navError instanceof Error && /Download is starting|ERR_ABORTED/i.test(navError.message);
                if (downloadObj || isDownloadStartingErr) {
                    const dl = downloadObj ?? (await downloadEventPromise);
                    if (dl) {
                        if (capturedBlockedReason) {
                            await dl.cancel().catch(() => { });
                            await dl.delete().catch(() => { });
                            if (capturedBlockedReason === "rate_limited") {
                                throw new BotError("transport/rate-limited", "browser/rate-limited: per-domain rate limit exceeded");
                            }
                            throw new BotError("capability/forbidden", `browser/blocked: ${capturedBlockedReason}`, {
                                browserCode: "browser/blocked",
                                reason: capturedBlockedReason,
                            });
                        }
                        // Re-validate final download URL (e.g. after redirects)
                        this.validateTargetUrlOrThrow(scope, dl.url());
                        if (capturedContentLength !== null && capturedContentLength > maxBytes) {
                            await dl.cancel().catch(() => { });
                            await dl.delete().catch(() => { });
                            throw new BotError("attachment/too-large", `download exceeds ${maxBytes} byte limit`, {
                                bytes: capturedContentLength,
                                limitBytes: maxBytes,
                            });
                        }
                        const stagingDir = await this.#sandbox.ensureConfinedSubdir({ botId: scope.botId, accountId: scope.accountId }, "staging/browser-dl");
                        tempStagingFile = join(stagingDir, `dl_${randomBytes(12).toString("hex")}.part`);
                        await dl.saveAs(tempStagingFile);
                        await dl.delete().catch(() => { });
                        const data = await readConfinedTempFileBounded(tempStagingFile, maxBytes);
                        await rm(tempStagingFile, { force: true }).catch(() => { });
                        tempStagingFile = null;
                        const rawName = input.fileName ??
                            extractDispositionFileName(capturedDisposition) ??
                            dl.suggestedFilename() ??
                            filenameFromUrl(dl.url());
                        const mimeType = normalizeMimeType(capturedContentType) || inferMimeFromFileName(rawName) || "application/octet-stream";
                        const registered = await this.#sandbox.registerDownloadDeliverable({ botId: scope.botId, accountId: scope.accountId }, {
                            fileName: rawName,
                            mimeType,
                            data,
                            maxBytes,
                            allowedMimeTypes: allowedMimes,
                            now: this.#now(),
                        });
                        this.#ledger.appendAudit({
                            at: this.#now(),
                            event: "browser.download",
                            nodeId: this.#nodeId,
                            botId: scope.botId,
                            accountId: scope.accountId,
                            subject: registered.summary.deliverableId,
                            outcome: "ok",
                        });
                        return {
                            deliverableId: registered.summary.deliverableId,
                            fileName: registered.summary.fileName,
                            mediaType: registered.summary.mimeType,
                            byteLength: registered.summary.bytes,
                            sha256: registered.summary.sha256,
                            savedPath: registered.savedRelPath,
                        };
                    }
                }
                if (navError) {
                    throw this.classifyBlockedOrNavError(entry, navError, opts.signal, stepTimeoutMs);
                }
                this.throwIfProxyBlockedResponse(navResponse);
                if (!navResponse) {
                    throw new BotError("turn/failed", "download produced no response");
                }
                const status = navResponse.status();
                if (status < 200 || status >= 300) {
                    throw new BotError("turn/failed", `download failed with HTTP status ${status}`);
                }
                this.validateTargetUrlOrThrow(scope, navResponse.url());
                const headers = navResponse.headers();
                const cl = headers["content-length"];
                if (cl && /^\d+$/.test(cl.trim()) && Number(cl.trim()) > maxBytes) {
                    throw new BotError("attachment/too-large", `download exceeds ${maxBytes} byte limit`, {
                        bytes: Number(cl.trim()),
                        limitBytes: maxBytes,
                    });
                }
                const data = await navResponse.body();
                if (data.length > maxBytes) {
                    throw new BotError("attachment/too-large", `download exceeds ${maxBytes} byte limit`, {
                        bytes: data.length,
                        limitBytes: maxBytes,
                    });
                }
                const rawName = input.fileName ??
                    extractDispositionFileName(headers["content-disposition"]) ??
                    filenameFromUrl(navResponse.url());
                const mimeType = normalizeMimeType(headers["content-type"]) || inferMimeFromFileName(rawName) || "application/octet-stream";
                const registered = await this.#sandbox.registerDownloadDeliverable({ botId: scope.botId, accountId: scope.accountId }, {
                    fileName: rawName,
                    mimeType,
                    data,
                    maxBytes,
                    allowedMimeTypes: allowedMimes,
                    now: this.#now(),
                });
                this.#ledger.appendAudit({
                    at: this.#now(),
                    event: "browser.download",
                    nodeId: this.#nodeId,
                    botId: scope.botId,
                    accountId: scope.accountId,
                    subject: registered.summary.deliverableId,
                    outcome: "ok",
                });
                return {
                    deliverableId: registered.summary.deliverableId,
                    fileName: registered.summary.fileName,
                    mediaType: registered.summary.mimeType,
                    byteLength: registered.summary.bytes,
                    sha256: registered.summary.sha256,
                    savedPath: registered.savedRelPath,
                };
            }
            finally {
                entry.allowManagedDownload = false;
                entry.internalDownloadPage = null;
                dlPage.off("response", onResponse);
                if (tempStagingFile) {
                    await rm(tempStagingFile, { force: true }).catch(() => { });
                }
                await dlPage.close().catch(() => { });
            }
        });
    }
    // -------------------------------------------------------------------------
    // Lifecycle: per-user revocation closure & graceful shutdown
    // -------------------------------------------------------------------------
    /**
     * Immediately revokes proxy credentials (severing active egress connections)
     * and closes the isolated Chromium persistent context for `(botId, accountId)`.
     */
    async closeUserContext(botId, accountId, reason = "closed") {
        const key = browserContextKey(botId, accountId);
        this.#abortedLaunches.add(key);
        // Revoke egress proxy credentials FIRST so active sockets die immediately even before Chromium exits.
        const credsRevoked = this.#proxy?.revokeContextCredentials(key) ?? false;
        const entry = this.#contexts.get(key);
        if (!entry) {
            if (credsRevoked) {
                this.#ledger.appendAudit({
                    at: this.#now(),
                    event: "browser.context_closed",
                    nodeId: this.#nodeId,
                    botId,
                    accountId,
                    subject: key,
                    outcome: reason,
                });
            }
            return credsRevoked;
        }
        entry.closed = true;
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
            entry.idleTimer = null;
        }
        this.#contexts.delete(key);
        await entry.context.close().catch(() => { });
        this.#ledger.appendAudit({
            at: this.#now(),
            event: "browser.context_closed",
            nodeId: this.#nodeId,
            botId,
            accountId,
            subject: key,
            outcome: reason,
        });
        return true;
    }
    /**
     * Gracefully closes ALL active Chromium contexts and shuts down the in-process
     * filtering proxy (`server.closeAllConnections()`), leaving zero stray Chromium processes.
     */
    async closeAll() {
        this.#closed = true;
        const entries = [...this.#contexts.values()];
        await Promise.allSettled(entries.map(e => this.closeUserContext(e.botId, e.accountId, "shutdown")));
        // Wait for any in-flight launches to observe `#closed` and self-close
        if (this.#launching.size > 0) {
            await Promise.allSettled([...this.#launching.values()]);
        }
        if (this.#proxyStartPromise) {
            await this.#proxyStartPromise.catch(() => { });
        }
        if (this.#proxy) {
            const p = this.#proxy;
            this.#proxy = null;
            await p.close().catch(() => { });
        }
    }
    // -------------------------------------------------------------------------
    // Mastra V1 read-only whitelist tool factory (mounted via `registry.ts`)
    // -------------------------------------------------------------------------
    createToolsForTurn(scope, opts = {}) {
        const budgetMs = opts.turnBudgetMs ??
            this.#turnBrowserBudgetMsOverride ??
            Math.max(1_000, scope.quotas.maxBrowserMinutesPerTurn * 60_000);
        const budget = { budgetMs, startedAt: null };
        const signal = opts.signal;
        return {
            bot_browser_open: createTool({
                id: "bot_browser_open",
                description: "Open a public http/https URL in the user's isolated read-only browser context and return title, final URL, HTTP status, and bounded sanitized text summary.",
                inputSchema: z.object({
                    url: z.string().min(1).max(2048),
                    waitUntil: z.enum(["domcontentloaded", "load", "networkidle"]).optional(),
                }),
                requireApproval: false,
                execute: async (inputData) => this.openPage(scope, inputData, { signal, budget }),
            }),
            bot_browser_extract: createTool({
                id: "bot_browser_extract",
                description: "Extract visible text, heading outline, or http/https links from the currently open browser page using fixed read-only DOM extraction (optionally scoped by a CSS selector).",
                inputSchema: z.object({
                    mode: z.enum(["text", "headings", "links"]).default("text"),
                    selector: z.string().min(1).max(256).optional(),
                    maxBytes: z.number().int().min(256).max(65_536).optional(),
                }),
                requireApproval: false,
                execute: async (inputData) => this.extractPage(scope, inputData, { signal, budget }),
            }),
            bot_browser_screenshot: createTool({
                id: "bot_browser_screenshot",
                description: "Capture a bounded PNG or JPEG screenshot of the current browser page into the user's isolated sandbox and register it as a deliverable.",
                inputSchema: z.object({
                    format: z.enum(["png", "jpeg"]).default("png"),
                    fullPage: z.boolean().default(false),
                    quality: z.number().int().min(10).max(95).optional(),
                    fileName: z.string().min(1).max(128).optional(),
                }),
                requireApproval: false,
                execute: async (inputData) => this.captureScreenshot(scope, inputData, { signal, budget }),
            }),
            bot_browser_download: createTool({
                id: "bot_browser_download",
                description: "Download an external public file into the user's isolated sandbox downloads/ directory and register it as a deliverable. Requires explicit user confirmation card; SSRF/internal/non-http URLs are rejected fail-closed without confirmation.",
                inputSchema: z.object({
                    url: z.string().min(1).max(2048),
                    fileName: z.string().min(1).max(200).optional(),
                }),
                requireApproval: true,
                beforeApproval: async (inputData) => {
                    try {
                        const check = await this.preValidateDownloadTarget(scope, inputData.url);
                        if (!check.allowed) {
                            return {
                                proceed: false,
                                output: {
                                    error: true,
                                    code: "capability/forbidden",
                                    reason: check.reason,
                                    message: `browser/blocked: ${check.reason}`,
                                },
                            };
                        }
                        return undefined;
                    }
                    catch (error) {
                        // Fail closed: never let an exception fall through Mastra's catch-and-continue approval gate.
                        return {
                            proceed: false,
                            output: {
                                error: true,
                                code: "capability/forbidden",
                                reason: "prevalidation_failed",
                                message: error instanceof Error ? error.message : String(error),
                            },
                        };
                    }
                },
                execute: async (inputData) => this.downloadFile(scope, inputData, { signal, budget }),
            }),
        };
    }
}
