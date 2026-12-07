/**
 * Manages CetusComputerHelper.app lifecycle (LaunchServices spawn, keep-alive,
 * clean teardown), 0600 Unix Domain Socket NDJSON + raw binary frame transport,
 * and sensitive application blacklist enforcement.
 */
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { createConnection } from "node:net";
import { DEFAULT_BLOCKED_APP_RULES } from "./config.js";
import { ComputerError, } from "./types.js";
const BLOCKED_APP_NAME_PATTERNS = [
    { pattern: /^keychain\s*access$|^钥匙串访问$/iu, reason: "Keychain Access is protected" },
    { pattern: /^passwords?$|^密码$/iu, reason: "Apple Passwords is protected" },
    { pattern: /^1password(?:\s+\d+)?$/iu, reason: "1Password is protected" },
    { pattern: /^bitwarden$/iu, reason: "Bitwarden is protected" },
    { pattern: /^lastpass$/iu, reason: "LastPass is protected" },
    { pattern: /^dashlane$/iu, reason: "Dashlane is protected" },
    { pattern: /^keepassxc$/iu, reason: "KeePassXC is protected" },
];
export class SensitiveAppPolicy {
    rules;
    constructor(rules = DEFAULT_BLOCKED_APP_RULES) {
        this.rules = rules;
    }
    matchApp(target) {
        const bundleId = (target.bundleId ?? "").trim();
        const bundleLower = bundleId.toLowerCase();
        const appName = (target.appName ?? "").trim();
        const title = (target.title ?? "").trim();
        if (bundleLower) {
            for (const rule of this.rules) {
                const prefix = rule.bundleIdPrefix.toLowerCase();
                const matchesPrefix = prefix.endsWith(".")
                    ? bundleLower.startsWith(prefix)
                    : bundleLower === prefix || bundleLower.startsWith(prefix + ".");
                if (!matchesPrefix)
                    continue;
                if (!rule.titlePatterns || rule.titlePatterns.length === 0) {
                    return { blocked: true, app: appName || bundleId, bundleId, reason: rule.reason };
                }
                if (title && rule.titlePatterns.some((re) => re.test(title))) {
                    return { blocked: true, app: appName || bundleId, bundleId, reason: rule.reason };
                }
            }
        }
        if (appName) {
            for (const entry of BLOCKED_APP_NAME_PATTERNS) {
                if (entry.pattern.test(appName)) {
                    return { blocked: true, app: appName, bundleId: bundleId || undefined, reason: entry.reason };
                }
            }
            // System Settings / 系统设置 with sensitive panel title
            if (/^(?:system\s*settings|system\s*preferences|系统设置|系统偏好设置)$/iu.test(appName) && title) {
                for (const rule of this.rules) {
                    if (rule.titlePatterns?.some((re) => re.test(title))) {
                        return { blocked: true, app: appName, bundleId: bundleId || undefined, reason: rule.reason };
                    }
                }
            }
        }
        return { blocked: false };
    }
    /**
     * Check whether a sensitive app is currently frontmost OR visible on the Bot display.
     * Per docs/bot/mac-computer.md §4.2: blocks Bot automated observe and mouse/keyboard injection.
     */
    checkStatus(status) {
        if (status.frontmostApp) {
            // Also inspect any Bot-display window title belonging to the frontmost app (e.g. System Settings pane).
            const frontTitles = status.botDisplayWindows
                .filter((w) => w.pid === status.frontmostApp.pid || (w.bundleId && w.bundleId === status.frontmostApp.bundleId))
                .map((w) => w.title);
            if (frontTitles.length === 0) {
                const res = this.matchApp({
                    bundleId: status.frontmostApp.bundleId,
                    appName: status.frontmostApp.name,
                });
                if (res.blocked)
                    return res;
            }
            else {
                for (const title of frontTitles) {
                    const res = this.matchApp({
                        bundleId: status.frontmostApp.bundleId,
                        appName: status.frontmostApp.name,
                        title,
                    });
                    if (res.blocked)
                        return res;
                }
            }
        }
        for (const win of status.botDisplayWindows) {
            const res = this.matchApp({
                bundleId: win.bundleId,
                appName: win.app,
                title: win.title,
            });
            if (res.blocked)
                return res;
        }
        return { blocked: false };
    }
    assertAllowedTarget(target) {
        const res = this.matchApp(target);
        if (res.blocked) {
            throw new ComputerError("computer/blocked-app", `${res.reason ?? "Target application is protected"}; switch to human takeover on phone to operate it`, { app: res.app, bundleId: res.bundleId });
        }
    }
    assertStatusAllowed(status) {
        const res = this.checkStatus(status);
        if (res.blocked) {
            throw new ComputerError("computer/blocked-app", `${res.reason ?? "Protected application detected on screen"}; switch to human takeover on phone`, { app: res.app, bundleId: res.bundleId });
        }
    }
}
const BINARY_FRAME_MAGIC = 0x01;
const BINARY_FRAME_HEADER_BYTES = 21; // 1B magic + 4B seq + 8B tsMs + 2B w + 2B h + 4B jpegLen
const MAX_HELPER_FRAME_BYTES = 4 * 1024 * 1024;
/**
 * Pure parser for the mixed NDJSON + raw binary frame Unix socket stream.
 * Exported for unit testing across arbitrary chunk boundaries.
 */
export class HelperStreamParser {
    buffer = Buffer.alloc(0);
    onJson;
    onFrame;
    constructor(callbacks) {
        this.onJson = callbacks.onJson;
        this.onFrame = callbacks.onFrame;
    }
    reset() {
        this.buffer = Buffer.alloc(0);
    }
    push(chunk) {
        this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length > 0) {
            const firstByte = this.buffer[0];
            if (firstByte === BINARY_FRAME_MAGIC) {
                if (this.buffer.length < BINARY_FRAME_HEADER_BYTES)
                    return;
                const seq = this.buffer.readUInt32BE(1);
                const timestampMs = this.buffer.readDoubleBE(5);
                const width = this.buffer.readUInt16BE(13);
                const height = this.buffer.readUInt16BE(15);
                const jpegLen = this.buffer.readUInt32BE(17);
                if (jpegLen > MAX_HELPER_FRAME_BYTES) {
                    // Corrupt framing; drop buffer to resync cleanly.
                    this.buffer = Buffer.alloc(0);
                    return;
                }
                const total = BINARY_FRAME_HEADER_BYTES + jpegLen;
                if (this.buffer.length < total)
                    return;
                const jpeg = Buffer.from(this.buffer.subarray(BINARY_FRAME_HEADER_BYTES, total));
                this.buffer = this.buffer.subarray(total);
                this.onFrame({ seq, timestampMs, width, height, jpeg });
                continue;
            }
            // Skip stray leading whitespace/newlines before JSON object.
            if (firstByte === 0x0a || firstByte === 0x0d || firstByte === 0x20 || firstByte === 0x09) {
                this.buffer = this.buffer.subarray(1);
                continue;
            }
            const nlIdx = this.buffer.indexOf(0x0a);
            if (nlIdx < 0)
                return;
            const line = this.buffer.subarray(0, nlIdx).toString("utf8").trim();
            this.buffer = this.buffer.subarray(nlIdx + 1);
            if (!line)
                continue;
            try {
                const parsed = JSON.parse(line);
                this.onJson(parsed);
            }
            catch {
                // Ignore malformed control line.
            }
        }
    }
}
export class HelperClient {
    options;
    onConnectionChange;
    socket = null;
    running = false;
    connected = false;
    helperPid = null;
    nextRpcId = 1;
    pending = new Map();
    frameListeners = new Set();
    reconnectTimer = null;
    reconnectAttempt = 0;
    parser;
    constructor(options) {
        this.options = {
            helperAppPath: options.helperAppPath,
            socketPath: options.socketPath,
            primaryWidth: options.primaryWidth ?? 1920,
            primaryHeight: options.primaryHeight ?? 1080,
            botWidth: options.botWidth ?? 1280,
            botHeight: options.botHeight ?? 800,
            rpcTimeoutMs: options.rpcTimeoutMs ?? 12_000,
            connectTimeoutMs: options.connectTimeoutMs ?? 12_000,
            autoLaunch: options.autoLaunch ?? true,
            autoRestart: options.autoRestart ?? true,
            createVirtualDisplays: options.createVirtualDisplays ?? true,
        };
        this.onConnectionChange = options.onConnectionChange;
        this.parser = new HelperStreamParser({
            onJson: (msg) => this.handleJsonMessage(msg),
            onFrame: (frame) => {
                for (const listener of this.frameListeners) {
                    try {
                        listener(frame);
                    }
                    catch {
                        // Isolate stream listener errors.
                    }
                }
            },
        });
    }
    get isConnected() {
        return this.connected;
    }
    onFrame(listener) {
        this.frameListeners.add(listener);
        return () => this.frameListeners.delete(listener);
    }
    async start() {
        this.running = true;
        // Try connecting to an already-running helper on the socket first; otherwise launch via LaunchServices.
        const existingOk = await this.tryConnectOnce(600);
        if (existingOk) {
            await this.refreshPid();
            return;
        }
        if (this.options.autoLaunch) {
            await this.launchHelperApp();
        }
        await this.waitForSocketConnect(this.options.connectTimeoutMs);
        await this.refreshPid();
    }
    async stop() {
        this.running = false;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.connected && this.socket) {
            try {
                await this.call("shutdown", {}, 2_000);
            }
            catch {
                // Fallback to SIGTERM below if helper did not respond.
            }
        }
        this.closeSocket();
        if (this.helperPid && this.helperPid > 0) {
            try {
                process.kill(this.helperPid, "SIGTERM");
            }
            catch {
                // Already exited.
            }
            this.helperPid = null;
        }
    }
    async launchHelperApp() {
        try {
            await access(this.options.helperAppPath);
        }
        catch {
            throw new ComputerError("computer/unavailable", `CetusComputerHelper.app not found at ${this.options.helperAppPath}; run swift/build-helper.sh first`);
        }
        const helperArgs = [
            "--socket",
            this.options.socketPath,
            "--primary-width",
            String(this.options.primaryWidth),
            "--primary-height",
            String(this.options.primaryHeight),
            "--bot-width",
            String(this.options.botWidth),
            "--bot-height",
            String(this.options.botHeight),
        ];
        if (!this.options.createVirtualDisplays) {
            helperArgs.push("--no-virtual-displays");
        }
        await new Promise((resolvePromise, rejectPromise) => {
            // Launch via macOS LaunchServices (`open -n -g`) so TCC binds cleanly to dev.cetus.computer-helper.
            const launcher = spawn("/usr/bin/open", ["-n", "-g", this.options.helperAppPath, "--args", ...helperArgs], { stdio: "ignore", detached: false });
            launcher.once("error", (err) => {
                rejectPromise(new ComputerError("computer/unavailable", `Failed to launch Helper via open: ${err.message}`));
            });
            launcher.once("close", (code) => {
                if (code === 0)
                    resolvePromise();
                else
                    rejectPromise(new ComputerError("computer/unavailable", `open exited with code ${code} launching Helper`));
            });
        });
    }
    async waitForSocketConnect(timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && this.running) {
            if (await this.tryConnectOnce(500)) {
                return;
            }
            await new Promise((r) => setTimeout(r, 180));
        }
        throw new ComputerError("computer/unavailable", `Timed out waiting for CetusComputerHelper Unix socket at ${this.options.socketPath}`);
    }
    tryConnectOnce(timeoutMs) {
        return new Promise((resolvePromise) => {
            let settled = false;
            const sock = createConnection({ path: this.options.socketPath });
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                sock.destroy();
                resolvePromise(false);
            }, timeoutMs);
            timer.unref?.();
            sock.once("connect", () => {
                if (settled) {
                    sock.destroy();
                    return;
                }
                settled = true;
                clearTimeout(timer);
                this.attachSocket(sock);
                resolvePromise(true);
            });
            sock.once("error", () => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                sock.destroy();
                resolvePromise(false);
            });
        });
    }
    attachSocket(sock) {
        this.closeSocket();
        this.socket = sock;
        this.parser.reset();
        this.connected = true;
        this.reconnectAttempt = 0;
        this.onConnectionChange?.(true);
        sock.on("data", (chunk) => {
            this.parser.push(chunk);
        });
        const onDisconnect = () => {
            if (this.socket !== sock)
                return;
            this.closeSocket();
            if (this.running && this.options.autoRestart) {
                this.scheduleReconnect();
            }
        };
        sock.once("close", onDisconnect);
        sock.once("error", onDisconnect);
    }
    closeSocket() {
        const wasConnected = this.connected;
        this.connected = false;
        if (this.socket) {
            try {
                this.socket.removeAllListeners();
                this.socket.destroy();
            }
            catch {
                // Ignore.
            }
            this.socket = null;
        }
        this.parser.reset();
        for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(new ComputerError("computer/unavailable", "Helper Unix socket disconnected"));
            this.pending.delete(id);
        }
        if (wasConnected) {
            this.onConnectionChange?.(false);
        }
    }
    scheduleReconnect() {
        if (!this.running || this.reconnectTimer)
            return;
        const delayMs = Math.min(10_000, 500 * Math.pow(2, this.reconnectAttempt));
        this.reconnectAttempt += 1;
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            if (!this.running || this.connected)
                return;
            try {
                const ok = await this.tryConnectOnce(600);
                if (!ok && this.options.autoLaunch) {
                    await this.launchHelperApp();
                    await this.waitForSocketConnect(this.options.connectTimeoutMs);
                }
                if (this.connected) {
                    await this.refreshPid();
                }
                else if (this.running) {
                    this.scheduleReconnect();
                }
            }
            catch {
                if (this.running) {
                    this.scheduleReconnect();
                }
            }
        }, delayMs);
        this.reconnectTimer.unref?.();
    }
    async refreshPid() {
        try {
            const st = await this.getStatus();
            if (typeof st.pid === "number" && st.pid > 0) {
                this.helperPid = st.pid;
            }
        }
        catch {
            // Ignore.
        }
    }
    handleJsonMessage(msg) {
        const id = msg.id;
        if (typeof id !== "number")
            return;
        const entry = this.pending.get(id);
        if (!entry)
            return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        if (msg.ok === true) {
            entry.resolve(msg.result);
            return;
        }
        const errObj = (msg.error ?? {});
        const code = (typeof errObj.code === "string" ? errObj.code : "computer/unavailable");
        entry.reject(new ComputerError(code, errObj.message ?? "Helper RPC failed", errObj.details));
    }
    async call(method, params = {}, timeoutMs = this.options.rpcTimeoutMs) {
        if (!this.connected || !this.socket) {
            throw new ComputerError("computer/unavailable", "CetusComputerHelper is not connected");
        }
        const id = this.nextRpcId++;
        const payload = JSON.stringify({ id, method, params }) + "\n";
        return new Promise((resolvePromise, rejectPromise) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                rejectPromise(new ComputerError("computer/unavailable", `Helper RPC "${method}" timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            timer.unref?.();
            this.pending.set(id, {
                resolve: (v) => resolvePromise(v),
                reject: rejectPromise,
                timer,
            });
            this.socket.write(payload, "utf8", (err) => {
                if (err) {
                    const entry = this.pending.get(id);
                    if (entry) {
                        clearTimeout(entry.timer);
                        this.pending.delete(id);
                        rejectPromise(new ComputerError("computer/unavailable", `Helper socket write failed: ${err.message}`));
                    }
                }
            });
        });
    }
    getStatus() {
        return this.call("status");
    }
    captureFrame(quality = 0.65) {
        return this.call("capture_frame", { quality });
    }
    startStream(fps, quality) {
        return this.call("start_stream", { fps, quality });
    }
    updateStream(fps, quality) {
        return this.call("update_stream", { fps, quality });
    }
    requestKeyframe() {
        return this.call("request_keyframe", {});
    }
    stopStream() {
        return this.call("stop_stream", {});
    }
    mouse(params) {
        return this.call("mouse", { ...params });
    }
    keyboard(params) {
        return this.call("keyboard", { ...params });
    }
    releaseModifiers() {
        return this.call("release_modifiers", {});
    }
    openApp(params) {
        return this.call("open_app", { ...params });
    }
}
