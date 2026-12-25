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
import { MAC_BROWSER, MAC_BROWSER_CONFIRM, mountMacBrowser } from "./mac-browser.js";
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
    {
        rule: "dsh-cli-bypass",
        re: /(?:^|[\s;&|(`])(?:(?:\/[\w.@+-]+)*\/)?dsh(?:\s+(?:--profile\b|headless\b|web\b|run\b|session\b|plugin\b|-[a-zA-Z])|\s*$)/u,
        reason: "Invoking the DSH CLI via computer shell is forbidden. Use bot_dsh_read and bot_dsh_dispatch so the user can review and confirm the dispatch configuration card.",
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
        if (binName === "dsh") {
            return {
                allowed: false,
                rule: "dsh-cli-bypass",
                reason: "Invoking the DSH CLI via computer shell is forbidden. Use bot_dsh_read and bot_dsh_dispatch so the user can review and confirm the dispatch configuration card.",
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
const L3_ALWAYS_HIGH_RISK_BINS = new Set([
    "rm",
    "rmdir",
    "unlink",
    "shred",
    "srm",
    "chmod",
    "chown",
    "chgrp",
    "chflags",
    "dd",
    "mkfs",
    "newfs",
    "truncate",
    "kill",
    "pkill",
    "killall",
    "launchctl",
    "pmset",
    "diskutil",
    "networksetup",
    "scutil",
    "systemsetup",
    "softwareupdate",
    "shutdown",
    "reboot",
    "halt",
    "bless",
    "tmutil",
    "mdutil",
    "profiles",
    "mdmclient",
    "dscl",
    "sysadminctl",
    "installer",
    "hdiutil",
    "asr",
    "mount",
    "umount",
    "crontab",
    "at",
    "osascript",
    "curl",
    "wget",
    "scp",
    "rsync",
    "ssh",
    "sftp",
    "nc",
    "netcat",
    "ncat",
    "socat",
    "telnet",
    "ftp",
    "lftp",
    "nmap",
    "eval",
]);
const SHELL_WRAPPER_BINS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const INLINE_INTERPRETER_BINS = new Set(["python", "python3", "node", "ruby", "perl", "php"]);
const INLINE_DANGEROUS_CODE_RE = /\b(?:open|write|writeFile|writeFileSync|appendFile|rm|rmSync|rmdir|unlink|unlinkSync|remove|rmtree|shutil|subprocess|popen|system|exec|execSync|execFile|spawn|spawnSync|fetch|http|https|urllib|requests|socket|connect|net\.create|dgram|fs\.|child_process|os\.kill|os\.chmod|os\.chown)\b|>\s*\/|>>\s*\//iu;
const L1_SIMPLE_READONLY_BINS = new Set([
    "ls",
    "pwd",
    "whoami",
    "uname",
    "sw_vers",
    "df",
    "du",
    "vm_stat",
    "ps",
    "which",
    "cat",
    "head",
    "wc",
    "stat",
    "file",
    "grep",
    "egrep",
    "fgrep",
    "uniq",
    "cut",
    "tr",
    "diff",
    "dirname",
    "basename",
    "realpath",
    "readlink",
    "date",
    "uptime",
    "hostname",
    "id",
    "arch",
    "shasum",
    "md5",
]);
const FIND_FORBIDDEN_FLAGS = new Set([
    "-exec",
    "-execdir",
    "-ok",
    "-okdir",
    "-delete",
    "-fls",
    "-fprint",
    "-fprint0",
    "-fprintf",
]);
const GIT_READONLY_SUBCOMMANDS = new Set([
    "status",
    "log",
    "diff",
    "show",
    "rev-parse",
    "describe",
    "ls-files",
    "ls-tree",
    "shortlog",
    "blame",
    "version",
    "--version",
]);
const GIT_BRANCH_MUTATION_FLAGS = new Set([
    "-d",
    "-D",
    "-m",
    "-M",
    "-c",
    "-C",
    "-f",
    "--delete",
    "--move",
    "--copy",
    "--force",
    "--set-upstream-to",
    "--unset-upstream",
    "--edit-description",
    "--create-reflog",
]);
const GIT_BRANCH_READONLY_FLAGS = new Set([
    "-a",
    "--all",
    "-r",
    "--remotes",
    "-v",
    "-vv",
    "--verbose",
    "-l",
    "--list",
    "--show-current",
    "--merged",
    "--no-merged",
    "--contains",
    "--no-contains",
    "--points-at",
    "--format",
    "--sort",
    "--color",
    "--no-color",
    "-i",
    "--ignore-case",
]);
const BREW_READONLY_SUBCOMMANDS = new Set([
    "list",
    "ls",
    "info",
    "--version",
    "-v",
    "--prefix",
    "--cellar",
    "outdated",
    "deps",
    "leaves",
    "config",
    "doctor",
]);
const DOCKER_READONLY_SUBCOMMANDS = new Set([
    "ps",
    "logs",
    "inspect",
    "images",
    "version",
    "info",
]);
const COLIMA_READONLY_SUBCOMMANDS = new Set([
    "status",
    "list",
    "ls",
    "version",
]);
function normalizeBinName(token) {
    return basename(token.trim());
}
/**
 * Strict tokenizer for L1 readonly verification.
 * Returns `null` on ANY shell syntax that cannot be statically proved read-only:
 * newlines, redirections (`>`, `>>`, `<`), command substitution (`$(...)`, backticks),
 * process substitution (`<(...)`, `>(...)`), variable expansion (`$...`), subshells,
 * backgrounding (`&`), or unclosed quotes.
 */
function parseStrictL1Segments(command) {
    if (/[\r\n]/.test(command))
        return null;
    const segments = [];
    let currentSeg = [];
    let currentTok = "";
    let hasToken = false;
    let quote = null;
    const flushToken = () => {
        if (hasToken) {
            currentSeg.push(currentTok);
            currentTok = "";
            hasToken = false;
        }
    };
    const flushSegment = () => {
        flushToken();
        if (currentSeg.length === 0)
            return false;
        segments.push(currentSeg);
        currentSeg = [];
        return true;
    };
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        const next = command[i + 1];
        if (quote === "'") {
            if (ch === "'") {
                quote = null;
            }
            else {
                currentTok += ch;
            }
            continue;
        }
        if (quote === '"') {
            if (ch === '"') {
                quote = null;
            }
            else if (ch === "`" || ch === "$") {
                // Reject command substitution or variable expansion inside double quotes.
                return null;
            }
            else if (ch === "\\") {
                if (next === undefined)
                    return null;
                currentTok += next;
                i++;
            }
            else {
                currentTok += ch;
            }
            continue;
        }
        // Unquoted mode
        if (ch === "'" || ch === '"') {
            quote = ch;
            hasToken = true;
            continue;
        }
        // Disallow redirections, command/process substitution, variable expansion, subshells, brace groups.
        if (ch === ">" || ch === "<" || ch === "`" || ch === "$" || ch === "(" || ch === ")" || ch === "{" || ch === "}") {
            return null;
        }
        if (ch === "\\") {
            if (next === undefined)
                return null;
            currentTok += next;
            hasToken = true;
            i++;
            continue;
        }
        if (ch === ";") {
            if (!flushSegment())
                return null;
            continue;
        }
        if (ch === "|") {
            if (next === "|") {
                if (!flushSegment())
                    return null;
                i++;
            }
            else {
                if (!flushSegment())
                    return null;
            }
            continue;
        }
        if (ch === "&") {
            if (next === "&") {
                if (!flushSegment())
                    return null;
                i++;
                continue;
            }
            // Background `&` or `&>` is never L1.
            return null;
        }
        if (/\s/.test(ch)) {
            flushToken();
            continue;
        }
        currentTok += ch;
        hasToken = true;
    }
    if (quote !== null)
        return null;
    if (!flushSegment())
        return null;
    return segments;
}
/**
 * Best-effort loose splitter used ONLY for detecting L3 high-risk commands even inside
 * complex shell strings (redirections, command substitutions, pipelines, multi-line scripts).
 */
function splitLooseShellSegments(command) {
    const segments = [];
    let currentSeg = [];
    let currentTok = "";
    let quote = null;
    const flushTok = () => {
        if (currentTok.length > 0) {
            currentSeg.push(currentTok);
            currentTok = "";
        }
    };
    const flushSeg = () => {
        flushTok();
        if (currentSeg.length > 0) {
            segments.push(currentSeg);
            currentSeg = [];
        }
    };
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        const next = command[i + 1];
        if (quote) {
            if (ch === "\\" && quote === '"' && next !== undefined) {
                currentTok += next;
                i++;
                continue;
            }
            if (ch === quote) {
                quote = null;
            }
            else {
                currentTok += ch;
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            continue;
        }
        if (ch === ";" || ch === "\n" || ch === "\r" || ch === "|") {
            flushSeg();
            if (ch === "|" && next === "|")
                i++;
            continue;
        }
        if (ch === "&") {
            flushSeg();
            if (next === "&")
                i++;
            continue;
        }
        if (ch === "$" && next === "(") {
            flushSeg();
            i++;
            continue;
        }
        if (ch === "`" || ch === "(" || ch === ")") {
            flushSeg();
            continue;
        }
        if (/\s/.test(ch)) {
            flushTok();
            continue;
        }
        currentTok += ch;
    }
    flushSeg();
    return segments;
}
function stripLeadingEnvAssignments(tokens) {
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
        idx++;
    }
    if (idx < tokens.length && normalizeBinName(tokens[idx]) === "env") {
        idx++;
        while (idx < tokens.length && (tokens[idx].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]))) {
            idx++;
        }
    }
    return tokens.slice(idx);
}
function detectHighRiskSegment(rawTokens) {
    const tokens = stripLeadingEnvAssignments(rawTokens);
    if (tokens.length === 0)
        return null;
    const bin = normalizeBinName(tokens[0]);
    const args = tokens.slice(1);
    if (L3_ALWAYS_HIGH_RISK_BINS.has(bin)) {
        return {
            rule: `high-risk:${bin}`,
            reason: `High-risk command "${bin}" always requires explicit admin confirmation`,
        };
    }
    if (SHELL_WRAPPER_BINS.has(bin)) {
        if (args.some(a => /^-[A-Za-z]*c[A-Za-z]*$/.test(a) || a === "--command")) {
            return {
                rule: `high-risk:${bin}-c`,
                reason: `Nested shell execution ("${bin} -c") requires explicit admin confirmation`,
            };
        }
    }
    if (INLINE_INTERPRETER_BINS.has(bin)) {
        const inlineIdx = args.findIndex(a => a === "-c" || a === "-e" || a === "--eval" || a === "-r");
        if (inlineIdx >= 0) {
            const code = args.slice(inlineIdx + 1).join(" ");
            if (INLINE_DANGEROUS_CODE_RE.test(code)) {
                return {
                    rule: `high-risk:${bin}-inline`,
                    reason: `Inline ${bin} code with file/process/network operations requires explicit admin confirmation`,
                };
            }
        }
    }
    if (bin === "defaults") {
        const sub = args[0]?.toLowerCase();
        if (sub === "write" || sub === "delete" || sub === "import" || sub === "rename") {
            return {
                rule: `high-risk:defaults-${sub}`,
                reason: `Modifying macOS defaults ("defaults ${sub}") requires explicit admin confirmation`,
            };
        }
    }
    if (bin === "find") {
        if (args.some(a => FIND_FORBIDDEN_FLAGS.has(a))) {
            return {
                rule: "high-risk:find-exec-or-delete",
                reason: "find with -exec/-execdir/-ok/-delete requires explicit admin confirmation",
            };
        }
    }
    if (bin === "sysctl") {
        if (args.some(a => a === "-w" || a.includes("="))) {
            return {
                rule: "high-risk:sysctl-write",
                reason: "Modifying kernel parameters via sysctl requires explicit admin confirmation",
            };
        }
    }
    if (bin === "xattr") {
        if (args.some(a => /^-[A-Za-z]*[wdc]/.test(a))) {
            return {
                rule: "high-risk:xattr-write",
                reason: "Modifying extended file attributes requires explicit admin confirmation",
            };
        }
    }
    if (bin === "git") {
        let i = 0;
        while (i < args.length) {
            const a = args[i];
            if (a === "-C" || a === "-c" || a === "--git-dir" || a === "--work-tree") {
                i += 2;
                continue;
            }
            if (a.startsWith("-")) {
                i++;
                continue;
            }
            break;
        }
        const sub = args[i]?.toLowerCase();
        const rest = args.slice(i + 1);
        if (sub === "push") {
            return { rule: "high-risk:git-push", reason: "git push transmits changes to a remote and requires confirmation" };
        }
        if (sub === "reset" && rest.some(a => a === "--hard")) {
            return { rule: "high-risk:git-reset-hard", reason: "git reset --hard discards local changes and requires confirmation" };
        }
        if (sub === "clean") {
            return { rule: "high-risk:git-clean", reason: "git clean deletes untracked files and requires confirmation" };
        }
    }
    if (bin === "npm" || bin === "pnpm" || bin === "yarn") {
        if (args.some(a => a === "publish" || a === "unpublish")) {
            return {
                rule: `high-risk:${bin}-publish`,
                reason: `Publishing packages with ${bin} requires explicit admin confirmation`,
            };
        }
    }
    if (bin === "brew") {
        const sub = args[0]?.toLowerCase();
        if (sub === "uninstall" || sub === "remove" || sub === "rm" || sub === "zap") {
            return {
                rule: "high-risk:brew-uninstall",
                reason: "Uninstalling Homebrew packages requires explicit admin confirmation",
            };
        }
    }
    if (bin === "docker") {
        const sub = args[0]?.toLowerCase();
        const sub2 = args[1]?.toLowerCase();
        if (sub === "rm" || sub === "rmi" || sub === "push" || (sub === "system" && sub2 === "prune")) {
            return {
                rule: `high-risk:docker-${sub}`,
                reason: `Destructive or outbound docker ${sub} requires explicit admin confirmation`,
            };
        }
    }
    if (bin === "xargs") {
        // Skip xargs flags to inspect the target command
        let idx = 0;
        while (idx < args.length && args[idx].startsWith("-")) {
            const f = args[idx];
            idx += f === "-I" || f === "-n" || f === "-P" || f === "-L" || f === "-J" || f === "-d" ? 2 : 1;
        }
        const target = args.slice(idx);
        if (target.length > 0) {
            const inner = detectHighRiskSegment(target);
            if (inner)
                return inner;
        }
    }
    return null;
}
function isReadonlySegment(tokens) {
    if (tokens.length === 0)
        return false;
    // Reject leading env assignments or `env` wrapper in L1 (cannot statically trust mutated PATH/LD_PRELOAD/etc.)
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]))
        return false;
    const bin = normalizeBinName(tokens[0]);
    const args = tokens.slice(1);
    if (L1_SIMPLE_READONLY_BINS.has(bin)) {
        return true;
    }
    if (bin === "tail") {
        return !args.some(a => a === "-f" || a === "-F" || a === "--follow" || /^-[A-Za-z]*[fF]/.test(a));
    }
    if (bin === "rg") {
        return !args.some(a => a === "--pre" || a === "--pre-glob" || a.startsWith("--pre="));
    }
    if (bin === "sysctl") {
        return !args.some(a => a === "-w" || a.includes("="));
    }
    if (bin === "top") {
        // Only single-sample non-interactive snapshot mode (`top -l 1` or `top -l1`)
        for (let i = 0; i < args.length; i++) {
            if (args[i] === "-l1")
                return true;
            if (args[i] === "-l" && args[i + 1] === "1")
                return true;
        }
        return false;
    }
    if (bin === "find") {
        return !args.some(a => FIND_FORBIDDEN_FLAGS.has(a));
    }
    if (bin === "git") {
        let i = 0;
        while (i < args.length) {
            const a = args[i];
            // Forbid `-c` / `--config-env` which can inject arbitrary commands via git config (e.g. core.pager / fsmonitor).
            if (a === "-c" || a.startsWith("-c") || a === "--config-env" || a.startsWith("--config-env=")) {
                return false;
            }
            if (a === "-C" || a === "--git-dir" || a === "--work-tree") {
                if (i + 1 >= args.length)
                    return false;
                i += 2;
                continue;
            }
            if (a === "--no-pager" || a === "-P" || a.startsWith("--git-dir=") || a.startsWith("--work-tree=")) {
                i++;
                continue;
            }
            if (a === "--version")
                return true;
            if (a.startsWith("-"))
                return false;
            break;
        }
        const sub = args[i];
        if (!sub)
            return false;
        if (GIT_READONLY_SUBCOMMANDS.has(sub))
            return true;
        if (sub === "branch") {
            const rest = args.slice(i + 1);
            if (rest.length === 0)
                return true;
            // Allow ONLY known read-only flags (no positional branch creation or delete/move/copy flags).
            return rest.every(a => {
                if (GIT_BRANCH_MUTATION_FLAGS.has(a))
                    return false;
                if (GIT_BRANCH_READONLY_FLAGS.has(a))
                    return true;
                if (a.startsWith("--format=") || a.startsWith("--sort=") || a.startsWith("--color="))
                    return true;
                return false;
            });
        }
        return false;
    }
    if (bin === "brew") {
        const sub = args[0];
        return typeof sub === "string" && BREW_READONLY_SUBCOMMANDS.has(sub);
    }
    if (bin === "docker") {
        const sub = args[0];
        return typeof sub === "string" && DOCKER_READONLY_SUBCOMMANDS.has(sub);
    }
    if (bin === "colima") {
        const sub = args[0];
        return typeof sub === "string" && COLIMA_READONLY_SUBCOMMANDS.has(sub);
    }
    return false;
}
/**
 * Pure, deterministic 4-level risk classifier for `bot_computer_exec`:
 *  - L0 (`blocked`): hard-denied by `evaluateComputerExecPrecheck`; NEVER auto-approved, NEVER prompts.
 *  - L3 (`high_risk`): destructive, privilege/system-config, network egress, or unsafe inline shell/code; ALWAYS prompts, NEVER allows turn grant.
 *  - L1 (`readonly`): strict whitelist of read-only inspection commands without redirections/substitutions/protected paths.
 *  - L2 (`standard`): everything else (local builds, tests, git commit, etc.); may use turn grant in `smart` or auto-approve in `auto_safe`.
 */
export function classifyComputerExecRisk(request, extraProtectedPaths = []) {
    const precheck = evaluateComputerExecPrecheck(request, extraProtectedPaths);
    if (!precheck.allowed) {
        return {
            level: "blocked",
            rule: precheck.rule,
            reason: precheck.reason ?? "Command rejected by L0 host security policy",
        };
    }
    const hasBin = typeof request.bin === "string" && request.bin.trim().length > 0;
    if (hasBin) {
        const tokens = [request.bin.trim(), ...(request.args ?? []).map(String)];
        const highRisk = detectHighRiskSegment(tokens);
        if (highRisk) {
            return { level: "high_risk", rule: highRisk.rule, reason: highRisk.reason };
        }
        if (isReadonlySegment(tokens)) {
            return { level: "readonly", reason: "Whitelisted read-only host inspection command" };
        }
        return { level: "standard", reason: "Standard local host command" };
    }
    const command = request.command.trim();
    const looseSegments = splitLooseShellSegments(command);
    for (const seg of looseSegments) {
        const highRisk = detectHighRiskSegment(seg);
        if (highRisk) {
            return { level: "high_risk", rule: highRisk.rule, reason: highRisk.reason };
        }
    }
    const strictSegments = parseStrictL1Segments(command);
    if (strictSegments && strictSegments.length > 0 && strictSegments.every(isReadonlySegment)) {
        return { level: "readonly", reason: "Whitelisted read-only host inspection command" };
    }
    return { level: "standard", reason: "Standard local host command" };
}
// ---------------------------------------------------------------------------
// Sanitized single-line tool progress summaries (<= 120 chars, zero secrets)
// ---------------------------------------------------------------------------
const SECRET_PATTERNS = [
    /Bearer\s+[A-Za-z0-9._~+/=-]+/giu,
    /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/gu,
    /([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH)[A-Za-z0-9_]*\s*[=:]\s*)(\S+)/giu,
    /((?:authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*)(\S+)/giu,
    /(https?:\/\/[^/\s:@]+:)([^/\s@]+)(@)/giu,
];
export function sanitizeToolProgressText(raw, maxChars = 120) {
    let text = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
    if (!text)
        return "";
    for (const re of SECRET_PATTERNS) {
        text = text.replace(re, (...args) => {
            // Preserve key prefix when pattern has capture groups
            if (typeof args[1] === "string" && typeof args[2] === "string") {
                if (typeof args[3] === "string")
                    return `${args[1]}[REDACTED]${args[3]}`;
                return `${args[1]}[REDACTED]`;
            }
            return "[REDACTED]";
        });
    }
    if (text.length <= maxChars)
        return text;
    return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}
function summarizeExecCommandShort(args, maxCmdChars = 84) {
    const raw = typeof args.command === "string" && args.command.trim().length > 0
        ? args.command.trim()
        : typeof args.bin === "string" && args.bin.trim().length > 0
            ? [args.bin.trim(), ...(Array.isArray(args.args) ? args.args.map(String) : [])].join(" ")
            : "";
    const cleaned = sanitizeToolProgressText(raw, maxCmdChars);
    return cleaned || "本机命令";
}
function safeUrlHost(raw) {
    try {
        return new URL(raw).hostname || raw;
    }
    catch {
        return raw;
    }
}
export function formatComputerToolProgressSummary(toolName, phase, args = {}, resultOrError) {
    if (!toolName.startsWith("bot_computer_"))
        return undefined;
    const rec = resultOrError && typeof resultOrError === "object" && !Array.isArray(resultOrError)
        ? resultOrError
        : {};
    const errCode = typeof rec.code === "string" ? rec.code : undefined;
    if (toolName === MAC_BROWSER || toolName === MAC_BROWSER_CONFIRM) {
        const action = toolName === MAC_BROWSER_CONFIRM ? "确认操作" : String(args.action ?? "浏览");
        return sanitizeToolProgressText(`Mac Chrome · ${action}${rec.approvalRequired ? " · 需要确认" : ""}`, 120);
    }
    if (toolName === "bot_computer_exec") {
        const cmd = summarizeExecCommandShort(args, 84);
        if (phase === "started") {
            return sanitizeToolProgressText(cmd, 120);
        }
        if (phase === "completed") {
            const exitCode = typeof rec.exitCode === "number" ? rec.exitCode : 0;
            return sanitizeToolProgressText(`${cmd} · exit ${exitCode}`, 120);
        }
        if (errCode === "computer/exec-timeout" || rec.timedOut === true) {
            return sanitizeToolProgressText(`${cmd} · 已超时`, 120);
        }
        if (errCode === "computer/exec-denied") {
            const rule = typeof rec.rule === "string" && rec.rule.trim() ? rec.rule.trim() : "policy";
            return sanitizeToolProgressText(`${cmd} · 已拦截(${rule})`, 120);
        }
        if (typeof rec.exitCode === "number") {
            return sanitizeToolProgressText(`${cmd} · exit ${rec.exitCode}`, 120);
        }
        return sanitizeToolProgressText(`${cmd} · 执行失败`, 120);
    }
    if (phase === "failed") {
        if (errCode === "computer/blocked-app")
            return "已拦截受保护敏感应用";
        if (errCode === "computer/busy-by-other-bot") {
            const details = rec.details && typeof rec.details === "object" && !Array.isArray(rec.details)
                ? rec.details
                : undefined;
            const owner = typeof details?.ownerBotName === "string" && details.ownerBotName.trim()
                ? details.ownerBotName.trim()
                : undefined;
            return sanitizeToolProgressText(owner ? `另一只 Bot（${owner}）正在使用 Mac 副屏` : "另一只 Bot 正在使用 Mac 副屏", 120);
        }
        if (errCode === "computer/screen-locked")
            return "Mac 当前已锁屏";
        if (errCode === "computer/host-busy")
            return "本机使用中，已自动礼让";
        if (errCode === "computer/permission-missing")
            return "Mac 缺少录屏或辅助功能授权";
        if (errCode === "computer/takeover-active")
            return "人工接管中，已暂停操作";
    }
    if (toolName === "bot_computer_profile") {
        if (phase === "completed" && rec.profile && typeof rec.profile === "object") {
            const prof = rec.profile;
            const parts = [prof.chip, prof.osVersion].filter((v) => typeof v === "string" && v.trim().length > 0);
            if (parts.length > 0)
                return sanitizeToolProgressText(parts.join(" · "), 120);
        }
        return phase === "failed" ? "读取 Mac 主机配置失败" : "读取 Mac 主机配置";
    }
    if (toolName === "bot_computer_observe") {
        if (phase === "completed" && typeof rec.frontmostApp === "string" && rec.frontmostApp.trim()) {
            return sanitizeToolProgressText(`截屏完成 · ${rec.frontmostApp.trim()}`, 120);
        }
        return phase === "failed" ? "截取 Mac 副屏画面失败" : "截取 Mac 副屏画面";
    }
    if (toolName === "bot_computer_mouse") {
        const action = typeof args.action === "string" ? args.action : "click";
        const x = typeof args.x === "number" ? Math.round(args.x) : undefined;
        const y = typeof args.y === "number" ? Math.round(args.y) : undefined;
        const coords = x !== undefined && y !== undefined ? ` (${x}, ${y})` : "";
        const verb = action === "double_click"
            ? "双击"
            : action === "right_click"
                ? "右键"
                : action === "move"
                    ? "移动至"
                    : action === "drag"
                        ? "拖拽"
                        : action === "scroll"
                            ? "滚动"
                            : "点击";
        return sanitizeToolProgressText(`${verb}${coords}`, 120);
    }
    if (toolName === "bot_computer_keyboard") {
        const action = typeof args.action === "string" ? args.action : "type";
        if (action === "type") {
            const len = typeof args.text === "string" ? args.text.length : 0;
            return len > 0 ? `输入文本（${len} 字符）` : "输入文本";
        }
        if (action === "hotkey") {
            const mods = Array.isArray(args.modifiers) ? args.modifiers.map(String) : [];
            const key = typeof args.key === "string" ? args.key : "";
            const combo = [...mods, ...(key ? [key] : [])].join("+");
            return sanitizeToolProgressText(combo ? `快捷键 ${combo}` : "发送快捷键", 120);
        }
        const key = typeof args.key === "string" ? args.key : "";
        return sanitizeToolProgressText(key ? `按键 ${key}` : "发送按键", 120);
    }
    if (toolName === "bot_computer_app") {
        const action = typeof args.action === "string" ? args.action : "open";
        if (action === "wait") {
            const ms = typeof args.waitMs === "number" ? Math.round(args.waitMs) : 1000;
            return `等待 ${ms}ms`;
        }
        const target = (typeof args.appName === "string" && args.appName.trim()) ||
            (typeof args.bundleId === "string" && args.bundleId.trim()) ||
            (typeof args.url === "string" && args.url.trim() ? safeUrlHost(args.url.trim()) : "应用");
        return sanitizeToolProgressText(`${action === "focus" ? "切换至" : "打开"} ${target}`, 120);
    }
    return undefined;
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
    "computer/busy-by-other-bot",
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
    const { scope, botName, computerConfig, bridge, ledger, supportsImages, unattended, signal, now, assertAccess, onFrame, waitForTakeoverRelease, } = options;
    const guiOwner = {
        botId: scope.botId,
        ...(botName?.trim() ? { botName: botName.trim() } : {}),
    };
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
            description: "Execute a controlled command on the admin's Mac mini host. Provide EITHER `bin`+`args` OR `command` (NEVER both). Approval follows the Bot's admin policy (safe read-only commands may run automatically; write/high-risk commands require mobile confirmation). Privilege escalation, TCC/Keychain tampering, and SSH/signing/bot credential paths are hard-blocked (`computer/exec-denied`) — NEVER blindly retry a command rejected by security policy.",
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
    const browserApproval = bridge.browserReady ? mountMacBrowser(tools, options, bridge, recordAudit, sanitizeToolProgressText) : undefined;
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
                    obs = await bridge.observe({ ...guiOwner }, signal);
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
                    const obs = await bridge.observe({ quality: inputData.quality, ...guiOwner }, signal);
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
                    const { raw, observe } = await bridge.mouse({ ...inputData, ...guiOwner, captureAfter: true }, signal);
                    if (observe) {
                        onFrame(observe, "mouse");
                    }
                    const stateChanged = typeof raw.stateChanged === "boolean" ? raw.stateChanged : undefined;
                    const frameChanged = typeof raw.frameChanged === "boolean" ? raw.frameChanged : undefined;
                    const anyChanged = stateChanged === true || frameChanged === true;
                    const noChange = !anyChanged && (stateChanged === false || frameChanged === false);
                    const outcome = anyChanged
                        ? "delivered_changed"
                        : noChange
                            ? "delivered_no_change"
                            : "delivered";
                    const postActionCaptureError = typeof raw.postActionCaptureError === "string" && raw.postActionCaptureError.length > 0
                        ? raw.postActionCaptureError
                        : undefined;
                    const hitEnabled = typeof raw.hitEnabled === "boolean" ? raw.hitEnabled : undefined;
                    const deliveryMethod = typeof raw.deliveryMethod === "string" ? raw.deliveryMethod : undefined;
                    const hitRole = typeof raw.hitRole === "string" && raw.hitRole.length > 0 ? raw.hitRole : undefined;
                    const hitTitle = typeof raw.hitTitle === "string" && raw.hitTitle.length > 0 ? raw.hitTitle : undefined;
                    const windowId = typeof raw.windowId === "number" && Number.isFinite(raw.windowId) ? raw.windowId : undefined;
                    const displayScale = typeof raw.displayScale === "number" && Number.isFinite(raw.displayScale) ? raw.displayScale : undefined;
                    recordAudit("bot_computer_mouse", noChange ? "ok:no-change" : "ok");
                    const meta = observe ? extractComputerFrameMetadata(observe) : undefined;
                    const basePrefix = noChange
                        ? `Mouse ${inputData.action} at (${inputData.x}, ${inputData.y}) was delivered, but no control or screen change was detected${hitEnabled === false ? " (target control is disabled)" : ""}`
                        : `Mouse ${inputData.action} at (${inputData.x}, ${inputData.y}) succeeded`;
                    const captureNote = meta
                        ? `; captured frame #${meta.frameSeq} (${meta.width}x${meta.height}), frontmost: ${meta.frontmostApp ?? "none"}`
                        : postActionCaptureError
                            ? `; post-action screenshot failed (${postActionCaptureError})`
                            : "";
                    return {
                        ok: true,
                        delivered: true,
                        outcome,
                        action: inputData.action,
                        x: inputData.x,
                        y: inputData.y,
                        ...(deliveryMethod ? { deliveryMethod } : {}),
                        ...(stateChanged !== undefined ? { stateChanged } : {}),
                        ...(frameChanged !== undefined ? { frameChanged } : {}),
                        ...(hitRole ? { hitRole } : {}),
                        ...(hitTitle ? { hitTitle } : {}),
                        ...(hitEnabled !== undefined ? { hitEnabled } : {}),
                        ...(windowId !== undefined ? { windowId } : {}),
                        ...(displayScale !== undefined ? { displayScale } : {}),
                        ...(postActionCaptureError ? { postActionCaptureError } : {}),
                        ...(typeof raw.cursorRestored === "boolean" ? { cursorRestored: raw.cursorRestored } : {}),
                        ...(meta ?? {}),
                        summary: `${basePrefix}${captureNote}`,
                    };
                }
                catch (error) {
                    const out = toToolErrorResultOrRethrow(error);
                    recordAudit("bot_computer_mouse", `error:${out.code}`);
                    return { ...out, delivered: false, outcome: "delivery_failed" };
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
                    const { observe } = await bridge.keyboard({ ...inputData, ...guiOwner, captureAfter: true }, signal);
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
            description: "Open or focus a non-browser application on the Mac mini Bot display or wait briefly. Never open URLs or user browser windows here. Automatically captures an updated screenshot after the action.",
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
                if (inputData.url || /chrome|chromium|safari|firefox|msedge|microsoft[ .]?edge|brave/i.test(`${inputData.appName} ${inputData.bundleId}`)) {
                    return { error: true, code: "computer/blocked-app", message: "Use dedicated Mac Chrome or public sandbox tools. Do not activate personal browsers." };
                }
                const takeover = await waitForTakeoverRelease(signal);
                assertAccess?.("computer");
                signal.throwIfAborted();
                if (takeover.waited) {
                    return buildResumedAfterTakeoverResult(takeover.observe, "bot_computer_app");
                }
                try {
                    const { raw, observe } = await bridge.app({
                        ...inputData,
                        ...guiOwner,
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
        browserApproval,
    };
}
