/**
 * Admin-only Mac mini computer control toolset (`bot_computer_*`).
 *
 * Security invariants:
 * - `src/capabilities/registry.ts`'s `assertNoForbiddenTools` and multi-tenant shell prohibition
 *   remain 100% untouched.
 * - `mountAdminComputerTools` is the SINGLE audited mount point for `bot_computer_*`, enforcing
 *   ALL FOUR conditions:
 *     1. `computerConfig?.enabled === true`
 *     2. `scope.accountId === computerConfig.ownerAccountId`
 *     3. `scope.permissions.computer === true`
 *     4. `!unattended` (scheduled / unattended turns NEVER mount any computer tools)
 * - Layer 2 visual GUI tools (`observe` / `mouse` / `keyboard` / `app`) are mounted ONLY when
 *   `supportsImages === true`; non-vision models receive Layer 1 text tools only (`profile` + `exec`).
 * - `bot_computer_exec` enforces `requireApproval: true` and runs fail-closed `beforeApproval`
 *   checks wrapped in `try/catch` (Mastra 1.86.0 pitfall: thrown errors in `beforeApproval`
 *   default to proceeding to confirmation; returning `{ proceed: false, output }` blocks the card).
 * - Tool results returned to Mastra contain ONLY lightweight text metadata — NEVER `jpegBase64`.
 */
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { createTool } from "@mastra/core/tools";
import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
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
const SENSITIVE_EXEC_PATTERNS = [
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
function isInsideProtectedDir(candidate, protectedDir) {
    const normCandidate = resolve(candidate);
    const normProtected = resolve(protectedDir);
    return normCandidate === normProtected || normCandidate.startsWith(normProtected + "/");
}
/**
 * Pure, deterministic pre-approval safety check for `bot_computer_exec`.
 * Mirrors M1 daemon `evaluateExecPolicy` so forbidden commands are rejected fail-closed
 * BEFORE any confirmation card is created or sent to the user's phone.
 */
export function evaluateComputerExecPrecheck(request, extraProtectedPaths = []) {
    const home = homedir();
    const protectedDirs = [
        ...defaultProtectedDirectories(home),
        ...extraProtectedPaths.map(p => resolve(p)),
    ];
    const hasBin = typeof request.bin === "string" && request.bin.trim().length > 0;
    const hasCmd = typeof request.command === "string" && request.command.trim().length > 0;
    if (!hasBin && !hasCmd) {
        return { allowed: false, rule: "invalid-request", reason: "Either bin or command must be provided" };
    }
    if (hasBin && hasCmd) {
        return { allowed: false, rule: "invalid-request", reason: "Specify either bin+args or command, not both" };
    }
    if (request.cwd) {
        const expandedCwd = expandHomeTokens(request.cwd, home);
        for (const dir of protectedDirs) {
            if (isInsideProtectedDir(expandedCwd, dir)) {
                return {
                    allowed: false,
                    rule: "protected-cwd",
                    reason: `Working directory "${request.cwd}" is inside a protected path`,
                };
            }
        }
        if (/(?:^|\/)(?:\.ssh|Keychains|com\.apple\.TCC|android-toolchain\/keys)(?:\/|$)/i.test(request.cwd)) {
            return {
                allowed: false,
                rule: "protected-cwd",
                reason: `Working directory "${request.cwd}" references a protected path`,
            };
        }
    }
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
    for (const check of SENSITIVE_EXEC_PATTERNS) {
        if (check.re.test(rawCombined) || check.re.test(expandedCombined)) {
            return { allowed: false, rule: check.rule, reason: check.reason };
        }
    }
    for (const dir of protectedDirs) {
        if (expandedCombined.includes(dir)) {
            return {
                allowed: false,
                rule: "protected-path",
                reason: "Command references a protected host credential or key directory",
            };
        }
    }
    if (hasBin) {
        const baseCwd = request.cwd ? resolve(expandHomeTokens(request.cwd, home)) : "/";
        for (const arg of request.args ?? []) {
            const expanded = expandHomeTokens(String(arg), home);
            if (expanded.startsWith("/") || expanded.startsWith("./") || expanded.startsWith("../")) {
                const resolvedArg = resolve(baseCwd, expanded);
                for (const dir of protectedDirs) {
                    if (isInsideProtectedDir(resolvedArg, dir)) {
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
export function extractComputerFrameMetadata(observe) {
    return {
        frameSeq: observe.frameSeq,
        width: observe.width,
        height: observe.height,
        frontmostApp: observe.frontmostApp,
        botDisplayWindows: observe.botDisplayWindows.map(w => ({
            app: w.app,
            title: w.title.slice(0, 120),
        })),
    };
}
const RECOVERABLE_COMPUTER_ERROR_CODES = new Set([
    "computer/unavailable",
    "computer/permission-missing",
    "computer/screen-locked",
    "computer/host-busy",
    "computer/blocked-app",
    "computer/takeover-active",
    "computer/model-no-vision",
    "computer/exec-denied",
    "computer/exec-timeout",
]);
function toToolErrorResultOrRethrow(error) {
    if (error instanceof BotError && RECOVERABLE_COMPUTER_ERROR_CODES.has(error.code)) {
        return { error: true, code: error.code, message: error.message };
    }
    throw error;
}
/**
 * Single audited mount point for admin-only `bot_computer_*` tools.
 * Enforces all four hard conditions:
 *   1. `computerConfig?.enabled === true`
 *   2. `scope.accountId === computerConfig.ownerAccountId`
 *   3. `scope.permissions.computer === true`
 *   4. `!unattended`
 */
export function mountAdminComputerTools(options) {
    const { scope, computerConfig, bridge, ledger, supportsImages, unattended, signal, now, assertAccess, onFrame, waitForTakeoverRelease, } = options;
    if (unattended ||
        computerConfig?.enabled !== true ||
        !bridge ||
        scope.accountId !== computerConfig.ownerAccountId ||
        scope.permissions.computer !== true) {
        return { tools: {}, mounted: false, visionToolsMounted: false, execMounted: false };
    }
    const tools = {};
    const recordAudit = (toolName, outcome) => {
        ledger.appendAudit({
            at: now(),
            event: "capability.computer",
            nodeId: scope.nodeId,
            botId: scope.botId,
            accountId: scope.accountId,
            subject: toolName,
            outcome,
        });
    };
    // 1. Layer 1: bot_computer_profile (no approval required, text-only)
    tools.bot_computer_profile = createTool({
        id: "bot_computer_profile",
        description: "Read sanitized Mac mini host hardware/software profile (macOS version, chip, memory, root and mounted external disks, virtual display status, TCC readiness, frontmost app, Bot display windows, installed apps, available CLIs).",
        inputSchema: z.strictObject({}),
        requireApproval: false,
        execute: async () => {
            assertAccess?.("computer");
            signal.throwIfAborted();
            try {
                const profile = await bridge.getProfile(signal);
                recordAudit("bot_computer_profile", "ok");
                return { ok: true, profile };
            }
            catch (error) {
                const out = toToolErrorResultOrRethrow(error);
                recordAudit("bot_computer_profile", `error:${out.code}`);
                return out;
            }
        },
    });
    // 2. Layer 1: bot_computer_exec (MANDATORY requireApproval: true + fail-closed beforeApproval)
    const execMounted = computerConfig.execEnabled;
    if (execMounted) {
        const protectedPaths = computerConfig.authTokenFile ? [computerConfig.authTokenFile] : [];
        tools.bot_computer_exec = createTool({
            id: "bot_computer_exec",
            description: "Execute a controlled command on the admin's Mac mini host. ALWAYS requires explicit admin confirmation on mobile before running. Privilege escalation, TCC/Keychain tampering, and SSH/signing/bot credential paths are hard-blocked without creating a confirmation card.",
            inputSchema: z.strictObject({
                bin: z.string().min(1).max(256).optional(),
                args: z.array(z.string().max(4096)).max(64).optional(),
                command: z.string().min(1).max(4096).optional(),
                cwd: z.string().min(1).max(512).optional(),
                timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
            }),
            requireApproval: true,
            beforeApproval: async (inputData) => {
                // Mastra 1.86.0 pitfall: thrown errors in beforeApproval default to proceeding to approval!
                // Wrap everything in try/catch and explicitly return { proceed: false, output } on any refusal.
                try {
                    assertAccess?.("computer");
                    signal.throwIfAborted();
                    if (!computerConfig.execEnabled) {
                        recordAudit("bot_computer_exec", "blocked:exec-disabled");
                        return {
                            proceed: false,
                            output: {
                                error: true,
                                code: "computer/exec-denied",
                                rule: "exec-disabled",
                                message: "Host command execution is disabled on this node",
                            },
                        };
                    }
                    const check = evaluateComputerExecPrecheck(inputData, protectedPaths);
                    if (!check.allowed) {
                        recordAudit("bot_computer_exec", `blocked:${check.rule ?? "policy"}`);
                        return {
                            proceed: false,
                            output: {
                                error: true,
                                code: "computer/exec-denied",
                                rule: check.rule ?? "policy",
                                message: check.reason ?? "Command rejected by host security policy",
                            },
                        };
                    }
                    return undefined;
                }
                catch (error) {
                    const code = error instanceof BotError && error.code === "permission/denied"
                        ? "permission/denied"
                        : "computer/exec-denied";
                    recordAudit("bot_computer_exec", `blocked:exception:${code}`);
                    return {
                        proceed: false,
                        output: {
                            error: true,
                            code,
                            message: error instanceof Error ? error.message : "Command rejected by pre-approval check",
                        },
                    };
                }
            },
            execute: async (inputData) => {
                assertAccess?.("computer");
                signal.throwIfAborted();
                const check = evaluateComputerExecPrecheck(inputData, protectedPaths);
                if (!check.allowed) {
                    recordAudit("bot_computer_exec", `denied:${check.rule ?? "policy"}`);
                    return {
                        error: true,
                        code: "computer/exec-denied",
                        rule: check.rule ?? "policy",
                        message: check.reason ?? "Command rejected by host security policy",
                    };
                }
                try {
                    const res = await bridge.exec({ ...inputData, actor: scope.accountId }, signal);
                    recordAudit("bot_computer_exec", res.ok ? "ok" : res.timedOut ? "timeout" : "nonzero");
                    if (res.timedOut) {
                        return {
                            error: true,
                            code: "computer/exec-timeout",
                            message: `Command timed out after ${res.effectiveTimeoutMs}ms`,
                            ...res,
                        };
                    }
                    return res;
                }
                catch (error) {
                    const out = toToolErrorResultOrRethrow(error);
                    recordAudit("bot_computer_exec", `error:${out.code}`);
                    return out;
                }
            },
        });
    }
    // 3-6. Layer 2: Vision GUI tools (mounted ONLY when selected model supports image input)
    if (supportsImages) {
        const buildObserveResult = (obs, prefix = "Captured Bot display screenshot") => {
            const meta = extractComputerFrameMetadata(obs);
            return {
                ok: true,
                ...meta,
                summary: `${prefix} #${meta.frameSeq} (${meta.width}x${meta.height}), frontmost: ${meta.frontmostApp ?? "none"}, windows: ${meta.botDisplayWindows.length}`,
            };
        };
        const buildResumedAfterTakeoverResult = async (postReleaseObserve, toolName) => {
            let obs = postReleaseObserve;
            if (!obs) {
                try {
                    obs = await bridge.observe({}, signal);
                    onFrame(obs, "release");
                }
                catch {
                    obs = null;
                }
            }
            recordAudit(toolName, "resumed-after-takeover");
            if (obs) {
                const meta = extractComputerFrameMetadata(obs);
                return {
                    ok: true,
                    resumedAfterTakeover: true,
                    actionSkipped: true,
                    ...meta,
                    summary: `Human takeover ended and updated frame #${meta.frameSeq} (${meta.width}x${meta.height}) was captured. Inspect the latest screenshot before acting.`,
                };
            }
            return {
                ok: true,
                resumedAfterTakeover: true,
                actionSkipped: true,
                summary: "Human takeover ended. Call bot_computer_observe to inspect the updated screen before acting.",
            };
        };
        tools.bot_computer_observe = createTool({
            id: "bot_computer_observe",
            description: "Capture the latest screenshot and window summary of the Mac mini Bot virtual display. The screenshot is injected into your next visual context automatically.",
            inputSchema: z.strictObject({
                quality: z.number().min(0.25).max(0.95).optional(),
            }),
            requireApproval: false,
            execute: async (inputData) => {
                assertAccess?.("computer");
                signal.throwIfAborted();
                const takeover = await waitForTakeoverRelease(signal);
                assertAccess?.("computer");
                signal.throwIfAborted();
                if (takeover.waited && takeover.observe) {
                    recordAudit("bot_computer_observe", "ok:post-takeover");
                    return buildObserveResult(takeover.observe, "Post-takeover Bot display screenshot");
                }
                try {
                    const obs = await bridge.observe({ quality: inputData.quality }, signal);
                    onFrame(obs, "observe");
                    recordAudit("bot_computer_observe", "ok");
                    return buildObserveResult(obs);
                }
                catch (error) {
                    const out = toToolErrorResultOrRethrow(error);
                    recordAudit("bot_computer_observe", `error:${out.code}`);
                    return out;
                }
            },
        });
        tools.bot_computer_mouse = createTool({
            id: "bot_computer_mouse",
            description: "Perform a mouse action on the Mac mini Bot virtual display using display-relative coordinates (0..width x 0..height). Automatically captures an updated screenshot after the action.",
            inputSchema: z.strictObject({
                action: z.enum(["click", "double_click", "right_click", "move", "drag", "scroll"]),
                x: z.number().min(0).max(3840),
                y: z.number().min(0).max(2400),
                toX: z.number().min(0).max(3840).optional(),
                toY: z.number().min(0).max(2400).optional(),
                button: z.enum(["left", "right", "middle"]).optional(),
                deltaX: z.number().min(-2000).max(2000).optional(),
                deltaY: z.number().min(-2000).max(2000).optional(),
                restoreCursor: z.boolean().optional(),
            }),
            requireApproval: false,
            execute: async (inputData) => {
                assertAccess?.("computer");
                signal.throwIfAborted();
                const takeover = await waitForTakeoverRelease(signal);
                assertAccess?.("computer");
                signal.throwIfAborted();
                if (takeover.waited) {
                    return buildResumedAfterTakeoverResult(takeover.observe, "bot_computer_mouse");
                }
                try {
                    const { raw, observe } = await bridge.mouse({ ...inputData, captureAfter: true }, signal);
                    if (observe) {
                        onFrame(observe, "mouse");
                    }
                    recordAudit("bot_computer_mouse", "ok");
                    const meta = observe ? extractComputerFrameMetadata(observe) : undefined;
                    return {
                        ok: true,
                        action: inputData.action,
                        x: inputData.x,
                        y: inputData.y,
                        ...(typeof raw.cursorRestored === "boolean" ? { cursorRestored: raw.cursorRestored } : {}),
                        ...(meta ?? {}),
                        summary: meta
                            ? `Mouse ${inputData.action} at (${inputData.x}, ${inputData.y}) succeeded; captured frame #${meta.frameSeq} (${meta.width}x${meta.height}), frontmost: ${meta.frontmostApp ?? "none"}`
                            : `Mouse ${inputData.action} at (${inputData.x}, ${inputData.y}) succeeded`,
                    };
                }
                catch (error) {
                    const out = toToolErrorResultOrRethrow(error);
                    recordAudit("bot_computer_mouse", `error:${out.code}`);
                    return out;
                }
            },
        });
        tools.bot_computer_keyboard = createTool({
            id: "bot_computer_keyboard",
            description: "Type text (Unicode or clipboard fallback for Chinese/multiline text) or send keyboard shortcuts on the Mac mini Bot virtual display. Automatically captures an updated screenshot after the action.",
            inputSchema: z.strictObject({
                action: z.enum(["type", "hotkey", "key_press", "key_down", "key_up"]),
                text: z.string().max(4096).optional(),
                mode: z.enum(["auto", "unicode", "clipboard"]).optional(),
                key: z.string().min(1).max(64).optional(),
                modifiers: z.array(z.enum(["cmd", "command", "ctrl", "control", "alt", "option", "shift", "fn"])).max(4).optional(),
            }),
            requireApproval: false,
            execute: async (inputData) => {
                assertAccess?.("computer");
                signal.throwIfAborted();
                const takeover = await waitForTakeoverRelease(signal);
                assertAccess?.("computer");
                signal.throwIfAborted();
                if (takeover.waited) {
                    return buildResumedAfterTakeoverResult(takeover.observe, "bot_computer_keyboard");
                }
                try {
                    const { observe } = await bridge.keyboard({ ...inputData, captureAfter: true }, signal);
                    if (observe) {
                        onFrame(observe, "keyboard");
                    }
                    recordAudit("bot_computer_keyboard", "ok");
                    const meta = observe ? extractComputerFrameMetadata(observe) : undefined;
                    return {
                        ok: true,
                        action: inputData.action,
                        ...(meta ?? {}),
                        summary: meta
                            ? `Keyboard ${inputData.action} succeeded; captured frame #${meta.frameSeq} (${meta.width}x${meta.height}), frontmost: ${meta.frontmostApp ?? "none"}`
                            : `Keyboard ${inputData.action} succeeded`,
                    };
                }
                catch (error) {
                    const out = toToolErrorResultOrRethrow(error);
                    recordAudit("bot_computer_keyboard", `error:${out.code}`);
                    return out;
                }
            },
        });
        tools.bot_computer_app = createTool({
            id: "bot_computer_app",
            description: "Open or focus an application (moving its window to the Bot virtual display by default) or wait briefly on the Mac mini. Automatically captures an updated screenshot after the action.",
            inputSchema: z.strictObject({
                action: z.enum(["open", "focus", "wait"]),
                appName: z.string().min(1).max(160).optional(),
                bundleId: z.string().min(1).max(160).optional(),
                url: z.string().min(1).max(2048).optional(),
                moveToBotDisplay: z.boolean().optional(),
                waitMs: z.number().int().min(50).max(10_000).optional(),
            }),
            requireApproval: false,
            execute: async (inputData) => {
                assertAccess?.("computer");
                signal.throwIfAborted();
                const takeover = await waitForTakeoverRelease(signal);
                assertAccess?.("computer");
                signal.throwIfAborted();
                if (takeover.waited) {
                    return buildResumedAfterTakeoverResult(takeover.observe, "bot_computer_app");
                }
                try {
                    const { raw, observe } = await bridge.app({
                        ...inputData,
                        moveToBotDisplay: inputData.moveToBotDisplay ?? true,
                        captureAfter: true,
                    }, signal);
                    if (observe) {
                        onFrame(observe, "app");
                    }
                    recordAudit("bot_computer_app", "ok");
                    const meta = observe ? extractComputerFrameMetadata(observe) : undefined;
                    return {
                        ok: true,
                        action: inputData.action,
                        ...(typeof raw.movedToBotDisplay === "boolean" ? { movedToBotDisplay: raw.movedToBotDisplay } : {}),
                        ...(typeof raw.waitedMs === "number" ? { waitedMs: raw.waitedMs } : {}),
                        ...(meta ?? {}),
                        summary: meta
                            ? `App ${inputData.action} succeeded; captured frame #${meta.frameSeq} (${meta.width}x${meta.height}), frontmost: ${meta.frontmostApp ?? "none"}`
                            : `App ${inputData.action} succeeded`,
                    };
                }
                catch (error) {
                    const out = toToolErrorResultOrRethrow(error);
                    recordAudit("bot_computer_app", `error:${out.code}`);
                    return out;
                }
            },
        });
    }
    ledger.appendAudit({
        at: now(),
        event: "capability.computer.mounted",
        nodeId: scope.nodeId,
        botId: scope.botId,
        accountId: scope.accountId,
        subject: Object.keys(tools).join(","),
        outcome: supportsImages ? "full" : "text-only",
    });
    return {
        tools,
        mounted: true,
        visionToolsMounted: supportsImages,
        execMounted,
    };
}
