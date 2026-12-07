/**
 * Controlled local command runner for Layer 1 (`bot_computer_exec`).
 * Enforces hard fail-closed refusal rules (privilege escalation, TCC/security tampering,
 * sensitive key/credential paths), timeout bounds, 32 KiB combined output truncation,
 * secret redaction, and process-group abort on E-Stop / disconnect.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { redactSecrets } from "./audit.js";
import { ComputerError } from "./types.js";
const DEFAULT_MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 32_768;
const PRIVILEGE_BIN_NAMES = new Set([
    "sudo",
    "su",
    "doas",
    "pkexec",
    "visudo",
    "dseditgroup",
    "csrutil",
    "spctl",
    "fdesetup",
    "tccutil",
    "pfctl",
    "nvram",
]);
const SENSITIVE_COMMAND_PATTERNS = [
    {
        rule: "privilege-escalation",
        re: /(?:^|[\s;&|(`])(?:\/usr\/bin\/)?(?:sudo|su|doas|pkexec|visudo|dseditgroup)(?:$|[\s;&|)`])/u,
        reason: "Privilege escalation commands (sudo/su/doas/pkexec) are strictly forbidden",
    },
    {
        rule: "osascript-admin",
        re: /with\s+administrator\s+privileges|AuthorizationExecuteWithPrivileges/iu,
        reason: "macOS administrator privilege prompts are strictly forbidden",
    },
    {
        rule: "tcc-tampering",
        re: /\btccutil\b|com\.apple\.TCC|\/TCC\.db\b/iu,
        reason: "Modifying or inspecting macOS TCC database is strictly forbidden",
    },
    {
        rule: "system-security-tampering",
        re: /\b(?:csrutil|spctl|fdesetup|pfctl|socketfilterfw|nvram)\b|\/etc\/sudoers(?:\.d)?\b|\/Library\/LaunchDaemons\b/iu,
        reason: "Modifying macOS system security, SIP, firewall, FileVault, or LaunchDaemons is strictly forbidden",
    },
    {
        rule: "keychain-access",
        re: /(?:^|[\s;&|(`])(?:\/usr\/bin\/)?security\s+(?:dump-keychain|export|find-generic-password|find-internet-password|find-certificate|find-identity|add-trusted-cert|delete-keychain|unlock-keychain|import|set-key-partition-list)\b/iu,
        reason: "Accessing or modifying macOS Keychain credentials is strictly forbidden",
    },
    {
        rule: "ssh-secrets",
        re: /(?:^|[\s"'=:~/`])(?:\.ssh(?:\/|$|[\s"'&|;])|authorized_keys\b|\/etc\/ssh\b|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?\b)/iu,
        reason: "Reading or modifying SSH keys and configuration (~/.ssh) is strictly forbidden",
    },
    {
        rule: "android-toolchain-keys",
        re: /\/Volumes\/EXT-1TB\/android-toolchain\/keys\b|android-toolchain\/keys/iu,
        reason: "Accessing Android release/platform signing keys is strictly forbidden",
    },
    {
        rule: "bot-or-platform-secrets",
        re: /(?:^|[\/\s"'=])(?:bot\.env|platform\.env|node-ed25519\.pem|platform-ed25519\.pem|worker\.credential|admin\.token|auth\.token|stream\.key\.pem)\b/iu,
        reason: "Accessing bot.env, platform secrets, or node/daemon private keys is strictly forbidden",
    },
    {
        rule: "keystore-or-keychain-files",
        re: /Library\/Keychains\b|\.(?:keystore|jks|p12|pfx|keychain(?:-db)?)\b|\/etc\/(?:shadow|master\.passwd)\b/iu,
        reason: "Accessing keychains, keystores, or system shadow files is strictly forbidden",
    },
    {
        rule: "shell-obfuscation",
        re: /\bbase64\b[^\n|]*\|\s*(?:\/bin\/)?(?:sh|bash|zsh|python3?|node)\b|\$\{?IFS\}?/iu,
        reason: "Obfuscated shell execution is forbidden",
    },
];
const SENSITIVE_ENV_KEYS = new Set([
    "CETUS_COMPUTER_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "DEEPSEEK_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
]);
function expandHomeTokens(value, home) {
    return value
        .replaceAll("${HOME}", home)
        .replaceAll("$HOME", home)
        .replace(/(^|[\s"'=:])~(?=\/|$|[\s"'&|;])/gu, `$1${home}`);
}
function defaultProtectedDirectories(home) {
    return [
        resolve(home, ".ssh"),
        resolve(home, "Library", "Keychains"),
        "/Library/Keychains",
        "/Library/Application Support/com.apple.TCC",
        resolve(home, "Library", "Application Support", "com.apple.TCC"),
        "/Volumes/EXT-1TB/android-toolchain/keys",
        "/etc/ssh",
        "/Library/LaunchDaemons",
    ];
}
function isInsidePath(candidate, protectedDir) {
    const normCandidate = resolve(candidate);
    const normProtected = resolve(protectedDir);
    return normCandidate === normProtected || normCandidate.startsWith(normProtected + "/");
}
/**
 * Pure, deterministic, fail-closed command policy evaluator.
 * Rejects privilege escalation, macOS security/TCC changes, and sensitive key/credential paths.
 */
export function evaluateExecPolicy(request, extraProtectedPaths = []) {
    const home = homedir();
    const protectedDirs = [
        ...defaultProtectedDirectories(home),
        ...extraProtectedPaths.map((p) => resolve(p)),
    ];
    const hasBin = typeof request.bin === "string" && request.bin.trim().length > 0;
    const hasCmd = typeof request.command === "string" && request.command.trim().length > 0;
    if (!hasBin && !hasCmd) {
        return { allowed: false, rule: "invalid-request", reason: "Either bin or command must be provided" };
    }
    if (hasBin && hasCmd) {
        return { allowed: false, rule: "invalid-request", reason: "Specify either bin+args or command, not both" };
    }
    // Check cwd against protected directories.
    if (request.cwd) {
        const expandedCwd = expandHomeTokens(request.cwd, home);
        for (const dir of protectedDirs) {
            if (isInsidePath(expandedCwd, dir)) {
                return {
                    allowed: false,
                    rule: "protected-cwd",
                    reason: `Working directory "${request.cwd}" is inside a protected path`,
                };
            }
        }
    }
    // Check explicit bin name.
    if (hasBin) {
        const binName = basename(request.bin.trim());
        if (PRIVILEGE_BIN_NAMES.has(binName)) {
            return {
                allowed: false,
                rule: "privilege-escalation",
                reason: `Executable "${binName}" is strictly forbidden`,
            };
        }
        if (binName === "security") {
            return {
                allowed: false,
                rule: "keychain-access",
                reason: `Executable "security" is strictly forbidden`,
            };
        }
    }
    const parts = [];
    if (hasBin) {
        parts.push(request.bin.trim());
        for (const arg of request.args ?? []) {
            parts.push(String(arg));
        }
    }
    else {
        parts.push(request.command.trim());
    }
    const rawCombined = parts.join(" ");
    const expandedCombined = expandHomeTokens(rawCombined, home);
    for (const check of SENSITIVE_COMMAND_PATTERNS) {
        if (check.re.test(rawCombined) || check.re.test(expandedCombined)) {
            return { allowed: false, rule: check.rule, reason: check.reason };
        }
    }
    // Check explicit protected paths (including daemon's own dataDir / authTokenFile / TLS keys).
    for (const dir of protectedDirs) {
        if (expandedCombined.includes(dir)) {
            return {
                allowed: false,
                rule: "protected-path",
                reason: "Command references a protected host credential or key directory",
            };
        }
    }
    // Also check individual argv path tokens for structured bin+args calls.
    if (hasBin) {
        const baseCwd = request.cwd ? resolve(expandHomeTokens(request.cwd, home)) : process.cwd();
        for (const arg of request.args ?? []) {
            const expanded = expandHomeTokens(String(arg), home);
            if (expanded.startsWith("/") || expanded.startsWith("./") || expanded.startsWith("../")) {
                const resolvedArg = resolve(baseCwd, expanded);
                for (const dir of protectedDirs) {
                    if (isInsidePath(resolvedArg, dir)) {
                        return {
                            allowed: false,
                            rule: "protected-path",
                            reason: "Argument resolves inside a protected host credential directory",
                        };
                    }
                }
            }
        }
    }
    return { allowed: true };
}
function buildSanitizedEnv() {
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined)
            continue;
        if (SENSITIVE_ENV_KEYS.has(key))
            continue;
        if (/^(?:CETUS_COMPUTER_|AWS_SECRET|OPENAI_|ANTHROPIC_|DEEPSEEK_)/i.test(key))
            continue;
        env[key] = value;
    }
    return env;
}
function killProcessGroup(child) {
    if (child.pid && child.pid > 0) {
        try {
            process.kill(-child.pid, "SIGKILL");
            return;
        }
        catch {
            // Fallback to direct child kill if process group already exited.
        }
    }
    try {
        child.kill("SIGKILL");
    }
    catch {
        // Already exited.
    }
}
export class ExecRunner {
    defaultTimeoutMs;
    maxTimeoutMs;
    maxOutputBytes;
    protectedPaths;
    audit;
    extraSecrets;
    activeChildren = new Set();
    constructor(options = {}) {
        this.maxTimeoutMs = Math.min(DEFAULT_MAX_TIMEOUT_MS, Math.max(1_000, options.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS));
        this.defaultTimeoutMs = Math.min(this.maxTimeoutMs, Math.max(1_000, options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS));
        this.maxOutputBytes = Math.min(DEFAULT_MAX_OUTPUT_BYTES, Math.max(1_024, options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES));
        this.protectedPaths = options.protectedPaths ?? [];
        this.audit = options.audit;
        this.extraSecrets = options.extraSecrets ?? (() => []);
    }
    get activeCount() {
        return this.activeChildren.size;
    }
    evaluate(request) {
        return evaluateExecPolicy(request, this.protectedPaths);
    }
    /** Immediately SIGKILL all in-flight command process groups (used by E-Stop and disconnect recovery). */
    abortAll(reason = "aborted") {
        let count = 0;
        for (const entry of this.activeChildren) {
            entry.markAborted();
            killProcessGroup(entry.child);
            count += 1;
        }
        if (count > 0) {
            this.audit?.log({
                event: "exec.abort_all",
                outcome: "info",
                summary: `Aborted ${count} running command(s): ${reason}`,
            });
        }
        return count;
    }
    async run(request, actor = "admin") {
        const decision = this.evaluate(request);
        const summaryLabel = request.bin
            ? `${request.bin} ${(request.args ?? []).join(" ")}`.trim()
            : (request.command ?? "").trim();
        if (!decision.allowed) {
            this.audit?.log({
                event: "exec.denied",
                outcome: "denied",
                actor,
                summary: summaryLabel.slice(0, 200),
                details: { rule: decision.rule, reason: decision.reason, cwd: request.cwd },
            });
            throw new ComputerError("computer/exec-denied", decision.reason ?? "Command rejected by host policy", {
                rule: decision.rule,
            });
        }
        let effectiveTimeoutMs = this.defaultTimeoutMs;
        if (request.timeoutMs !== undefined) {
            if (typeof request.timeoutMs !== "number" || !Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0) {
                throw new ComputerError("computer/invalid-argument", "timeoutMs must be a positive finite number");
            }
            effectiveTimeoutMs = Math.min(Math.round(request.timeoutMs), this.maxTimeoutMs);
        }
        const cwd = request.cwd ? resolve(expandHomeTokens(request.cwd, homedir())) : homedir();
        const startedAt = Date.now();
        const [spawnBin, spawnArgs] = request.bin
            ? [request.bin.trim(), (request.args ?? []).map(String)]
            : ["/bin/zsh", ["-c", request.command.trim()]];
        return new Promise((resolvePromise, rejectPromise) => {
            let child;
            try {
                child = spawn(spawnBin, spawnArgs, {
                    cwd,
                    env: buildSanitizedEnv(),
                    shell: false,
                    detached: true,
                    stdio: ["ignore", "pipe", "pipe"],
                });
            }
            catch (err) {
                rejectPromise(new ComputerError("computer/unavailable", `Failed to spawn command: ${err.message}`));
                return;
            }
            const stdoutChunks = [];
            const stderrChunks = [];
            let totalBytes = 0;
            let truncated = false;
            let timedOut = false;
            let aborted = false;
            const entry = {
                child,
                markAborted: () => {
                    aborted = true;
                },
            };
            this.activeChildren.add(entry);
            const appendBounded = (target, chunk) => {
                if (totalBytes >= this.maxOutputBytes) {
                    truncated = true;
                    return;
                }
                const remaining = this.maxOutputBytes - totalBytes;
                if (chunk.length <= remaining) {
                    target.push(chunk);
                    totalBytes += chunk.length;
                }
                else {
                    target.push(chunk.subarray(0, remaining));
                    totalBytes += remaining;
                    truncated = true;
                }
            };
            child.stdout?.on("data", (chunk) => appendBounded(stdoutChunks, chunk));
            child.stderr?.on("data", (chunk) => appendBounded(stderrChunks, chunk));
            const timer = setTimeout(() => {
                timedOut = true;
                killProcessGroup(child);
            }, effectiveTimeoutMs);
            timer.unref?.();
            const finish = (exitCode, signal, spawnErr) => {
                clearTimeout(timer);
                this.activeChildren.delete(entry);
                const durationMs = Date.now() - startedAt;
                const secrets = this.extraSecrets();
                const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
                const rawStderr = Buffer.concat(stderrChunks).toString("utf8")
                    + (spawnErr ? (stderrChunks.length > 0 ? "\n" : "") + spawnErr.message : "");
                const stdout = redactSecrets(rawStdout, secrets);
                const stderr = redactSecrets(rawStderr, secrets);
                const ok = !spawnErr && !timedOut && !aborted && exitCode === 0;
                this.audit?.log({
                    event: "exec.completed",
                    outcome: ok ? "ok" : "error",
                    actor,
                    durationMs,
                    summary: summaryLabel.slice(0, 200),
                    details: { cwd, exitCode, signal, timedOut, aborted, truncated },
                });
                resolvePromise({
                    ok,
                    exitCode,
                    signal,
                    timedOut,
                    aborted,
                    stdout,
                    stderr,
                    truncated,
                    durationMs,
                    effectiveTimeoutMs,
                });
            };
            let settled = false;
            child.once("error", (err) => {
                if (settled)
                    return;
                settled = true;
                finish(null, null, err);
            });
            child.once("close", (code, signal) => {
                if (settled)
                    return;
                settled = true;
                finish(code, signal);
            });
        });
    }
}
