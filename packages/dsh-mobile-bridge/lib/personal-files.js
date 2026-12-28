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
import { constants, fstatSync, lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { BridgeError, DEFAULT_LIMITS, personalHash } from '@dsh-mobile/protocol';
import { deny } from "./personal-session.js";
export const FILE_METHODS = ['file/list', 'file/stat', 'file/read', 'file/read/abort'];
function conflict() { throw new BridgeError('file/conflict'); }
/** The remote version names one physical file at one declaration on one connection, never a process path. */
function pin(root, resolved, key, sessionId, target) {
    const { info, path, declaredPath } = resolved;
    const child = relative(root.path, path);
    if (resolved.inWorkspace !== true || resolved.workspaceRoot !== root.path || resolved.rootPath !== root.path
        || !child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child) || resolve(root.path, declaredPath) !== path
        || info?.type !== 'file' || typeof info.version !== 'string' || !info.version || typeof info.size !== 'number'
        || !Number.isSafeInteger(info.size) || info.size < 0 || info.size > DEFAULT_LIMITS.fileMaxBytes)
        deny();
    const bytes = info.size, name = basename(path);
    if (!name || name.trim() !== name || name.length > 255 || /[\\/:\p{Cc}\p{Cf}\p{Cs}]/u.test(name))
        deny();
    const stamp = (stat) => {
        root.check();
        try {
            const st = stat ?? lstatSync(path, { bigint: true });
            if (!st.isFile() || !st.ino || st.nlink !== 1n || st.size !== BigInt(bytes) || realpathSync.native(path) !== path)
                conflict();
            return [st.dev, st.ino, st.birthtimeNs, st.ctimeNs, st.mtimeNs].join(':');
        }
        catch {
            conflict();
        }
    };
    const original = stamp();
    const version = personalHash([key, sessionId, target.seq, target.index, path, bytes, info.version, original]);
    return { name, bytes, version, check(fd) {
            if (stamp() !== original || (fd !== undefined && stamp(fstatSync(fd, { bigint: true })) !== original))
                conflict();
        } };
}
export async function personalFile(files, scope, key, req, capture) {
    const { sessionId } = req.args;
    if (req.method === 'file/read/abort')
        return files.abort(scope, key, req.args);
    async function window(target, root, signal, read) {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            const check = () => { signal.throwIfAborted(); root.check(); };
            check();
            const entry = await files.declaredTarget(scope, { sessionId, target }, signal);
            check();
            const pinned = pin(root, entry, key, sessionId, target);
            const { version, name, bytes } = pinned;
            if (read && read.expectedVersion !== version)
                conflict();
            // RC1 reads by path. A temporarily swapped parent link can evade a before/after realpath check.
            const handle = __addDisposableResource(env_1, await open(entry.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)), true);
            pinned.check(handle.fd);
            const take = async (offset, length) => {
                check();
                pinned.check(handle.fd);
                const data = await files.readWindow(entry.target, { offset, length }, signal);
                check();
                if (data.length !== Math.min(length, bytes - offset))
                    conflict();
                pinned.check(handle.fd);
                const expected = Buffer.alloc(data.length);
                const { bytesRead } = await handle.read(expected, 0, expected.length, offset);
                check();
                pinned.check(handle.fd);
                if (bytesRead !== expected.length || !expected.equals(data))
                    conflict();
                return expected;
            };
            const sample = bytes ? await take(0, Math.min(bytes, 4096)) : new Uint8Array();
            const kind = sample.includes(0) ? 'binary' : 'text';
            const previewable = kind === 'text' && bytes <= DEFAULT_LIMITS.filePreviewMaxBytes;
            let value;
            if (read) {
                if (read.purpose === 'preview' && !previewable)
                    deny();
                const { offset, length } = read;
                if (offset === undefined || length === undefined || offset > bytes)
                    throw new BridgeError('protocol/args-invalid');
                const data = offset + length <= sample.length ? sample.subarray(offset, offset + length) : await take(offset, length);
                value = { offset, length: data.length, data: Buffer.from(data).toString('base64'), version, bytes,
                    eof: offset + data.length === bytes, kind };
            }
            const after = await files.declaredTarget(scope, { sessionId, target }, signal);
            check();
            if (pin(root, after, key, sessionId, target).version !== version)
                conflict();
            pinned.check();
            return { meta: { name, bytes, kind, previewable, inWorkspace: true, version }, value, check: pinned.check };
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            const result_1 = __disposeResources(env_1);
            if (result_1)
                await result_1;
        }
    }
    if (req.method === 'file/list') {
        const root = await capture();
        const page = await files.declaredTargets(scope, { sessionId, maxItems: DEFAULT_LIMITS.fileListMaxItems });
        const items = [], checks = [];
        for (const { seq, index, resolved } of page.items) {
            root.check();
            if (!resolved?.inWorkspace)
                continue;
            const target = { seq, index };
            try {
                const entry = await files.withReadSlot(scope, key, { sessionId, target }, signal => window(target, root, signal));
                items.push({ ...target, ...entry.meta });
                checks.push(entry.check);
            }
            catch {
                root.check();
            } // Missing and inaccessible declarations disclose neither names nor counts.
        }
        for (const check of checks)
            check();
        root.check();
        return { sessionId, items, truncated: page.truncated };
    }
    const { target } = req.args;
    const result = await files.withReadSlot(scope, key, { sessionId, target }, async (signal) => {
        const root = await capture();
        return window(target, root, signal, req.method === 'file/read' ? req.args : undefined);
    });
    result.check();
    return req.method === 'file/read' ? result.value : result.meta;
}
