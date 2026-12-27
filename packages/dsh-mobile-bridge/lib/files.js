/**
 * Deliverable file reads (protocol §5.11): resolves `deliverables/presented`
 * coordinates `{sessionId, seq, index}` against the session's durable log and
 * serves bounded byte windows through the Host `fs` service.
 *
 * Design constraints (docs/shared/protocol.md §5.11):
 *  - State-free: the host keeps no download sessions; reconnects resume by
 *    re-sending `(offset, length)`. `file/read/abort` is therefore a
 *    cooperative no-op that only aborts reads still in flight.
 *  - Declaration-is-capability: a file is readable iff this session's durable
 *    log carries a `deliverables/presented` declaration for it. The phone
 *    never supplies a path, so path injection cannot occur. `inWorkspace` is
 *    reported (not enforced) so the phone can warn on out-of-workspace
 *    deliverables — the amplification of shipping host bytes across the wire
 *    is a different exposure class from the Web's local open.
 *  - Refuse, never truncate: an over-limit `length` or whole file fails with
 *    `file/too-large`; a clipped window would read as a complete one.
 *  - `maxInFlight` is defined but enforced nowhere in the transport, so this
 *    service keeps its own per-connection window cap.
 */
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { BridgeError, DEFAULT_LIMITS, } from "@dsh-mobile/protocol";
/** Mirrors `dsh-fs-local`'s binary heuristic: a NUL in the leading sample ⇒ binary. */
const BINARY_SAMPLE_BYTES = 4096;
/** Bounds the backwards scan behind `file/list` so one call cannot walk forever. */
const MAX_LIST_PAGES = 10;
const LIST_PAGE_MESSAGES = 200;
/** FIFO semaphore keyed by connection id; the window cap is a resource guard, not a security invariant. */
class WindowSemaphore {
    counts = new Map();
    waiters = new Map();
    max;
    constructor(max) {
        this.max = max;
    }
    async run(key, fn) {
        while ((this.counts.get(key) ?? 0) >= this.max) {
            const queue = this.waiters.get(key) ?? [];
            this.waiters.set(key, queue);
            await new Promise((resolve, reject) => {
                queue.push({ resolve, reject });
            });
        }
        this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
        try {
            return await fn();
        }
        finally {
            const next = (this.counts.get(key) ?? 1) - 1;
            if (next <= 0)
                this.counts.delete(key);
            else
                this.counts.set(key, next);
            this.waiters.get(key)?.shift()?.resolve();
        }
    }
    /**
     * Drop waiter state for a gone connection. Queued reads are rejected instead
     * of parked forever: nothing will ever free a slot for a socket that is gone,
     * so leaving them pending would leak one read promise per queued call.
     */
    forget(key) {
        const queue = this.waiters.get(key);
        this.waiters.delete(key);
        for (const waiter of queue ?? [])
            waiter.reject(new BridgeError("file/unavailable", "connection closed while queued"));
    }
}
/** Same validation shape as the official Web client (client.js isPresentedData/isPresentedFile). */
function isPresentedFile(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const { path, description } = value;
    return typeof path === "string" && path.trim().length > 0 && (description === undefined || typeof description === "string");
}
function isPresentedData(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const { turn, callId, files } = value;
    return typeof turn === "number" && Number.isSafeInteger(turn) && turn >= 1 && typeof callId === "string" && callId.length > 0 && Array.isArray(files);
}
/** Trailing path segment; the host may be Windows, so both separators count. */
export function basenameOf(path) {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return cut === -1 ? path : path.slice(cut + 1);
}
export class FileService {
    available;
    fs;
    sessions;
    workspaceRootOf;
    limits;
    log;
    realpathFn;
    windows;
    /** Each queued or running read owns a distinct abort handle, even for the same coordinates. */
    activeReads = new Set();
    constructor(options) {
        this.fs = options.fs;
        this.sessions = options.sessions;
        this.workspaceRootOf = options.workspaceRoot ?? (async () => undefined);
        this.limits = {
            chunkBytes: options.limits?.chunkBytes ?? DEFAULT_LIMITS.fileReadChunkBytes,
            maxBytes: options.limits?.maxBytes ?? DEFAULT_LIMITS.fileMaxBytes,
            previewMaxBytes: options.limits?.previewMaxBytes ?? DEFAULT_LIMITS.filePreviewMaxBytes,
            maxInFlight: options.limits?.maxInFlight ?? DEFAULT_LIMITS.fileReadMaxInFlight,
            listMaxItems: options.limits?.listMaxItems ?? DEFAULT_LIMITS.fileListMaxItems,
        };
        this.log = options.log;
        this.realpathFn = options.realpath ?? ((path) => realpath(path));
        this.available = true;
        this.windows = new WindowSemaphore(this.limits.maxInFlight);
    }
    async list(scope, args) {
        assertFileScope(scope);
        const sessionId = args.sessionId;
        const check = () => scope.authorize?.(sessionId);
        check();
        const maxItems = clampInt(args.maxItems ?? this.limits.listMaxItems, 1, this.limits.listMaxItems, "maxItems");
        const workspaceRoot = await this.workspaceRootOf(sessionId);
        check();
        const { byPath, truncated } = await this.scanDeclarations(sessionId, maxItems, args.turnWindow, check);
        const items = [];
        for (const declaration of byPath.values()) {
            const item = await this.itemFor(scope, sessionId, declaration);
            check();
            items.push(item);
        }
        return { sessionId, ...(workspaceRoot === undefined ? {} : { workspaceRoot }), items, truncated };
    }
    /**
     * Newest declarations (one per path) resolved against ONE workspace-root lookup, without kind sampling.
     * For callers that classify files themselves (task export). Host failures leave `resolved` undefined;
     * authority failures from `scope.authorize` still throw.
     */
    async declaredTargets(scope, args) {
        assertFileScope(scope);
        const sessionId = args.sessionId;
        const check = () => scope.authorize?.(sessionId);
        check();
        const maxItems = clampInt(args.maxItems, 1, this.limits.listMaxItems, "maxItems");
        const workspaceRoot = await this.workspaceRootOf(sessionId);
        check();
        const { byPath, truncated } = await this.scanDeclarations(sessionId, maxItems, undefined, check);
        const rootTarget = await this.rootTargetOf(workspaceRoot);
        check();
        const items = [];
        for (const declaration of byPath.values()) {
            let resolved;
            try {
                resolved = await this.resolveWithRoot(declaration.path, workspaceRoot, rootTarget, check);
            }
            catch {
                check();
            }
            check();
            items.push({ seq: declaration.seq, index: declaration.index, declaredPath: declaration.path, ...(resolved ? { resolved } : {}) });
        }
        return {
            ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
            ...(rootTarget === undefined ? {} : { rootPath: this.fs.processPath(rootTarget) }),
            items,
            truncated,
        };
    }
    /**
     * Resolve one persisted declaration once: target, host display path, workspace root, containment and stat.
     * A missing declaration throws `file/not-found`; a missing file returns without `info`.
     */
    async declaredTarget(scope, args, signal) {
        assertFileScope(scope);
        const check = () => {
            signal?.throwIfAborted();
            scope.authorize?.(args.sessionId);
        };
        check();
        const declaration = await this.declarationAt(args.sessionId, args.target);
        check();
        const workspaceRoot = await this.workspaceRootOf(args.sessionId);
        check();
        const rootTarget = await this.rootTargetOf(workspaceRoot, signal);
        check();
        return { ...(await this.resolveWithRoot(declaration.path, workspaceRoot, rootTarget, check, signal)), declaredPath: declaration.path };
    }
    /** Raw host window for a target obtained from {@link declaredTarget}; callers pin the version themselves. */
    readWindow(target, range, signal) {
        return this.fs.readByteRange(target, range, signal);
    }
    /** Fresh host stat for a target obtained from {@link declaredTarget}. */
    statTarget(target, signal) {
        return this.fs.stat(target, signal);
    }
    /** Host display path (process path) of a resolved target. */
    processPathOf(target) {
        return this.fs.processPath(target);
    }
    /** Canonical host path (symlinks resolved); throws when the path does not exist. */
    realpathOf(path) {
        return this.realpathFn(path);
    }
    async scanDeclarations(sessionId, maxItems, turnWindow, check) {
        const byPath = new Map();
        let truncated = false;
        let beforeSeq;
        let throughSeq;
        scan: for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
            const value = await this.sessions.page({ sessionId, throughSeq, beforeSeq, maxMessages: LIST_PAGE_MESSAGES });
            throughSeq ??= value.cursor;
            check();
            truncated = value.hasMore;
            const oldest = value.records[0]?.event.seq;
            if (oldest === undefined)
                break;
            const newest = value.records[value.records.length - 1].event.seq;
            if (!Number.isSafeInteger(oldest) || oldest < 0 || (beforeSeq !== undefined && (oldest >= beforeSeq || newest >= beforeSeq))) {
                truncated = true;
                break;
            }
            // Host pages are chronological. Read newest first so each path uses its latest coordinates.
            for (let index = value.records.length - 1; index >= 0; index -= 1) {
                const { event } = value.records[index];
                if (event.type !== "deliverables/presented" || !isPresentedData(event.data))
                    continue;
                const { turn, callId, files } = event.data;
                if (turnWindow !== undefined && turn < turnWindow)
                    continue;
                for (const [fileIndex, file] of files.entries()) {
                    if (!isPresentedFile(file) || byPath.has(file.path))
                        continue;
                    // The limit only makes a complete scan partial if it omits another path.
                    if (byPath.size === maxItems) {
                        truncated = true;
                        break scan;
                    }
                    byPath.set(file.path, { path: file.path, description: file.description, turn, callId, index: fileIndex, seq: event.seq });
                }
            }
            if (!value.hasMore)
                break;
            beforeSeq = oldest;
        }
        return { byPath, truncated };
    }
    async rootTargetOf(workspaceRoot, signal) {
        if (workspaceRoot === undefined)
            return undefined;
        try {
            return await this.fs.resolve(workspaceRoot, { signal });
        }
        catch {
            return undefined;
        }
    }
    async resolvePath(path, cwd, signal) {
        // Without the owning session's cwd, fs-local would resolve legacy relative paths against the host cwd.
        if (!cwd?.trim() && !isAbsolute(path))
            throw new BridgeError("file/not-found");
        const entry = await this.fs.lstat?.(path, { cwd }, signal);
        if (entry && entry.type !== 'file')
            throw new BridgeError('file/not-regular-file');
        const target = await this.fs.resolve(path, { cwd, signal });
        // RC1 present stores the resolved process path. A replacement link cannot name another deliverable.
        if (this.fs.lstat && this.fs.processPath(target) !== resolve(cwd ?? '', path))
            throw new BridgeError('file/conflict');
        return target;
    }
    async resolveWithRoot(declaredPath, workspaceRoot, rootTarget, check, signal) {
        const target = await this.resolvePath(declaredPath, workspaceRoot, signal);
        check();
        const path = this.fs.processPath(target);
        const inWorkspace = rootTarget === undefined ? undefined : this.fs.contains(rootTarget, target);
        const info = await this.fs.stat(target, signal);
        check();
        return {
            target,
            path,
            ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
            ...(rootTarget === undefined ? {} : { rootPath: this.fs.processPath(rootTarget) }),
            ...(inWorkspace === undefined ? {} : { inWorkspace }),
            ...(info === undefined ? {} : { info }),
        };
    }
    async stat(scope, args) {
        assertFileScope(scope);
        const check = () => scope.authorize?.(args.sessionId);
        check();
        const declaration = await this.declarationAt(args.sessionId, args.target);
        check();
        const resolved = await this.resolveDeclared(args.sessionId, declaration.path, check);
        check();
        const info = await this.fs.stat(resolved.target, undefined);
        check();
        if (info === undefined)
            throw new BridgeError("file/not-found", undefined, { seq: args.target.seq, index: args.target.index });
        if (info.type !== "file")
            throw new BridgeError("file/not-regular-file", undefined, { kind: info.type });
        if (!versionString(info.version) || !Number.isSafeInteger(info.size) || info.size < 0)
            throw new BridgeError('file/unavailable');
        const kind = await this.detectKind(resolved.target, info);
        check();
        await resolved.recheck();
        const after = await this.fs.stat(resolved.target);
        check();
        if (after?.type !== 'file' || after.version !== info.version || after.size !== info.size)
            throw new BridgeError('file/conflict');
        const version = versionString(info.version);
        const bytes = info.size;
        return {
            path: resolved.displayPath,
            name: basenameOf(resolved.displayPath),
            ...(bytes === undefined ? {} : { bytes }),
            ...(version === undefined ? {} : { version }),
            ...(args.expectedVersion !== undefined && version !== undefined ? { modified: args.expectedVersion !== version } : {}),
            previewable: kind === "text" && (bytes ?? 0) <= this.limits.previewMaxBytes,
            kind,
            ...(resolved.inWorkspace === undefined ? {} : { inWorkspace: resolved.inWorkspace }),
            ...(bytes === undefined ? {} : { eof: true }),
        };
    }
    async read(scope, connectionKey, args) {
        assertFileScope(scope);
        scope.authorize?.(args.sessionId);
        const offset = args.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0)
            throw new BridgeError("protocol/args-invalid", "offset must be a non-negative integer");
        const length = args.length ?? this.limits.chunkBytes;
        if (!Number.isSafeInteger(length) || length <= 0)
            throw new BridgeError("protocol/args-invalid", "length must be a positive integer");
        if (length > this.limits.chunkBytes) {
            // Refuse, never shorten: a silently clipped window reads as the whole file.
            throw new BridgeError("file/too-large", "length exceeds fileReadChunkBytes", { limit: this.limits.chunkBytes });
        }
        if (!Number.isSafeInteger(offset + length))
            throw new BridgeError("protocol/args-invalid", "offset + length must be a safe integer");
        const purpose = args.purpose ?? "download";
        const controller = new AbortController();
        const operation = { connectionKey, sessionId: args.sessionId, target: args.target, controller, guarded: scope.authorize !== undefined };
        const check = () => {
            if (controller.signal.aborted)
                throw new BridgeError("file/cancelled");
            scope.authorize?.(args.sessionId);
        };
        this.activeReads.add(operation);
        try {
            // The whole read — resolve, stat, kind sampling and the window — runs
            // under the per-connection cap: sampling is disk I/O just like the
            // window, and an unguarded detectKind would bypass the budget.
            const value = await this.windows.run(connectionKey, async () => {
                check();
                const declaration = await this.declarationAt(args.sessionId, args.target);
                check();
                const resolved = await this.resolveDeclared(args.sessionId, declaration.path, check, controller.signal);
                check();
                if (scope.requireWorkspace && resolved.inWorkspace !== true)
                    throw new BridgeError('permission/denied');
                const info = await this.fs.stat(resolved.target, controller.signal);
                check();
                if (info === undefined)
                    throw new BridgeError("file/not-found", undefined, { seq: args.target.seq, index: args.target.index });
                if (info.type !== "file")
                    throw new BridgeError("file/not-regular-file", undefined, { kind: info.type });
                if (!versionString(info.version) || !Number.isSafeInteger(info.size) || info.size < 0)
                    throw new BridgeError('file/unavailable');
                if (info.size > this.limits.maxBytes) {
                    throw new BridgeError("file/too-large", "file exceeds fileMaxBytes", { limit: this.limits.maxBytes });
                }
                const version = versionString(info.version);
                if (args.expectedVersion !== undefined && version !== undefined && args.expectedVersion !== version) {
                    throw new BridgeError("file/conflict", undefined, version === undefined ? {} : { version });
                }
                const kind = await this.detectKind(resolved.target, info, controller.signal);
                check();
                if (purpose === "preview" && kind === "binary") {
                    throw new BridgeError("file/binary-unsupported", undefined, {});
                }
                const window = await this.fs.readByteRange(resolved.target, { offset, length }, controller.signal);
                check();
                await resolved.recheck();
                const after = await this.fs.stat(resolved.target, controller.signal);
                check();
                if (after?.type !== "file" || versionString(after.version) !== version || after.size !== info.size
                    || window.length !== Math.min(length, Math.max(0, info.size - offset))) {
                    throw new BridgeError("file/conflict");
                }
                const data = Buffer.from(window.buffer, window.byteOffset, window.byteLength).toString("base64");
                this.log?.("info", "file/read served seq=" + args.target.seq + " index=" + args.target.index + " offset=" + offset + " bytes=" + window.length + " purpose=" + purpose + (resolved.inWorkspace === false ? " outOfWorkspace" : ""));
                return {
                    path: resolved.displayPath,
                    offset,
                    data,
                    length: window.length,
                    ...(version === undefined ? {} : { version }),
                    ...(info.size === undefined ? {} : { bytes: info.size }),
                    eof: info.size === undefined ? window.length < length : offset + window.length >= info.size,
                    kind,
                };
            });
            check();
            return value;
        }
        catch (error) {
            check();
            throw error;
        }
        finally {
            this.activeReads.delete(operation);
        }
    }
    /** Cooperative, idempotent no-op: aborts only reads still in flight for these coordinates. */
    abort(scope, connectionKey, args) {
        scope.authorize?.(args.sessionId);
        for (const read of this.activeReads) {
            if (read.connectionKey === connectionKey && read.sessionId === args.sessionId && read.target.seq === args.target.seq && read.target.index === args.target.index)
                read.controller.abort();
        }
        return {};
    }
    /**
     * Run a caller-driven read under the same per-connection window cap and abort tracking as {@link read}:
     * the signal aborts when the connection is released or the session retired.
     */
    async withReadSlot(scope, connectionKey, args, fn) {
        assertFileScope(scope);
        scope.authorize?.(args.sessionId);
        const controller = new AbortController();
        const operation = { connectionKey, sessionId: args.sessionId, target: args.target, controller, guarded: scope.authorize !== undefined };
        this.activeReads.add(operation);
        try {
            return await this.windows.run(connectionKey, () => {
                if (controller.signal.aborted)
                    throw new BridgeError("file/cancelled");
                return fn(controller.signal);
            });
        }
        finally {
            this.activeReads.delete(operation);
        }
    }
    /** Resolve only a persisted declaration; preview extensions reuse the same authority. */
    async locate(scope, args, signal) {
        assertFileScope(scope);
        const check = () => {
            signal?.throwIfAborted();
            scope.authorize?.(args.sessionId);
        };
        check();
        const declaration = await this.declarationAt(args.sessionId, args.target);
        check();
        const resolved = await this.resolveDeclared(args.sessionId, declaration.path, check, signal);
        check();
        if (scope.requireWorkspace && resolved.inWorkspace !== true)
            throw new BridgeError('permission/denied');
        const info = await this.fs.stat(resolved.target, signal);
        check();
        if (!info)
            throw new BridgeError("file/not-found");
        if (info.type !== "file")
            throw new BridgeError("file/not-regular-file");
        const version = versionString(info.version);
        if (!version || !Number.isSafeInteger(info.size) || (info.size ?? -1) < 0)
            throw new BridgeError("file/unavailable", "preview requires a version and known file size");
        return { target: resolved.target, path: resolved.displayPath, version, bytes: info.size };
    }
    /** Drop per-connection resource state when a socket goes away. */
    releaseConnection(connectionKey) {
        this.windows.forget(connectionKey);
        for (const read of this.activeReads)
            if (read.connectionKey === connectionKey && read.guarded)
                read.controller.abort();
    }
    retireSession(connectionKey, sessionId) {
        for (const read of this.activeReads)
            if (read.connectionKey === connectionKey && read.sessionId === sessionId)
                read.controller.abort();
    }
    async declarationAt(sessionId, target) {
        if (!Number.isSafeInteger(target.seq) || target.seq < 0)
            throw new BridgeError("protocol/args-invalid", "target.seq must be a non-negative integer");
        if (!Number.isSafeInteger(target.index) || target.index < 0)
            throw new BridgeError("protocol/args-invalid", "target.index must be a non-negative integer");
        const page = await this.sessions.page({ sessionId, throughSeq: target.seq, beforeSeq: target.seq + 1, maxMessages: 1 });
        const record = page.records.find((candidate) => candidate.event.seq === target.seq && candidate.event.type === "deliverables/presented");
        if (record === undefined)
            throw new BridgeError("file/not-found", undefined, { seq: target.seq, index: target.index });
        const data = record.event.data;
        if (!isPresentedData(data))
            throw new BridgeError("file/not-found", undefined, { seq: target.seq, index: target.index });
        const file = data.files[target.index];
        if (!isPresentedFile(file))
            throw new BridgeError("file/not-found", undefined, { seq: target.seq, index: target.index });
        return {
            path: file.path,
            ...(file.description === undefined ? {} : { description: file.description }),
            turn: data.turn,
            callId: data.callId,
            index: target.index,
            seq: target.seq,
        };
    }
    async resolveDeclared(sessionId, declaredPath, check, signal) {
        const workspaceRoot = await this.workspaceRootOf(sessionId);
        check();
        const target = await this.resolvePath(declaredPath, workspaceRoot, signal);
        check();
        const displayPath = this.fs.processPath(target);
        let inWorkspace;
        if (workspaceRoot !== undefined) {
            try {
                const rootTarget = await this.fs.resolve(workspaceRoot, { signal });
                inWorkspace = this.fs.contains(rootTarget, target);
            }
            catch {
                inWorkspace = undefined;
            }
        }
        check();
        const recheck = async () => {
            // Stat on a pinned FsTarget alone misses a link substituted at the original declaration.
            if (this.fs.lstat) {
                const current = await this.resolvePath(declaredPath, workspaceRoot, signal);
                check();
                if (this.fs.processPath(current) !== displayPath)
                    throw new BridgeError('file/conflict');
            }
        };
        return { target, displayPath, inWorkspace, recheck };
    }
    async detectKind(target, info, signal) {
        const sampleLength = info.size === undefined ? BINARY_SAMPLE_BYTES : Math.min(BINARY_SAMPLE_BYTES, info.size);
        if (sampleLength <= 0)
            return "text";
        const sample = await this.fs.readByteRange(target, { offset: 0, length: sampleLength }, signal);
        return sample.includes(0) ? "binary" : "text";
    }
    async itemFor(scope, sessionId, declaration) {
        const base = {
            seq: declaration.seq,
            turn: declaration.turn,
            callId: declaration.callId,
            index: declaration.index,
            path: declaration.path,
            name: basenameOf(declaration.path),
            ...(declaration.description === undefined ? {} : { description: declaration.description }),
            previewable: false,
            kind: "unknown",
            inWorkspace: false,
        };
        try {
            const stat = await this.stat(scope, { sessionId, target: { seq: declaration.seq, index: declaration.index } });
            return {
                ...base,
                path: stat.path,
                name: stat.name,
                previewable: stat.previewable,
                kind: stat.kind,
                ...(stat.bytes === undefined ? {} : { bytes: stat.bytes }),
                ...(stat.inWorkspace === undefined ? {} : { inWorkspace: stat.inWorkspace }),
            };
        }
        catch {
            scope.authorize?.(sessionId);
            // Keep the row (the phone may already render its card) but mark it absent.
            return { ...base, absent: true };
        }
    }
}
function assertFileScope(scope) {
    if (scope.deviceId.length === 0 || scope.bindingId.length === 0)
        throw new BridgeError("protocol/not-authenticated");
}
function clampInt(value, min, max, field) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new BridgeError("protocol/args-invalid", field + " must be an integer in [" + min + ", " + max + "]");
    }
    return value;
}
function versionString(version) {
    return typeof version === "string" ? version : undefined;
}
/** Exposed for tests: page through records collecting presented declarations. */
export function presentedRecordsOf(records) {
    return records.filter((record) => record.event.type === "deliverables/presented");
}
