import { execFile, fork } from "node:child_process";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
const ERROR_MESSAGES = {
    aborted: "The vault operation was cancelled.",
    offline: "The vault remote is temporarily unreachable.",
    "authentication-failed": "The vault remote rejected authentication.",
    "already-exists": "A note already exists at that vault path.",
    "git-failed": "The vault Git operation failed.",
    "git-unavailable": "A Git installation with HTTPS DNS pinning is required.",
    "invalid-remote": "The vault remote or authorized network address is invalid.",
    "invalid-path": "The vault path is invalid or protected.",
    "invalid-note": "The note must be bounded, valid UTF-8 Markdown.",
    "not-connected": "The account has no local vault checkout.",
    "not-found": "The vault entry was not found.",
    "quota-exceeded": "The vault storage quota was exceeded.",
    "unsafe-vault": "The vault contains an unsupported or unsafe entry.",
    "storage-failed": "The vault storage operation failed.",
};
export class ObsidianVaultError extends Error {
    code;
    constructor(code) {
        super(ERROR_MESSAGES[code]);
        this.name = "ObsidianVaultError";
        this.code = code;
    }
}
const SAFE_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin";
const DNS_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const REMOTE_PATH = /^\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\/?$/;
const BRANCH_SEGMENT = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const GIT_TIMEOUT_MS = 90_000;
export function checkObsidianAbort(signal) {
    if (signal?.aborted)
        throw new ObsidianVaultError("aborted");
}
export function validateObsidianRemote(remote) {
    const { url, pinnedIp, branch, authorization } = remote;
    const parsed = URL.parse(url);
    if (typeof url !== "string" || url.length > 2_048 || !parsed || parsed.href !== url ||
        parsed.protocol !== "https:" || !DNS_NAME.test(parsed.hostname) || isIP(parsed.hostname) ||
        parsed.username || parsed.password || parsed.search || parsed.hash ||
        url.includes("?") || url.includes("#") || url.includes("@") ||
        !REMOTE_PATH.test(parsed.pathname) || !isIP(pinnedIp) || pinnedIp.includes("%") ||
        typeof branch !== "string" || branch.length > 200 || branch === "HEAD" || branch.endsWith(".") ||
        branch.includes("..") || branch.split("/").some(part => !BRANCH_SEGMENT.test(part) || part.endsWith(".lock")) ||
        (authorization !== undefined &&
            (typeof authorization !== "string" || authorization.length > 8_192 || !/^(?:Basic|Bearer) [!-~]+$/.test(authorization)))) {
        throw new ObsidianVaultError("invalid-remote");
    }
    return { url, pinnedIp, branch, ...(authorization === undefined ? {} : { authorization }) };
}
const SAFE_CONFIG = [
    ["core.hooksPath", "/dev/null"],
    ["core.symlinks", "false"],
    ["core.protectHFS", "true"],
    ["core.protectNTFS", "true"],
    ["core.attributesFile", "/dev/null"],
    ["core.fsmonitor", "false"],
    ["core.autocrlf", "false"],
    ["core.askPass", ""],
    ["credential.helper", ""],
    ["credential.interactive", "false"],
    ["protocol.allow", "never"],
    ["protocol.https.allow", "always"],
    ["protocol.file.allow", "never"],
    ["http.followRedirects", "false"],
    ["http.proxy", ""],
    ["http.sslVerify", "true"],
    ["http.lowSpeedLimit", "1"],
    ["http.lowSpeedTime", "15"],
    ["http.extraHeader", ""],
    ["submodule.recurse", "false"],
    ["fetch.recurseSubmodules", "false"],
    ["fetch.fsckObjects", "true"],
    ["fetch.unpackLimit", "1"],
    ["transfer.bundleURI", "false"],
    ["promisor.acceptFromServer", "none"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["commit.gpgSign", "false"],
    ["push.gpgSign", "false"],
    ["user.name", "Cetus Bot"],
    ["user.email", "cetus-bot@users.noreply.invalid"],
];
function gitEnv(cwd, remote) {
    // Build from scratch so ambient proxies, Git config, tracing, and credentials never enter the child.
    const env = {
        PATH: SAFE_PATH,
        HOME: "/dev/null",
        XDG_CONFIG_HOME: "/dev/null",
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CEILING_DIRECTORIES: cwd,
        GIT_ALLOW_PROTOCOL: remote ? "https" : "",
        GIT_LITERAL_PATHSPECS: "1",
        GIT_OPTIONAL_LOCKS: "0",
    };
    const configs = [...SAFE_CONFIG];
    if (remote) {
        const endpoint = new URL(remote.url);
        const ip = isIP(remote.pinnedIp) === 6 ? `[${remote.pinnedIp}]` : remote.pinnedIp;
        configs.push(["http.curloptResolve", `${endpoint.hostname}:${endpoint.port || "443"}:${ip}`]);
        if (remote.authorization)
            configs.push(["http.extraHeader", `Authorization: ${remote.authorization}`]);
    }
    env.GIT_CONFIG_COUNT = String(configs.length);
    configs.forEach(([key, value], index) => {
        env[`GIT_CONFIG_KEY_${index}`] = key;
        env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
    return env;
}
// Only a single, local Git diagnostic for the pinned destination can permit stale reads.
export function classifyGitFailure(args, stderr) {
    if (args[0] !== "fetch" && args[0] !== "clone")
        return;
    const url = args[args.indexOf("--") + 1];
    if (!url?.startsWith("https://"))
        return;
    const host = new URL(url).hostname;
    const line = stderr.trimEnd();
    for (const target of [url, `${url}/`]) {
        if (line === `fatal: Authentication failed for '${target}'`)
            return "authentication-failed";
        const prefix = `fatal: unable to access '${target}': `;
        if (!line.startsWith(prefix))
            continue;
        const reason = line.slice(prefix.length);
        if (/^The requested URL returned error: (401|403)$/.test(reason))
            return "authentication-failed";
        const failed = `Failed to connect to ${host} port ${new URL(url).port || 443}`;
        if (reason.startsWith(failed) && /^(?: after \d+ ms)?: (?:Could not connect to server|Connection refused|Network is unreachable|Operation timed out)$/.test(reason.slice(failed.length)))
            return "offline";
    }
}
let activeWorkers = 0;
export function hasObsidianGitWorker() { return activeWorkers > 0; }
export function runObsidianGitProcess(command) {
    checkObsidianAbort(command.signal);
    return new Promise((resolve, reject) => {
        // Git's remote-https helper can outlive Git. Keep both in a dedicated process group.
        const worker = fork(new URL("./obsidian-git-worker.js", import.meta.url), [], {
            cwd: command.cwd,
            detached: true,
            execArgv: [],
            env: { PATH: SAFE_PATH },
            stdio: ["ignore", "ignore", "ignore", "ipc"],
            serialization: "advanced",
        });
        activeWorkers++;
        const stop = () => {
            if (worker.pid !== undefined) {
                try {
                    process.kill(-worker.pid, "SIGKILL");
                }
                catch { /* Process group already exited. */ }
            }
        };
        let reply;
        const timeout = setTimeout(stop, GIT_TIMEOUT_MS);
        worker.on("error", stop);
        worker.once("message", (result) => {
            reply = result;
            // Also closes descendants after a Git maxBuffer failure or an unexpected helper exit.
            stop();
        });
        worker.once("close", () => {
            activeWorkers--;
            clearTimeout(timeout);
            command.signal?.removeEventListener("abort", stop);
            if (command.signal?.aborted)
                reject(new ObsidianVaultError("aborted"));
            else if (reply === undefined || typeof reply === "string")
                reject(new ObsidianVaultError(reply ?? "git-failed"));
            else
                resolve(reply);
        });
        command.signal?.addEventListener("abort", stop, { once: true });
        if (command.signal?.aborted)
            stop();
        else {
            const { bin, args, cwd, env } = command;
            worker.send({ bin, args, cwd, env }, error => { if (error)
                stop(); });
        }
    });
}
export class ObsidianGit {
    #bin;
    #runner;
    #pinSupport;
    constructor(bin, runner) {
        if (bin !== "git" && !isAbsolute(bin))
            throw new ObsidianVaultError("git-unavailable");
        this.#bin = bin;
        this.#runner = runner;
    }
    async run(cwd, args, signal, remote) {
        checkObsidianAbort(signal);
        if (process.platform === "win32")
            throw new ObsidianVaultError("git-unavailable");
        if (remote) {
            this.#pinSupport ??= new Promise(resolve => {
                execFile(this.#bin, ["help", "--config"], {
                    cwd: "/", env: gitEnv("/"), shell: false, timeout: 5_000, maxBuffer: 512 * 1024,
                }, (error, stdout) => resolve(!error && /^http\.curloptResolve$/im.test(stdout)));
            });
            if (!await this.#pinSupport)
                throw new ObsidianVaultError("git-unavailable");
            checkObsidianAbort(signal);
        }
        try {
            const result = await this.#runner({ bin: this.#bin, args, cwd, env: gitEnv(cwd, remote), ...(signal ? { signal } : {}) });
            checkObsidianAbort(signal);
            return result;
        }
        catch (error) {
            checkObsidianAbort(signal);
            if (error instanceof ObsidianVaultError)
                throw error;
            throw new ObsidianVaultError("git-failed");
        }
    }
    async require(cwd, args, signal, remote) {
        const result = await this.run(cwd, args, signal, remote);
        if (result.code !== 0)
            throw new ObsidianVaultError("git-failed");
        return result.stdout;
    }
}
