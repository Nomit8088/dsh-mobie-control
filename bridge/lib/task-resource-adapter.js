/**
 * P5 host resource adapter for CordisTaskHost (M1-C). Off by default and assembled only by synthetic tests.
 *
 * - The trusted host map says which directory and shared resources (database files, logical databases, services,
 *   dependencies, ports) each DSH workspace may touch. It is host configuration, never RPC data, and is re-read on
 *   every call so a changed or broken map turns into an unknown inventory.
 * - Built-in observers can only add negative evidence (`busy`, `running`, `dirty`) or report `unknown`. They never
 *   prove that something is idle. Positive proof for direct DSH sessions in other processes, external writers,
 *   residual work and the executor's descendants must come from a trusted {@link TaskResourceFence}. No production
 *   fence exists in this build, so a real host cannot assemble the adapter and every gate stays unknown.
 * - Built-in observers run only on platforms verified for them (`darwin`). Elsewhere they report unknown.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { TaskResourceClaims, canonicalTaskResource, } from "./task-resource-claims.js";
import { localSessionEnvironment, localWorkspaceEnvironment } from "./workspace-environment.js";
/** Platforms on which the built-in observers were exercised. Windows is not verified. */
export const TASK_RESOURCE_OBSERVER_PLATFORMS = Object.freeze(["darwin"]);
const ID = /^[\w.:@+-]{1,256}$/;
const plain = (value) => typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const onlyKeys = (value, keys) => Object.keys(value).every(k => keys.includes(k));
function parseResource(raw) {
    if (!plain(raw))
        throw new Error("invalid task resource");
    switch (raw.kind) {
        case "environment":
        case "databaseFile":
            if (onlyKeys(raw, ["kind", "path"]) && typeof raw.path === "string" && isAbsolute(raw.path))
                return { kind: raw.kind, path: raw.path };
            break;
        case "database":
        case "service":
        case "dependency":
            if (onlyKeys(raw, ["kind", "id"]) && typeof raw.id === "string" && ID.test(raw.id))
                return { kind: raw.kind, id: raw.id };
            break;
        case "port":
            if (onlyKeys(raw, ["kind", "port"]) && Number.isInteger(raw.port) && raw.port > 0 && raw.port <= 65535) {
                return { kind: "port", port: raw.port };
            }
            break;
    }
    // Directories other than the worktree are not accepted here: one entry, one worktree root.
    throw new Error("invalid task resource");
}
/**
 * Parse the host map `{ version: 1, workspaces: { [workspaceId]: { revision, directory, shared } } }`.
 * Throws on any unknown key, relative path, duplicate or malformed value.
 */
export function parseTaskResourceMap(raw) {
    if (!plain(raw) || !onlyKeys(raw, ["version", "workspaces"]) || raw.version !== 1 || !plain(raw.workspaces)) {
        throw new Error("invalid task resource map");
    }
    const out = new Map();
    for (const [workspaceId, value] of Object.entries(raw.workspaces)) {
        if (!ID.test(workspaceId) || !plain(value) || !onlyKeys(value, ["revision", "directory", "shared"])
            || !Number.isSafeInteger(value.revision) || value.revision < 0
            || typeof value.directory !== "string" || !isAbsolute(value.directory)
            || !Array.isArray(value.shared)) {
            throw new Error("invalid task resource map");
        }
        const shared = value.shared.map(parseResource);
        const keys = shared.map(r => JSON.stringify(r));
        if (new Set(keys).size !== keys.length)
            throw new Error("invalid task resource map");
        out.set(workspaceId, { workspaceId, revision: value.revision, directory: value.directory, shared });
    }
    return out;
}
function directoryIdentity(path) {
    try {
        if (!isAbsolute(path))
            return undefined;
        const real = realpathSync.native(path);
        const stat = statSync(real, { bigint: true });
        if (!stat.isDirectory() || !stat.ino)
            return undefined;
        return `${stat.dev}:${stat.ino}`;
    }
    catch {
        return undefined;
    }
}
function canonicalKeys(resources) {
    try {
        return resources.map(r => JSON.stringify(canonicalTaskResource(r))).sort();
    }
    catch {
        return undefined;
    }
}
export function createTaskResourceInventory(options) {
    const entries = () => {
        try {
            return parseTaskResourceMap(options.map());
        }
        catch {
            return undefined;
        }
    };
    const resolve = (entry, sessionId) => {
        const registry = options.workspaceRegistry();
        const workspace = localWorkspaceEnvironment(registry, entry.workspaceId);
        if (!workspace)
            return undefined;
        if (sessionId !== undefined) {
            const attached = options.agents()?.get(sessionId)?.session;
            const session = options.host.get("sessions")?.get(sessionId);
            if (!session || !registry?.get(entry.workspaceId)?.sessionIds.includes(sessionId) || registry.archivedSessionIds.includes(sessionId)
                || (attached && attached !== session)
                || localSessionEnvironment(registry, sessionId, session, options.host)?.identity !== workspace.identity)
                return undefined;
        }
        const mapped = directoryIdentity(entry.directory);
        if (!mapped || mapped !== directoryIdentity(workspace.path))
            return undefined;
        const resources = [{ kind: "directory", path: entry.directory }, ...structuredClone(entry.shared)];
        return canonicalKeys(resources) ? resources : undefined;
    };
    return {
        resourcesFor(_command, target) {
            const entry = entries()?.get(target.workspaceId);
            if (!entry)
                return null;
            return resolve(entry, target.sessionId) ?? null;
        },
        workspaceResources(workspaceId) {
            const entry = entries()?.get(workspaceId);
            return (entry && resolve(entry)) ?? null;
        },
        matches(claim, target) {
            try {
                const entry = entries()?.get(target.workspaceId);
                if (!entry || entry.revision !== target.mapRevision)
                    return false;
                const resources = resolve(entry, target.sessionId);
                const keys = resources && canonicalKeys(resources);
                const held = canonicalKeys(claim.resources);
                return !!keys && !!held && keys.length === held.length && keys.every((key, i) => key === held[i]);
            }
            catch {
                return false;
            }
        },
        inventory(claim) {
            const held = canonicalKeys(claim.resources);
            const map = entries();
            if (!held || !map)
                return "unknown";
            for (const entry of map.values()) {
                const resources = resolve(entry);
                const keys = resources && canonicalKeys(resources);
                if (keys && keys.length === held.length && keys.every((k, i) => k === held[i]))
                    return "complete";
            }
            return "unknown";
        },
    };
}
const OCCUPANCY = new Set(["idle", "busy", "unknown"]);
function ask(allowed, read) {
    try {
        const value = read();
        const set = allowed instanceof Set ? allowed : new Set(allowed);
        return typeof value === "string" && set.has(value) ? value : "unknown";
    }
    catch {
        return "unknown";
    }
}
/** busy dominates; idle needs the fence and no busy observation. */
function occupancy(fenced, observed) {
    if (fenced === "busy" || observed.includes("busy"))
        return "busy";
    return fenced === "idle" ? "idle" : "unknown";
}
export function createTaskResourceProbe(options) {
    const observers = options.observers ?? [];
    const fence = options.fence;
    return (claim, phase) => {
        const field = (name) => occupancy(fence ? ask(OCCUPANCY, () => fence[name](claim, phase)) : "unknown", observers.map(o => (o[name] ? ask(OCCUPANCY, () => o[name](claim, phase)) : "unknown")));
        const worktrees = observers.filter(o => o.worktree).map(o => ask(["clean", "dirty", "unknown"], () => o.worktree(claim, phase)));
        const worktree = worktrees.length === 0 || worktrees.includes("unknown") ? "unknown"
            : worktrees.includes("dirty") ? "dirty" : "clean";
        const runs = observers.filter(o => o.run).map(o => ask(["notStarted", "ended", "running", "unknown"], () => o.run(claim, phase)));
        const descendants = fence ? ask(["notStarted", "stopped", "running", "unknown"], () => fence.descendants(claim, phase)) : "unknown";
        let ownerRun = "unknown";
        if (runs.includes("running") || descendants === "running")
            ownerRun = "running";
        else if (runs.length && runs.every(r => r === "notStarted") && descendants === "notStarted")
            ownerRun = "notStarted";
        else if (phase === "release" && runs.length && runs.every(r => r === "ended") && descendants === "stopped")
            ownerRun = "stopped";
        return {
            inventory: ask(["complete", "unknown"], () => options.inventory(claim)),
            directDsh: field("directDsh"),
            externalWriters: field("externalWriters"),
            worktree,
            residual: field("residual"),
            ownerRun,
            resources: claim.resources.map(resource => occupancy(fence ? ask(OCCUPANCY, () => fence.resource(resource, claim, phase)) : "unknown", observers.map(o => (o.resource ? ask(OCCUPANCY, () => o.resource(resource, claim, phase)) : "unknown")))),
        };
    };
}
// ---------------------------------------------------------------------------------------------------------------
// Built-in observers
function within(parent, child) {
    const suffix = relative(parent.normalize().toLowerCase(), child.normalize().toLowerCase());
    return !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`);
}
function overlapsDirectory(workspacePath, claimed) {
    let real;
    try {
        real = realpathSync.native(workspacePath);
    }
    catch {
        return true;
    } // unreadable: assume it may overlap
    const id = directoryIdentity(real);
    return claimed.some(dir => within(dir, real) || within(real, dir) || (id !== undefined && id === directoryIdentity(dir)));
}
const fromRun = (message, runId) => message?.source?.rpcId === runId;
/**
 * This DSH process only. A running or queued session in any workspace that overlaps a claimed directory is busy.
 * It cannot see other DSH processes, so it never proves idle.
 */
export function createInProcessDshObserver(options) {
    return {
        directDsh(claim) {
            const registry = options.workspaceRegistry();
            const agents = options.agents();
            if (!registry || !agents)
                return "unknown";
            const dirs = claim.resources.flatMap(r => (r.kind === "directory" ? [r.path] : []));
            for (const workspace of registry.list()) {
                for (const id of workspace.sessionIds) {
                    const agent = agents.get(id);
                    if (!agent)
                        continue;
                    // An unverified live writer could overlap even if the workspace's main directory does not.
                    const local = localSessionEnvironment(registry, id, agent.session, options.host);
                    if (local && !overlapsDirectory(local.path, dirs))
                        continue;
                    if (agent.status !== "idle")
                        return "busy";
                    const queued = [...agent.inbox.nextTurn, ...agent.inbox.nextStep];
                    if (queued.some(m => !fromRun(m, claim.ownerRunId)))
                        return "busy";
                }
            }
            return "unknown";
        },
        run(claim) {
            const record = options.runOf(claim.ownerRunId);
            const agents = options.agents();
            if (!record || !agents)
                return "unknown";
            const agent = agents.get(record.sessionId);
            if (!agent)
                return "unknown";
            const registry = options.workspaceRegistry();
            const local = localSessionEnvironment(registry, record.sessionId, agent.session, options.host);
            const directories = claim.resources.filter(r => r.kind === "directory");
            const identity = local?.workspaceId && registry?.get(local.workspaceId)?.sessionIds.includes(record.sessionId)
                && !registry.archivedSessionIds.includes(record.sessionId) && directoryIdentity(local.path);
            if (!identity || directories.length !== 1 || !("path" in directories[0])
                || directoryIdentity(directories[0].path) !== identity)
                return "unknown";
            if ([...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(m => fromRun(m, claim.ownerRunId)))
                return "running";
            const events = agent.session.snapshotEvents?.(0);
            if (!Array.isArray(events))
                return "unknown";
            const seen = events.some(e => {
                const data = e.data;
                return fromRun(data, claim.ownerRunId)
                    || (Array.isArray(data?.inserted) && data.inserted.some(m => fromRun(m, claim.ownerRunId)));
            });
            if (!seen)
                return "notStarted";
            if (agent.status !== "idle")
                return "running";
            return record.settled === true ? "ended" : "unknown";
        },
    };
}
const SAFE_ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" };
function run(file, args, timeoutMs, extraEnv = {}) {
    const result = spawnSync(file, args, {
        encoding: "utf8", timeout: timeoutMs, maxBuffer: 1 << 20, windowsHide: true, shell: false,
        env: { ...SAFE_ENV, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"],
    });
    return result.error || result.signal ? undefined : result;
}
/**
 * `git status` of every claimed directory, which must be a worktree top level. Git runs without optional locks,
 * fsmonitor or global/system config. An in-progress Git operation, a timeout or any error reports unknown.
 * Repository-local config (for example clean filters) is still honoured.
 */
export function createGitWorktreeObserver(options) {
    const platform = options.platform ?? process.platform;
    const timeoutMs = options.timeoutMs ?? 3_000;
    const env = { GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
    const git = (dir, ...args) => run(options.git, ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-C", dir, ...args], timeoutMs, env);
    const status = (dir) => {
        const top = git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir");
        if (!top || top.status !== 0)
            return "unknown";
        const [toplevel, gitDir] = top.stdout.split("\n");
        if (!toplevel || !gitDir || directoryIdentity(toplevel) !== directoryIdentity(dir))
            return "unknown";
        for (const marker of ["index.lock", "MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"]) {
            if (existsSync(join(gitDir, marker)))
                return "unknown";
        }
        const out = git(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none");
        if (!out || out.status !== 0)
            return "unknown";
        return out.stdout.length ? "dirty" : "clean";
    };
    return {
        worktree(claim) {
            if (!TASK_RESOURCE_OBSERVER_PLATFORMS.includes(platform) || !isAbsolute(options.git))
                return "unknown";
            const states = claim.resources.flatMap(r => (r.kind === "directory" ? [status(r.path)] : []));
            if (!states.length || states.includes("unknown"))
                return "unknown";
            return states.includes("dirty") ? "dirty" : "clean";
        },
    };
}
/**
 * Busy when a visible process listens on or connects through a claimed port, or holds a claimed file open.
 * lsof sees only what the current account may inspect, so "nothing found" stays unknown.
 */
export function createOpenFileObserver(options) {
    const platform = options.platform ?? process.platform;
    const timeoutMs = options.timeoutMs ?? 3_000;
    const probe = (args) => {
        if (!TASK_RESOURCE_OBSERVER_PLATFORMS.includes(platform) || !isAbsolute(options.lsof))
            return "unknown";
        const out = run(options.lsof, ["-nP", "-w", "-t", ...args], timeoutMs);
        if (!out)
            return "unknown";
        return out.status === 0 && out.stdout.trim().length > 0 ? "busy" : "unknown";
    };
    return {
        resource(resource) {
            if (resource.kind === "port")
                return probe([`-i:${resource.port}`]);
            if (resource.kind === "databaseFile" || resource.kind === "environment")
                return probe(["--", resource.path]);
            return "unknown";
        },
    };
}
/**
 * Compose the ledger, inventory and probe. Refused outside the Node test runner, without the synthetic
 * acknowledgement or without a fence. Throws instead of returning a partially working adapter.
 */
export function assembleSyntheticTaskResourceClaims(options) {
    if (options?.assembly !== "synthetic-test" || typeof process.env.NODE_TEST_CONTEXT !== "string" || !options.fence) {
        throw new Error("task resource adapter is available only to synthetic tests");
    }
    const inventory = createTaskResourceInventory(options);
    const probe = createTaskResourceProbe({ inventory: inventory.inventory, fence: options.fence, observers: options.observers });
    const ledger = new TaskResourceClaims(options.ledgerPath, options.machineId, probe);
    return {
        ledger,
        resourceClaims: {
            ledger,
            resourcesFor: inventory.resourcesFor,
            conflicts(target) {
                let resources;
                try {
                    resources = inventory.workspaceResources(target.workspaceId);
                }
                catch {
                    resources = null;
                }
                return resources ? ledger.conflicts(resources) : { state: "unknown", reason: "inventory" };
            },
        },
        close: () => ledger.close(),
    };
}
