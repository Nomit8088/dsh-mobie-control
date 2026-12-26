import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { BOT_CLI_CONNECTORS, BotError, isCliQrPng, isFeishuVerificationUrl, isGitHubDeviceUserCode, isGitHubDeviceVerificationUrl, } from "@dsh-mobile/protocol";
import { spawnCli } from "./cli-process.js";
import { BotCliStore } from "./cli-store.js";
const GITHUB_ALLOWED_SUBCOMMANDS = new Set([
    "repo",
    "issue",
    "pr",
    "search",
    "run",
    "workflow",
    "release",
    "gist",
    "label",
    "project",
    "api",
    "status",
]);
const GITHUB_BLOCKED_FLAGS = new Set([
    "--input",
    "--body-file",
    "--template",
    "--output",
    "-o",
    "--dir",
    "-D",
    "--clobber",
    "--config",
]);
const CLI_BLOCKED_SUBCOMMANDS = new Set([
    "auth",
    "config",
    "login",
    "logout",
    "upgrade",
    "update",
    "completion",
    "plugin",
    "skill",
    "doctor",
    "env",
    "shell",
    "exec",
    "extension",
    "alias",
]);
const OFFICE_BLOCKED_FLAGS = new Set([
    "--output",
    "-o",
    "--output-qrcode",
    "--config",
    "--app-secret",
    "--token",
]);
const TOKEN_REDACT_RE = /(?:gh[opurs]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|Bearer\s+[A-Za-z0-9._~+/-]{12,})/giu;
const GITHUB_URL_RE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/(?:issues|pull|commit|commits|releases|actions|blob|tree|discussions)(?:\/[A-Za-z0-9_.-]+)*)?/gu;
const FEISHU_URL_RE = /https:\/\/(?:[a-z0-9-]+\.)?(?:feishu\.cn|larksuite\.com)\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]+/gu;
const WECOM_URL_RE = /https:\/\/(?:[a-z0-9-]+\.)?(?:weixin\.qq\.com|qq\.com)\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]+/gu;
const MAX_ARGS = 48;
const MAX_ARG_LENGTH = 8_192;
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024;
const EXEC_TIMEOUT_MS = 30_000;
export function validateCliArgs(connector, args) {
    if (!Array.isArray(args) || args.length === 0 || args.length > MAX_ARGS) {
        throw new BotError("protocol/args-invalid", "CLI args must contain 1 to 48 arguments");
    }
    for (const arg of args) {
        if (typeof arg !== "string" || arg.length === 0 || arg.length > MAX_ARG_LENGTH || arg.includes("\0")) {
            throw new BotError("protocol/args-invalid", "Invalid CLI argument");
        }
    }
    const sub = args[0].toLowerCase();
    if (sub.startsWith("-") || !/^[a-z0-9][a-z0-9:_-]{0,63}$/u.test(sub)) {
        throw new BotError("protocol/args-invalid", "First CLI argument must be a subcommand");
    }
    if (connector === "github") {
        if (!GITHUB_ALLOWED_SUBCOMMANDS.has(sub)) {
            throw new BotError("capability/forbidden", `gh subcommand "${sub}" is not allowed`);
        }
        const second = args[1]?.toLowerCase();
        if ((sub === "repo" && second === "clone") || ((sub === "release" || sub === "run") && second === "download")) {
            throw new BotError("capability/forbidden", `gh ${sub} ${second} is not allowed`);
        }
        for (let i = 1; i < args.length; i++) {
            const token = args[i];
            const flag = token.split("=", 1)[0];
            if (GITHUB_BLOCKED_FLAGS.has(flag)) {
                throw new BotError("capability/forbidden", `gh flag "${flag}" is not allowed`);
            }
            // Block gh api `-F key=@/etc/passwd` / `--field key=@file` local file reads
            if (sub === "api" && (flag === "-F" || flag === "--field" || flag === "-f" || flag === "--raw-field")) {
                const val = token.includes("=") ? token.slice(token.indexOf("=") + 1) : (args[i + 1] ?? "");
                const eqIdx = val.indexOf("=");
                if (eqIdx >= 0 && val.slice(eqIdx + 1).startsWith("@")) {
                    throw new BotError("capability/forbidden", "Reading local files via gh api @file is not allowed");
                }
            }
        }
        return;
    }
    if (CLI_BLOCKED_SUBCOMMANDS.has(sub)) {
        throw new BotError("capability/forbidden", `${connector} subcommand "${sub}" is not allowed`);
    }
    for (let i = 1; i < args.length; i++) {
        const flag = args[i].split("=", 1)[0];
        if (OFFICE_BLOCKED_FLAGS.has(flag)) {
            throw new BotError("capability/forbidden", `${connector} flag "${flag}" is not allowed`);
        }
    }
}
export class BotCliConnections {
    options;
    store;
    sandbox;
    platformId;
    platformOrigin;
    assertAccess;
    now;
    #attempts = new Map();
    #starts = new Map();
    #spawn;
    constructor(options, store, sandbox, platformId, platformOrigin, assertAccess, now) {
        this.options = options;
        this.store = store;
        this.sandbox = sandbox;
        this.platformId = platformId;
        this.platformOrigin = platformOrigin;
        this.assertAccess = assertAccess;
        this.now = now;
        this.#spawn = options.spawn ?? spawnCli;
    }
    get hasActiveWork() { return [...this.#attempts.values()].some(attempt => attempt.child && !attempt.settled); }
    close() {
        for (const attempt of this.#attempts.values())
            attempt.child?.kill();
        this.#attempts.clear();
    }
    advertised() {
        const context = {};
        if (this.options.github)
            context.github = true;
        if (this.options.feishu)
            context.feishu = true;
        if (this.options.wecom)
            context.wecom = true;
        return context.github || context.feishu || context.wecom ? context : undefined;
    }
    isConfigured(connector) {
        return connector === "github" ? Boolean(this.options.github)
            : connector === "feishu" ? Boolean(this.options.feishu)
                : Boolean(this.options.wecom);
    }
    #changes = new Map();
    turnVersion(session, connector) {
        const key = this.accountKey(session, connector);
        return [this.#changes.get(key), this.#changes.get(JSON.stringify([key, session.botId]))];
    }
    isEnabledForBot(session, connector) {
        if (!this.isConfigured(connector))
            return false;
        const row = this.store.get(this.accountKey(session, connector));
        if (!row.connected || row.accountEpoch !== session.authEpoch.account)
            return false;
        return !this.isDisabledForBot(row, session);
    }
    async request(session, request) {
        this.assertAccess(session);
        switch (request.action) {
            case "list": {
                const connections = [];
                for (const connector of BOT_CLI_CONNECTORS) {
                    if (!this.isConfigured(connector))
                        continue;
                    const item = this.view(session, connector);
                    if (item)
                        connections.push(item);
                }
                return { action: "list", connections };
            }
            case "view":
                return { action: "view", connection: this.view(session, request.connector) };
            case "start":
                return this.start(session, request.connector);
            case "token":
                return this.loginWithToken(session, request.token);
            case "status":
            case "cancel":
                return this.settle(session, request.action, request.attemptId);
            case "toggle":
                return { action: "toggle", connection: this.toggle(session, request.connector, request.revision, request.enabled) };
            case "disconnect":
                return { action: "disconnect", connection: await this.disconnect(session, request.connector, request.revision) };
            default:
                throw new BotError("protocol/args-invalid");
        }
    }
    async execute(session, connector, args, signal) {
        this.assertAccess(session);
        validateCliArgs(connector, args);
        if (!this.isEnabledForBot(session, connector)) {
            throw new BotError("capability/unavailable", `${connector} connector is not connected or disabled for this Bot`);
        }
        const dir = await this.authDir(session, connector);
        const result = await this.run(connector, dir, args, signal, EXEC_TIMEOUT_MS);
        const redactedOut = this.redact(result.stdout);
        const redactedErr = this.redact(result.stderr);
        const urls = extractUrls(connector, redactedOut);
        const bounded = boundCliOutput(redactedOut, redactedErr, MAX_TOOL_OUTPUT_BYTES);
        return {
            exitCode: result.code,
            stdout: bounded.stdout,
            stderr: bounded.stderr,
            truncated: result.truncated || bounded.truncated,
            urls,
        };
    }
    isDisabledForBot(row, session) {
        return row.disabledBots.some(entry => entry.botId === session.botId && entry.epoch === session.authEpoch.botGrant);
    }
    view(session, connector) {
        const row = this.store.get(this.accountKey(session, connector));
        if (!row.connected || row.revision === 0)
            return null;
        const currentAccount = row.accountEpoch === session.authEpoch.account;
        return {
            connector,
            label: row.label,
            revision: row.revision,
            state: currentAccount ? "connected" : "reauthorize",
            enabledForBot: currentAccount && !this.isDisabledForBot(row, session),
        };
    }
    async start(session, connector) {
        if (!this.isConfigured(connector)) {
            throw new BotError("capability/unavailable", `${connector} CLI is not installed on this Bot node`);
        }
        this.limit(session.accountId);
        const accountKey = this.accountKey(session, connector);
        for (const attempt of this.#attempts.values()) {
            if (attempt.accountKey === accountKey && attempt.state === "pending") {
                this.finish(attempt, "cancelled");
            }
        }
        const dir = await this.authDir(session, connector);
        if (connector === "github")
            return this.startGitHub(session, dir);
        if (connector === "feishu")
            return this.startFeishu(session, dir);
        return this.startWecom(session, dir);
    }
    async startGitHub(session, dir) {
        let buffer = "";
        let resolveCode;
        let resolved = false;
        const codePromise = new Promise(resolve => {
            resolveCode = value => {
                if (!resolved) {
                    resolved = true;
                    resolve(value);
                }
            };
        });
        const child = this.#spawn({
            bin: this.bin("github"),
            args: ["auth", "login", "-h", "github.com", "-p", "https", "--web", "--insecure-storage", "--clipboard=false"],
            cwd: dir,
            env: this.env("github", dir),
            onOutput: chunk => {
                if (resolved)
                    return;
                buffer += chunk;
                const parsed = parseGitHubDeviceOutput(buffer);
                if (parsed)
                    resolveCode(parsed);
            },
        });
        void child.done.then(() => resolveCode(null));
        const timer = setTimeout(() => resolveCode(null), 12_000);
        const challenge = await codePromise;
        clearTimeout(timer);
        if (!challenge) {
            child.kill();
            throw new BotError("auth/invalid", "GitHub CLI did not return a device login code");
        }
        const expiresAt = this.now() + 14 * 60_000;
        const attempt = this.track(session, "github", expiresAt, child);
        return {
            action: "start",
            connector: "github",
            attemptId: attempt.id,
            expiresAt,
            challenge: {
                kind: "device_code",
                userCode: challenge.userCode,
                verificationUrl: challenge.verificationUrl,
            },
        };
    }
    async loginWithToken(session, token) {
        if (!this.options.github) {
            throw new BotError("capability/unavailable", "GitHub CLI is not installed on this Bot node");
        }
        this.limit(session.accountId);
        const accountKey = this.accountKey(session, "github");
        for (const attempt of this.#attempts.values()) {
            if (attempt.accountKey === accountKey && attempt.state === "pending") {
                this.finish(attempt, "cancelled");
            }
        }
        const dir = await this.authDir(session, "github");
        const login = await this.run("github", dir, ["auth", "login", "-h", "github.com", "-p", "https", "--with-token", "--insecure-storage"], AbortSignal.timeout(20_000), 20_000, `${token}\n`);
        if (login.code !== 0) {
            throw new BotError("auth/invalid", "GitHub token login failed");
        }
        const label = await this.githubLabel(dir);
        if (!label) {
            await rm(dir, { recursive: true, force: true }).catch(() => { });
            throw new BotError("auth/invalid", "GitHub token verification failed");
        }
        this.persistConnected(session, "github", label);
        return { action: "token", connection: this.view(session, "github") };
    }
    async startFeishu(session, dir) {
        const feishu = this.options.feishu;
        if (!feishu)
            throw new BotError("capability/unavailable");
        const hasConfiguredApp = Boolean((feishu.appId && feishu.appSecret) || existsSync(join(dir, "config.json")));
        if (!hasConfiguredApp) {
            return this.startFeishuInit(session, dir);
        }
        const loginArgs = feishu.scopes?.trim()
            ? ["auth", "login", "--scope", feishu.scopes.trim(), "--no-wait", "--json"]
            : ["auth", "login", "--no-wait", "--json"];
        const begun = await this.run("feishu", dir, loginArgs, AbortSignal.timeout(20_000), 20_000);
        const pending = begun.code === 0 ? parseFeishuBegin(begun.stdout) : null;
        if (!pending)
            throw new BotError("auth/invalid", "Feishu login did not start");
        const qrDir = await this.qrDir(session, "feishu");
        const qrPath = join(qrDir, "login.png");
        const qr = await this.qr("feishu", dir, qrDir, ["auth", "qrcode", pending.url, "--output", qrPath], qrPath);
        const expiresAt = this.now() + pending.expiresIn * 1000;
        const child = this.background("feishu", dir, ["auth", "login", "--device-code", pending.deviceCode, "--json"]);
        const attempt = this.track(session, "feishu", expiresAt, child, "login");
        const challenge = qr ? { kind: "url", url: pending.url, qrPngBase64: qr } : { kind: "url", url: pending.url };
        return { action: "start", connector: "feishu", attemptId: attempt.id, expiresAt, challenge };
    }
    async startFeishuInit(session, dir) {
        let buffer = "";
        let resolveUrl;
        let resolved = false;
        const urlPromise = new Promise(resolve => {
            resolveUrl = value => {
                if (!resolved) {
                    resolved = true;
                    resolve(value);
                }
            };
        });
        const child = this.#spawn({
            bin: this.bin("feishu"),
            args: ["config", "init", "--new", "--lang", "zh"],
            cwd: dir,
            env: this.env("feishu", dir),
            onOutput: chunk => {
                if (resolved)
                    return;
                buffer += chunk;
                const parsed = parseFeishuInitUrl(buffer);
                if (parsed)
                    resolveUrl(parsed);
            },
        });
        void child.done.then(() => resolveUrl(null));
        const timer = setTimeout(() => resolveUrl(null), 20_000);
        const url = await urlPromise;
        clearTimeout(timer);
        if (!url) {
            child.kill();
            throw new BotError("auth/invalid", "Feishu CLI did not return an app setup URL");
        }
        const qrDir = await this.qrDir(session, "feishu");
        const qrPath = join(qrDir, "login.png");
        const qr = await this.qr("feishu", dir, qrDir, ["auth", "qrcode", url, "--output", qrPath], qrPath);
        const expiresAt = this.now() + 10 * 60_000;
        const attempt = this.track(session, "feishu", expiresAt, child, "init");
        const challenge = qr ? { kind: "url", url, qrPngBase64: qr } : { kind: "url", url };
        return { action: "start", connector: "feishu", attemptId: attempt.id, expiresAt, challenge };
    }
    async startWecom(session, dir) {
        const qrDir = await this.qrDir(session, "wecom");
        const png = join(qrDir, "login.png");
        // Clear any stale QR from a previous attempt so readQr never serves an old image.
        await rm(png, { force: true }).catch(() => { });
        const child = this.#spawn({
            bin: this.bin("wecom"),
            args: ["auth", "init", "--noninteractive", "--no-browser", "--output-qrcode", png],
            cwd: qrDir,
            env: this.env("wecom", dir),
        });
        const qr = await this.readQr(png, 12_000);
        if (!qr) {
            child.kill();
            throw new BotError("auth/invalid", "WeCom login did not produce a QR code");
        }
        const expiresAt = this.now() + 5 * 60_000;
        const attempt = this.track(session, "wecom", expiresAt, child);
        return { action: "start", connector: "wecom", attemptId: attempt.id, expiresAt, challenge: { kind: "qr", qrPngBase64: qr } };
    }
    async settle(session, action, attemptId) {
        const attempt = this.#attempts.get(attemptId);
        if (!attempt || attempt.owner !== this.owner(session))
            return { action, state: "expired" };
        if (attempt.state === "pending" && attempt.expiresAt <= this.now())
            this.finish(attempt, "expired");
        if (action === "cancel" && attempt.state === "pending")
            this.finish(attempt, "cancelled");
        if (attempt.state === "pending" && attempt.settled && attempt.result) {
            attempt.state = await this.settledState(session, attempt);
            if (attempt.state === "connected")
                await this.persistAfterAttempt(session, attempt);
        }
        return { action, state: attempt.state };
    }
    // lark-cli `auth login --device-code` stores the user token and then exits with a non-zero
    // code (3, "ExitAuth") when the user completed authorization but not all requested scopes were
    // granted (e.g. a fresh personal app only has a subset of the business-domain scopes enabled).
    // A zero exit alone therefore under-reports success: confirm the real token state before
    // declaring failure, otherwise the app is stuck in "pending/failed" and each retry re-runs the
    // device flow, invalidating the authorization URL the user just approved.
    async settledState(session, attempt) {
        if (attempt.result.code === 0)
            return "connected";
        if (attempt.connector === "feishu") {
            const dir = await this.authDir(session, "feishu");
            if ((await this.feishuAuthStatus(dir)).loggedIn)
                return "connected";
        }
        return "failed";
    }
    toggle(session, connector, revision, enabled) {
        const key = this.accountKey(session, connector);
        const row = this.store.get(key);
        if (row.revision !== revision || !row.connected)
            throw new BotError("cli/connection-conflict");
        if (row.accountEpoch !== session.authEpoch.account)
            throw new BotError("permission/denied", "CLI login must be renewed");
        const disabledBots = row.disabledBots.filter(item => item.botId !== session.botId);
        if (!enabled)
            disabledBots.push({ botId: session.botId, epoch: session.authEpoch.botGrant });
        this.store.write(key, row, { ...row, revision: row.revision + 1, disabledBots });
        this.#changes.set(JSON.stringify([key, session.botId]), row.revision + 1);
        return this.view(session, connector);
    }
    async disconnect(session, connector, revision) {
        const key = this.accountKey(session, connector);
        const row = this.store.get(key);
        if (row.revision !== revision || !row.connected)
            throw new BotError("cli/connection-conflict");
        for (const attempt of this.#attempts.values()) {
            if (attempt.accountKey === key && attempt.state === "pending")
                this.finish(attempt, "cancelled");
        }
        const dir = await this.authDir(session, connector);
        if (connector === "github") {
            await this.run(connector, dir, ["auth", "logout", "-h", "github.com"], AbortSignal.timeout(10_000), 10_000).catch(() => { });
        }
        else if (connector === "feishu") {
            await this.run(connector, dir, ["auth", "logout", "--json"], AbortSignal.timeout(10_000), 10_000).catch(() => { });
        }
        await rm(dir, { recursive: true, force: true });
        this.store.write(key, row, { ...row, revision: row.revision + 1, connected: false, label: "", disabledBots: [] });
        this.#changes.set(key, row.revision + 1);
        return null;
    }
    async persistAfterAttempt(session, attempt) {
        const dir = await this.authDir(session, attempt.connector);
        if (attempt.connector === "feishu" && attempt.phase === "init") {
            const status = await this.feishuAuthStatus(dir);
            if (status.loggedIn) {
                this.persistConnected(session, "feishu", status.label);
            }
            else {
                const key = this.accountKey(session, "feishu");
                const row = this.store.get(key);
                this.store.write(key, row, {
                    revision: row.revision + 1,
                    label: "应用已初始化，请继续授权",
                    accountEpoch: 0,
                    connected: true,
                    disabledBots: [],
                });
            }
            return;
        }
        const label = attempt.connector === "github"
            ? (await this.githubLabel(dir)) ?? "GitHub"
            : attempt.connector === "feishu"
                ? (await this.feishuAuthStatus(dir)).label
                : "企业微信";
        this.persistConnected(session, attempt.connector, label);
    }
    persistConnected(session, connector, label) {
        const key = this.accountKey(session, connector);
        const row = this.store.get(key);
        this.#changes.set(key, row.revision + 1);
        this.store.write(key, row, {
            revision: row.revision + 1,
            label,
            accountEpoch: session.authEpoch.account,
            connected: true,
            disabledBots: [],
        });
    }
    async githubLabel(dir) {
        const api = await this.run("github", dir, ["api", "user", "--jq", ".login"], AbortSignal.timeout(10_000), 10_000);
        if (api.code === 0) {
            const login = api.stdout.trim();
            if (/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u.test(login))
                return login;
        }
        const status = await this.run("github", dir, ["auth", "status", "-h", "github.com"], AbortSignal.timeout(10_000), 10_000);
        const combined = `${status.stdout}\n${status.stderr}`;
        const match = /Logged in to github\.com account ([A-Za-z0-9][A-Za-z0-9-]{0,38})/u.exec(combined);
        if (match?.[1])
            return match[1];
        return status.code === 0 ? "GitHub" : null;
    }
    async feishuAuthStatus(dir) {
        const status = await this.run("feishu", dir, ["auth", "status", "--json"], AbortSignal.timeout(10_000), 10_000);
        if (status.code !== 0)
            return { loggedIn: false, label: "飞书" };
        try {
            const parsed = JSON.parse(status.stdout);
            const user = parsed.identities?.user;
            const name = user?.userName;
            const validName = typeof name === "string" && name.trim() === name && name.length > 0 && name.length <= 80 && !/[\p{Cc}]/u.test(name);
            const loggedIn = validName || user?.loggedIn === true || user?.status === "active" || user?.status === "ready";
            return { loggedIn, label: validName ? name : "飞书" };
        }
        catch { /* keep generic label */ }
        return { loggedIn: false, label: "飞书" };
    }
    track(session, connector, expiresAt, child, phase) {
        const attempt = {
            id: randomBytes(16).toString("base64url"),
            owner: this.owner(session),
            accountKey: this.accountKey(session, connector),
            connector,
            ...(phase ? { phase } : {}),
            expiresAt,
            state: "pending",
            settled: false,
            child,
        };
        void child.done.then(result => {
            attempt.result = result;
            attempt.settled = true;
        });
        this.#attempts.set(attempt.id, attempt);
        return attempt;
    }
    finish(attempt, state) {
        attempt.child?.kill();
        attempt.state = state;
    }
    async authDir(session, connector) {
        return this.sandbox.ensureAccountConfinedSubdir(session.accountId, `cli-auth/${connector}`);
    }
    async qrDir(session, connector) {
        return this.sandbox.ensureAccountConfinedSubdir(session.accountId, `cli-qr/${connector}`);
    }
    background(connector, dir, args) {
        return this.#spawn({ bin: this.bin(connector), args, cwd: dir, env: this.env(connector, dir) });
    }
    async run(connector, dir, args, signal, timeoutMs, stdinText, cwd = dir) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const abort = () => controller.abort();
        signal.addEventListener("abort", abort, { once: true });
        try {
            return await this.#spawn({
                bin: this.bin(connector),
                args,
                cwd,
                env: this.env(connector, dir),
                stdinText,
                signal: controller.signal,
            }).done;
        }
        finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
        }
    }
    async qr(connector, dir, cwd, args, png) {
        const result = await this.run(connector, dir, args, AbortSignal.timeout(10_000), 10_000, undefined, cwd).catch(() => null);
        if (!result || result.code !== 0)
            return undefined;
        return this.readQr(png, 1_000);
    }
    async readQr(png, timeoutMs) {
        const started = Date.now();
        while (Date.now() - started <= timeoutMs) {
            let bytes;
            try {
                bytes = await readFile(png);
            }
            catch {
                // Not created yet; keep waiting for the CLI to write it.
                await new Promise(resolve => setTimeout(resolve, 50));
                continue;
            }
            // QR writers (notably wecom-cli) create the file first and then write the PNG in a
            // separate step, so a freshly created file can be empty/partial for ~100ms. Only accept a
            // complete, valid PNG and keep polling otherwise — returning early here deleted the
            // in-progress file and made WeCom connect fail instantly with "auth/invalid".
            const encoded = bytes.toString("base64");
            if (bytes.length >= 24 && bytes.length <= 65_536 && bytes[0] === 0x89 && isCliQrPng(encoded)) {
                await rm(png, { force: true }).catch(() => { });
                return encoded;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return undefined;
    }
    bin(connector) {
        const bin = connector === "github" ? this.options.github?.bin
            : connector === "feishu" ? this.options.feishu?.bin
                : this.options.wecom?.bin;
        if (!bin || !bin.startsWith("/") || bin.length > 512 || bin.includes("\0") || bin.split("/").includes("..")) {
            throw new BotError("capability/unavailable", `${connector} CLI binary is not configured`);
        }
        return bin;
    }
    env(connector, dir) {
        const base = {
            PATH: "/usr/local/bin:/usr/bin:/bin",
            HOME: dir,
            TMPDIR: dir,
            XDG_CONFIG_HOME: dir,
            LANG: "C.UTF-8",
            NO_COLOR: "1",
        };
        if (connector === "github") {
            return {
                ...base,
                GH_CONFIG_DIR: dir,
                GH_BROWSER: "true",
                GH_NO_UPDATE_NOTIFIER: "1",
                GH_PROMPT_DISABLED: "0",
            };
        }
        if (connector === "wecom")
            return { ...base, WECOM_CLI_CONFIG_DIR: dir };
        const feishu = this.options.feishu;
        if (!feishu)
            throw new BotError("capability/unavailable");
        return {
            ...base,
            LARKSUITE_CLI_CONFIG_DIR: dir,
            ...(feishu.appId && feishu.appSecret ? {
                LARKSUITE_CLI_APP_ID: feishu.appId,
                LARKSUITE_CLI_APP_SECRET: feishu.appSecret,
            } : {}),
            LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
            LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
        };
    }
    redact(text) {
        let cleaned = text.replace(TOKEN_REDACT_RE, "[REDACTED]");
        if (this.options.feishu?.appSecret) {
            cleaned = cleaned.replaceAll(this.options.feishu.appSecret, "[REDACTED]");
        }
        return cleaned;
    }
    limit(accountId) {
        const now = this.now();
        const recent = (this.#starts.get(accountId) ?? []).filter(at => now - at < 10 * 60_000);
        if (recent.length >= 8)
            throw new BotError("transport/rate-limited", "CLI login is temporarily rate-limited");
        recent.push(now);
        this.#starts.set(accountId, recent);
    }
    accountKey(session, connector) {
        return JSON.stringify([this.platformId, this.platformOrigin, session.nodeId, session.accountId, connector]);
    }
    owner(session) {
        const { authEpoch } = session;
        return JSON.stringify([
            session.nodeId, session.accountId, session.botId, session.loginSessionId,
            session.registrationId, session.deviceId, session.deviceKeyFingerprint,
            authEpoch.account, authEpoch.node, authEpoch.registration, authEpoch.botGrant,
        ]);
    }
}
function parseGitHubDeviceOutput(output) {
    const codeMatch = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/u.exec(output);
    const urlMatch = /(https:\/\/github\.com\/login\/device)\b/u.exec(output);
    if (!codeMatch?.[1] || !urlMatch?.[1])
        return null;
    if (!isGitHubDeviceUserCode(codeMatch[1]) || !isGitHubDeviceVerificationUrl(urlMatch[1]))
        return null;
    return { userCode: codeMatch[1], verificationUrl: urlMatch[1] };
}
function parseFeishuInitUrl(output) {
    const match = /https:\/\/(?:open|accounts|passport)\.(?:feishu\.cn|larksuite\.com)\/[^\s"'<>]+/u.exec(output);
    if (!match?.[0])
        return null;
    const candidate = match[0].replace(/[.,;:!?)]+$/u, "");
    return isFeishuVerificationUrl(candidate) ? candidate : null;
}
function parseFeishuBegin(stdout) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null)
        return null;
    const record = parsed;
    if (!isFeishuVerificationUrl(record.verification_url))
        return null;
    if (typeof record.device_code !== "string" || !/^[A-Za-z0-9._~-]{8,256}$/u.test(record.device_code))
        return null;
    if (typeof record.expires_in !== "number" || !Number.isInteger(record.expires_in) || record.expires_in < 30 || record.expires_in > 900)
        return null;
    return { url: record.verification_url, deviceCode: record.device_code, expiresIn: record.expires_in };
}
function extractUrls(connector, stdout) {
    const regex = connector === "github" ? GITHUB_URL_RE : connector === "feishu" ? FEISHU_URL_RE : WECOM_URL_RE;
    const seen = new Set();
    for (const match of stdout.matchAll(regex)) {
        const url = match[0];
        if (url.length <= 1024)
            seen.add(url);
        if (seen.size >= 8)
            break;
    }
    return [...seen];
}
function boundCliOutput(stdout, stderr, maxBytes) {
    let out = stdout;
    let err = stderr;
    let truncated = false;
    const errBudget = Math.min(4 * 1024, Math.floor(maxBytes / 4));
    if (Buffer.byteLength(err, "utf8") > errBudget) {
        err = Buffer.from(err, "utf8").subarray(0, errBudget).toString("utf8").replace(/\uFFFD$/u, "");
        truncated = true;
    }
    const outBudget = Math.max(1024, maxBytes - Buffer.byteLength(err, "utf8"));
    if (Buffer.byteLength(out, "utf8") > outBudget) {
        out = Buffer.from(out, "utf8").subarray(0, outBudget).toString("utf8").replace(/\uFFFD$/u, "");
        truncated = true;
    }
    return { stdout: out, stderr: err, truncated };
}
