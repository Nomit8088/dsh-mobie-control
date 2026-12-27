var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { BridgeError } from "@dsh-mobile/protocol";
import { sha256Hex } from "./platform-http.js";
/** A stored environment resource is already a physical directory. Never follow a replacement link. */
export function directoryIdentity(path) {
    if (!isAbsolute(path) || (process.platform === "win32" && !/^[A-Za-z]:\\/.test(path)))
        return undefined;
    try {
        const stat = lstatSync(path, { bigint: true });
        if (!stat.isDirectory() || !stat.ino || realpathSync.native(path) !== path)
            return undefined;
        return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    }
    catch {
        return undefined;
    }
}
function physicalDirectory(path, workspaceId, environmentId, updatedAt) {
    const stamp = directoryIdentity(path);
    if (!stamp)
        return undefined;
    const identity = sha256Hex(JSON.stringify([workspaceId, environmentId, updatedAt, "local", path, stamp]));
    return { workspaceId, environmentId, hostId: "local", path, identity };
}
/** The default environment determines the start of a new Session, never the location of an existing one. */
export function localWorkspaceEnvironment(registry, workspaceId) {
    try {
        const workspace = registry?.get(workspaceId);
        if (!registry || !workspaceId || workspace?.id !== workspaceId)
            return undefined;
        const id = workspace.defaultEnvironmentId;
        const environment = registry.environments.get(id);
        if (!id || environment?.id !== id || !Array.isArray(environment.resources) || environment.resources.length !== 1)
            return undefined;
        const [root] = environment.resources;
        if (root?.kind !== "dir" || "host" in root || "hostId" in root || root.path !== registry.environments.mainDirectory(id))
            return undefined;
        return physicalDirectory(root.path, workspaceId, id, environment.updatedAt);
    }
    catch {
        return undefined;
    }
}
function sessions(host) {
    return host.get("sessions");
}
/** The registry can shrink mid-turn while the running Agent still holds its old grants. */
function singleRoot(host, path, session) {
    const sandbox = host.get("sandboxPolicy");
    const policy = sandbox.resolve(session ? { session } : {});
    const extra = policy.additionalWritableRoots;
    return (extra === undefined || (Array.isArray(extra) && extra.length === 0))
        && (!session || (policy.sessionId === session.id && policy.workspaceRoot === path));
}
function state(data, cursor, key) {
    const entry = data.getState(key);
    if (entry?.meta.registered !== true || entry.meta.error !== false || entry.meta.seq !== cursor)
        return undefined;
    return entry.value;
}
function localOnly(allowed) {
    return Array.isArray(allowed) && allowed.length === 1 && allowed[0]?.kind === "local";
}
/** resolveBySession returns its first match. An inconsistent second account cannot authorize a write. */
function ownerOf(registry, sessionId) {
    const owner = registry.resolveBySession(sessionId);
    if (owner !== undefined && !owner.id)
        throw new BridgeError("permission/denied");
    for (const workspace of registry.list()) {
        if (workspace.id !== owner?.id && workspace.sessionIds.includes(sessionId))
            throw new BridgeError("permission/denied");
    }
    return owner;
}
/** Host-only projections have no wire value. Read their registered state at the same cut as the directory. */
export function localSessionEnvironment(registry, sessionId, source, host) {
    return readSessionEnvironment(registry, sessionId, source, host);
}
function readSessionEnvironment(registry, sessionId, source, host, parent) {
    try {
        if (!host || !registry || !sessionId)
            return undefined;
        const subject = source;
        const { header } = subject;
        if (header.id !== sessionId || !header.cwd)
            return undefined;
        if (parent) {
            if (header.origin !== "subagent" || header.parentSession !== parent.id || header.cwd !== parent.environment.path)
                return undefined;
        }
        else if (header.origin === "subagent")
            return undefined;
        let live;
        let cursor;
        let data;
        if ("source" in subject) {
            live = sessions(host).get(sessionId);
            if (subject.source !== (live ? "live" : "prepared"))
                return undefined;
            cursor = subject.cursor;
            data = subject.data;
            if (live && (live.readonlyView() !== data || live.seq - 1 !== cursor || live.id !== sessionId))
                return undefined;
        }
        else {
            if (subject.id !== sessionId || sessions(host).get(sessionId) !== subject)
                return undefined;
            live = subject;
            cursor = subject.seq - 1;
            data = subject.readonlyView();
        }
        if (!Number.isSafeInteger(cursor) || cursor < -1 || state(data, cursor, "workingDirectory") !== header.cwd
            || state(data, cursor, "workingDirectoryHost") !== null || !singleRoot(host, header.cwd, live))
            return undefined;
        // With exec-host-policy installed, even a local selection can allow calls on a second machine.
        const execPolicy = host.get("execHostPolicy");
        if (execPolicy || data.getState("execHostPolicy") !== undefined) {
            const selection = state(data, cursor, "execHostPolicy");
            if (!selection || (selection.allowed !== null && !localOnly(selection.allowed)))
                return undefined;
            if (live && execPolicy && (execPolicy.currentHost(live).kind !== "local" || !localOnly(execPolicy.allowedHosts(live))))
                return undefined;
        }
        const owner = ownerOf(registry, sessionId);
        const followed = state(data, cursor, "environment");
        if (followed === undefined)
            return undefined;
        // Before environment/change RC1 adopts the owner's default or inherits the live creator's environment.
        const workspaceId = owner?.id ?? parent?.environment.workspaceId;
        if (!workspaceId)
            return followed === null ? physicalDirectory(header.cwd) : undefined;
        const result = localWorkspaceEnvironment(registry, workspaceId);
        if (!result || result.path !== header.cwd || (owner && result.environmentId !== owner.defaultEnvironmentId))
            return undefined;
        if (followed !== null && followed.id !== result.environmentId)
            return undefined;
        return result;
    }
    catch {
        return undefined;
    }
}
// A synchronous publication check can only reuse a cold cut that this service actually captured.
const captures = new WeakMap();
export async function captureSessionEnvironment(registry, sessionId, host) {
    return capture(registry, sessionId, host);
}
async function capture(registry, sessionId, host, parent) {
    if (!host || !registry)
        throw new BridgeError("permission/denied");
    try {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            const query = host.get("sessionQuery");
            const signal = AbortSignal.timeout(5000);
            const observation = __addDisposableResource(env_1, await query.observeSession(sessionId, { signal, projectionMode: "none" }), false);
            signal.throwIfAborted();
            const result = readSessionEnvironment(registry, sessionId, observation, host, parent);
            if (result && (!parent || result.identity === parent.environment.identity)) {
                const holder = observation.source === "live" ? new WeakRef(sessions(host).get(sessionId)) : undefined;
                captures.set(result, { host, sessionId, holder, execPolicy: host.get("execHostPolicy") !== undefined, parent });
                return result;
            }
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            __disposeResources(env_1);
        }
    }
    catch { /* A missing, stale or unreadable scope grants nothing. */ }
    throw new BridgeError("permission/denied");
}
/** Recheck the final synchronous gate. Reacquire cold observations across asynchronous work. */
export function environmentCurrent(registry, sessionId, expected, host) {
    try {
        const prior = captures.get(expected);
        if (!host || !registry || prior?.sessionId !== sessionId || prior.host !== host)
            return false;
        const live = sessions(host).get(sessionId);
        if (prior.holder && (!live || prior.holder.deref() !== live))
            return false;
        if (live) {
            prior.holder ??= new WeakRef(live);
            return readSessionEnvironment(registry, sessionId, live, host, prior.parent)?.identity === expected.identity;
        }
        if (prior.execPolicy !== (host.get("execHostPolicy") !== undefined) || !singleRoot(host, expected.path))
            return false;
        const workspaceId = ownerOf(registry, sessionId)?.id ?? prior.parent?.environment.workspaceId;
        const current = workspaceId ? localWorkspaceEnvironment(registry, workspaceId) : physicalDirectory(expected.path);
        return current?.identity === expected.identity;
    }
    catch {
        return false;
    }
}
/** Only for a chain already authorized by the subagent catalog, from the root's child to the recipient. */
export async function captureSubagentEnvironment(host, rootId, children) {
    if (!children.length || new Set([rootId, ...children]).size !== children.length + 1)
        throw new BridgeError("permission/denied");
    const registry = host.get("workspaceRegistry");
    const chain = [];
    for (const id of [rootId, ...children]) {
        chain.push({ id, environment: await capture(registry, id, host, chain.at(-1)) });
    }
    return () => chain.every(({ id, environment }) => environmentCurrent(registry, id, environment, host));
}
