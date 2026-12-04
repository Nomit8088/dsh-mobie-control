import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { BotError, isFeishuVerificationUrl, isOfficeCliQrPng, officeCliServices, } from "@dsh-mobile/protocol";
import { spawnOfficeCli } from "./office-cli-process.js";
import { BotOfficeCliStore } from "./office-cli-store.js";
const FEISHU_SCOPES = {
    calendar: "calendar:calendar:readonly",
    docs: "search:docs:read",
};
const SECRET_KEY = /token|secret|password|device_code|credential|authorization/i;
const READ_URL = /^https:\/\/([a-z0-9.-]+\.)?(feishu\.cn|larksuite\.com|weixin\.qq\.com|qq\.com)(\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]*)?$/u;
export class BotOfficeCliConnections {
    options;
    store;
    sandbox;
    assertAccess;
    now;
    #attempts = new Map();
    #starts = new Map();
    #spawn;
    constructor(options, store, sandbox, assertAccess, now) {
        this.options = options;
        this.store = store;
        this.sandbox = sandbox;
        this.assertAccess = assertAccess;
        this.now = now;
        this.#spawn = options.spawn ?? spawnOfficeCli;
    }
    close() {
        for (const attempt of this.#attempts.values())
            attempt.child?.kill();
        this.#attempts.clear();
    }
    advertised() {
        const context = {};
        if (this.options.feishu)
            context.feishu = true;
        if (this.options.wecom)
            context.wecom = true;
        return context.feishu || context.wecom ? context : undefined;
    }
    granted(session, connector) {
        const row = this.store.get(this.key(session, connector));
        if (!row.connected || row.accountEpoch !== session.authEpoch.account || row.botGrantEpoch !== session.authEpoch.botGrant)
            return [];
        return officeCliServices(connector).filter(service => row.granted.includes(service) && row.available.includes(service));
    }
    async request(session, request) {
        this.assertAccess(session);
        switch (request.action) {
            case "view": return { action: "view", connection: this.view(session, request.connector) };
            case "start": return this.start(session, request.connector, request.services);
            case "status":
            case "cancel": return this.settle(session, request.action, request.attemptId);
            case "grant": return { action: "grant", connection: this.grant(session, request.connector, request.revision, request.services) };
            case "disconnect": return { action: "disconnect", connection: await this.disconnect(session, request.connector, request.revision) };
            default: throw new BotError("protocol/args-invalid");
        }
    }
    async execute(session, request, signal) {
        this.assertAccess(session);
        if (!this.granted(session, request.connector).includes(request.service)) {
            throw new BotError("capability/unavailable", "Office CLI access is unavailable for this Bot");
        }
        const dir = await this.authDir(session, request.connector);
        const args = readArgs(request);
        const result = await this.run(request.connector, dir, args, signal, 20_000);
        if (result.code !== 0)
            throw new BotError("search/failed", "Office CLI read failed");
        return extractItems(result.stdout);
    }
    view(session, connector) {
        const row = this.store.get(this.key(session, connector));
        if (!row.connected || row.revision === 0)
            return null;
        const currentAccount = row.accountEpoch === session.authEpoch.account;
        const services = officeCliServices(connector).filter(service => row.available.includes(service));
        const granted = currentAccount && row.botGrantEpoch === session.authEpoch.botGrant
            ? services.filter(service => row.granted.includes(service)) : [];
        return {
            connector, label: row.label, revision: row.revision,
            state: currentAccount ? "connected" : "reauthorize", services, grantedServices: granted,
        };
    }
    async start(session, connector, services) {
        if ((connector === "feishu" && !this.options.feishu) || (connector === "wecom" && !this.options.wecom)) {
            throw new BotError("capability/unavailable");
        }
        this.limit(session.accountId);
        for (const attempt of this.#attempts.values()) {
            if (attempt.owner === this.owner(session) && attempt.connector === connector && attempt.state === "pending") {
                this.finish(attempt, "cancelled");
            }
        }
        const dir = await this.authDir(session, connector);
        if (connector === "feishu")
            return this.startFeishu(session, dir, services);
        return this.startWecom(session, dir, services);
    }
    async startFeishu(session, dir, services) {
        const scope = services.map(service => FEISHU_SCOPES[service]).join(" ");
        const begun = await this.run("feishu", dir, ["auth", "login", "--scope", scope, "--no-wait", "--json"], AbortSignal.timeout(20_000), 20_000);
        const pending = begun.code === 0 ? parseFeishuBegin(begun.stdout) : null;
        if (!pending)
            throw new BotError("auth/invalid", "Feishu login did not start");
        const qr = await this.qr("feishu", dir, ["auth", "qrcode", pending.url, "--output", `${dir}/login.png`], `${dir}/login.png`);
        const expiresAt = this.now() + pending.expiresIn * 1000;
        const child = this.background("feishu", dir, ["auth", "login", "--device-code", pending.deviceCode, "--json"]);
        const attempt = this.track(session, "feishu", services, expiresAt, child);
        const challenge = qr ? { kind: "url", url: pending.url, qrPngBase64: qr } : { kind: "url", url: pending.url };
        return { action: "start", connector: "feishu", attemptId: attempt.id, expiresAt, challenge };
    }
    async startWecom(session, dir, services) {
        const png = `${dir}/login.png`;
        const child = this.background("wecom", dir, ["auth", "init", "--noninteractive", "--no-browser", "--output-qrcode", png]);
        const qr = await this.readQr(png, 8_000);
        if (!qr) {
            child.kill();
            throw new BotError("auth/invalid", "WeCom login did not produce a QR code");
        }
        const expiresAt = this.now() + 5 * 60_000;
        const attempt = this.track(session, "wecom", services, expiresAt, child);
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
            attempt.state = attempt.result.code === 0 ? "connected" : "failed";
            if (attempt.state === "connected")
                await this.persist(session, attempt);
        }
        return { action, state: attempt.state };
    }
    grant(session, connector, revision, services) {
        const key = this.key(session, connector);
        const row = this.store.get(key);
        if (row.revision !== revision || !row.connected)
            throw new BotError("office-cli/connection-conflict");
        if (row.accountEpoch !== session.authEpoch.account)
            throw new BotError("permission/denied", "Office CLI login must be renewed");
        if (services.some(service => !row.available.includes(service)))
            throw new BotError("permission/denied", "Those services are not on this login");
        const next = {
            ...row, revision: row.revision + 1, botGrantEpoch: session.authEpoch.botGrant, granted: [...services],
        };
        this.store.write(key, row, next);
        return this.view(session, connector);
    }
    async disconnect(session, connector, revision) {
        const key = this.key(session, connector);
        const row = this.store.get(key);
        if (row.revision !== revision || !row.connected)
            throw new BotError("office-cli/connection-conflict");
        for (const attempt of this.#attempts.values()) {
            if (attempt.owner === this.owner(session) && attempt.connector === connector && attempt.state === "pending")
                this.finish(attempt, "cancelled");
        }
        const dir = await this.authDir(session, connector);
        if (connector === "feishu") {
            await this.run(connector, dir, ["auth", "logout", "--json"], AbortSignal.timeout(10_000), 10_000).catch(() => { });
        }
        await rm(dir, { recursive: true, force: true });
        this.store.write(key, row, { ...row, revision: row.revision + 1, connected: false, available: [], granted: [], label: "" });
        return null;
    }
    async persist(session, attempt) {
        const dir = await this.authDir(session, attempt.connector);
        const label = attempt.connector === "feishu" ? await this.feishuLabel(dir) : "企业微信";
        const key = this.key(session, attempt.connector);
        const row = this.store.get(key);
        const next = {
            revision: row.revision + 1,
            label,
            accountEpoch: session.authEpoch.account,
            botGrantEpoch: session.authEpoch.botGrant,
            available: [...attempt.services],
            granted: [],
            connected: true,
        };
        this.store.write(key, row, next);
    }
    async feishuLabel(dir) {
        const status = await this.run("feishu", dir, ["auth", "status", "--json"], AbortSignal.timeout(10_000), 10_000);
        if (status.code !== 0)
            return "飞书";
        try {
            const parsed = JSON.parse(status.stdout);
            const name = parsed.identities?.user?.userName;
            if (typeof name === "string" && name.trim() === name && name.length > 0 && name.length <= 80 && !/[\p{Cc}]/u.test(name))
                return name;
        }
        catch { /* keep the generic label */ }
        return "飞书";
    }
    track(session, connector, services, expiresAt, child) {
        const attempt = {
            id: randomBytes(16).toString("base64url"),
            owner: this.owner(session),
            connector,
            services,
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
        const scope = { botId: session.botId, accountId: session.accountId };
        await this.sandbox.ensureConfinedSubdir(scope, "cli-auth");
        return this.sandbox.ensureConfinedSubdir(scope, `cli-auth/${connector}`);
    }
    background(connector, dir, args) {
        return this.#spawn({ bin: this.bin(connector), args, cwd: dir, env: this.env(connector, dir) });
    }
    async run(connector, dir, args, signal, timeoutMs) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const abort = () => controller.abort();
        signal.addEventListener("abort", abort, { once: true });
        try {
            return await this.#spawn({ bin: this.bin(connector), args, cwd: dir, env: this.env(connector, dir), signal: controller.signal }).done;
        }
        finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
        }
    }
    async qr(connector, dir, args, png) {
        const result = await this.run(connector, dir, args, AbortSignal.timeout(10_000), 10_000).catch(() => null);
        if (!result || result.code !== 0)
            return undefined;
        return this.readQr(png, 1_000);
    }
    async readQr(png, timeoutMs) {
        const started = Date.now();
        while (Date.now() - started <= timeoutMs) {
            try {
                const bytes = await readFile(png);
                await rm(png, { force: true }).catch(() => { });
                const encoded = bytes.toString("base64");
                if (bytes.length >= 24 && bytes.length <= 65_536 && bytes[0] === 0x89 && isOfficeCliQrPng(encoded))
                    return encoded;
                return undefined;
            }
            catch {
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }
        return undefined;
    }
    bin(connector) {
        const bin = connector === "feishu" ? this.options.feishu?.bin : this.options.wecom?.bin;
        if (!bin || !bin.startsWith("/") || bin.length > 512 || bin.includes("\0") || bin.split("/").includes("..")) {
            throw new BotError("capability/unavailable", "Office CLI binary is not configured");
        }
        return bin;
    }
    env(connector, dir) {
        const base = { PATH: "/usr/bin:/bin", HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir, LANG: "C.UTF-8" };
        if (connector === "wecom")
            return { ...base, WECOM_CLI_CONFIG_DIR: dir };
        const feishu = this.options.feishu;
        if (!feishu)
            throw new BotError("capability/unavailable");
        return {
            ...base,
            LARKSUITE_CLI_CONFIG_DIR: dir,
            LARKSUITE_CLI_APP_ID: feishu.appId,
            LARKSUITE_CLI_APP_SECRET: feishu.appSecret,
            LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
            LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
        };
    }
    limit(accountId) {
        const now = this.now();
        const recent = (this.#starts.get(accountId) ?? []).filter(at => now - at < 10 * 60_000);
        if (recent.length >= 6)
            throw new BotError("transport/rate-limited", "Office CLI login is temporarily limited");
        recent.push(now);
        this.#starts.set(accountId, recent);
    }
    key(session, connector) {
        return JSON.stringify([session.botId, session.accountId, connector]);
    }
    owner(session) {
        const { authEpoch } = session;
        return JSON.stringify([session.nodeId, session.accountId, session.botId, session.loginSessionId,
            session.registrationId, session.deviceId, session.deviceKeyFingerprint,
            authEpoch.account, authEpoch.node, authEpoch.registration, authEpoch.botGrant]);
    }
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
function readArgs(request) {
    if (request.connector === "feishu" && request.service === "calendar") {
        if (request.query !== undefined)
            throw new BotError("protocol/args-invalid", "Feishu calendar does not take a query");
        return ["calendar", "+agenda", "--as", "user", "--format", "json"];
    }
    const query = request.query ?? "";
    if ([...query].length < 1 || [...query].length > 30 || /[\p{Cc}\p{Cf}]/u.test(query)) {
        throw new BotError("protocol/args-invalid", "Office CLI query must be 1-30 characters");
    }
    if (request.connector === "feishu" && request.service === "docs") {
        return ["drive", "+search", "--query", query, "--page-size", "8", "--as", "user", "--format", "json"];
    }
    if (request.connector === "wecom" && request.service === "doc") {
        return ["doc", "search", "--json", JSON.stringify({ keywords: [query], limit: 10 })];
    }
    throw new BotError("protocol/args-invalid", "Unsupported office CLI read");
}
function extractItems(stdout) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        throw new BotError("search/failed", "Office CLI returned an unreadable result");
    }
    const items = [];
    collect(parsed, items, 0);
    return items.slice(0, 8);
}
function collect(value, items, depth) {
    if (items.length >= 8 || depth > 5 || value === null || typeof value !== "object")
        return;
    if (Array.isArray(value)) {
        for (const entry of value)
            collect(entry, items, depth + 1);
        return;
    }
    const record = value;
    const title = text(record, ["title", "summary", "subject", "name"]);
    if (title && !items.some(item => item.title === title)) {
        const url = httpsUrl(record);
        const excerpt = strip(text(record, ["summary_highlighted", "excerpt", "snippet", "description"]) ?? title);
        items.push({ title: clip(title, 160), ...(url ? { url } : {}), excerpt: clip(excerpt, 240) });
    }
    for (const [key, child] of Object.entries(record)) {
        if (SECRET_KEY.test(key) || child === null || typeof child !== "object")
            continue;
        collect(child, items, depth + 1);
    }
}
function text(record, keys) {
    for (const key of keys) {
        const value = record[key];
        if (typeof value === "string" && value.trim() && !/[\p{Cc}]/u.test(value))
            return value.trim();
    }
    return undefined;
}
function httpsUrl(record) {
    for (const key of ["url", "link", "href"]) {
        const value = record[key];
        if (typeof value === "string" && value.length <= 1024 && READ_URL.test(value))
            return value;
    }
    return undefined;
}
function strip(value) {
    return value.replace(/<\/?h[a-z]?>/giu, "");
}
function clip(value, max) {
    return [...value].slice(0, max).join("");
}
