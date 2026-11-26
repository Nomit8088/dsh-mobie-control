import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { BridgeError, NAS_LIMITS, isNasPathSegment, isNasResourceId, } from "@dsh-mobile/protocol";
const PROBE_TIMEOUT_MS = 5_000;
const MAX_CONCURRENT_PROBES = 2;
const MAX_DIRECTORY_SCAN = NAS_LIMITS.entries * 4;
const MAX_CONCURRENT_REQUESTS = 8;
const SUPPORTED_HOST = process.platform === "linux" || process.platform === "darwin";
// Darwin fcntl.h: O_NOFOLLOW_ANY rejects symlinks in the entire path. Darwin
// rejects a combination of O_NOFOLLOW_ANY and O_NOFOLLOW with EINVAL.
const NO_SYMLINKS = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;
const READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | NO_SYMLINKS;
// Linux O_PATH obtains an identity handle without opening a socket/device for I/O.
const LINUX_PATH_FLAGS = 0x200000 | constants.O_NOFOLLOW;
export function parsePlatformNasRoots(value) {
    if (value === undefined)
        return new Map();
    const invalid = () => new TypeError("platformNasRoots must map NAS resource IDs to absolute share directories");
    if (typeof value !== "object" || value === null || Array.isArray(value)
        || ![null, Object.prototype].includes(Object.getPrototypeOf(value)))
        throw invalid();
    const entries = Object.entries(value);
    if (entries.length > NAS_LIMITS.resources)
        throw invalid();
    const result = new Map();
    for (const [resourceId, path] of entries) {
        if (!isNasResourceId(resourceId) || typeof path !== "string" || !isAbsolute(path) || /[\0\p{Cs}]/u.test(path)
            || path.split(process.platform === "win32" ? /[/\\]/ : "/").some(segment => segment === "." || segment === ".."))
            throw invalid();
        const directory = resolve(path);
        if (dirname(directory) === directory)
            throw invalid();
        result.set(resourceId, directory);
    }
    return result;
}
function sameObject(a, b) {
    return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}
function sameDirectory(a, b) {
    return b.isDirectory() && sameObject(a, b) && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}
function fileVersion(stats) {
    const { dev, ino, birthtimeNs, ctimeNs, mtimeNs, size } = stats;
    return createHash("sha256").update([dev, ino, birthtimeNs, ctimeNs, mtimeNs, size].join(":"), "ascii").digest("hex");
}
function isSafeFile(stats, dev) {
    return stats.isFile() && stats.ino > 0n && stats.dev === dev && stats.nlink === 1n;
}
async function disk(work) {
    try {
        return await work();
    }
    catch (error) {
        if (error instanceof BridgeError)
            throw error;
        throw new BridgeError("resource/not-found");
    }
}
async function close(handle) {
    await handle.close().catch(() => undefined);
}
async function linuxMountId(handle) {
    const info = await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8");
    const match = /^mnt_id:\s*(\d+)$/m.exec(info);
    if (!match)
        throw new BridgeError("resource/not-found");
    return match[1];
}
async function openDirectory(path, expected) {
    const handle = await open(path, READ_FLAGS | constants.O_DIRECTORY);
    try {
        const stats = await handle.stat({ bigint: true });
        // Linux procfs is descriptor-relative. Darwin volfs resolves the pinned
        // directory by filesystem and file ID on filesystems that support lookup.
        const anchor = process.platform === "darwin" ? `/.vol/${stats.dev}/${stats.ino}` : `/proc/self/fd/${handle.fd}`;
        const mountId = process.platform === "linux" ? await linuxMountId(handle) : undefined;
        if (!stats.isDirectory() || stats.ino <= 0n || (expected && (stats.dev !== expected.stats.dev || mountId !== expected.mountId))
            || !sameObject(stats, await stat(anchor, { bigint: true })))
            throw new BridgeError("resource/not-found");
        return { handle, stats, path: anchor, mountId };
    }
    catch (error) {
        await close(handle);
        throw error;
    }
}
async function descend(root, segments, confined) {
    let directory = root;
    try {
        for (const segment of segments) {
            const child = await openDirectory(join(directory.path, segment), confined ? root : undefined);
            await close(directory.handle);
            directory = child;
        }
        return directory;
    }
    catch (error) {
        await close(directory.handle);
        throw error;
    }
}
async function openConfiguredDirectory(path) {
    if (!SUPPORTED_HOST)
        throw new BridgeError("resource/not-found");
    if (process.platform === "darwin")
        return openDirectory(path);
    return descend(await openDirectory("/"), path.slice(1).split("/"), false);
}
async function confinedEntry(folder, path) {
    if (process.platform !== "linux")
        return lstat(path, { bigint: true });
    const handle = await open(path, LINUX_PATH_FLAGS);
    try {
        return await linuxMountId(handle) === folder.mountId ? await handle.stat({ bigint: true }) : null;
    }
    finally {
        await close(handle);
    }
}
async function openRegularFile(folder, path, before) {
    if (process.platform === "darwin")
        return open(`/.vol/${before.dev}/${before.ino}`, READ_FLAGS);
    const identity = await open(path, LINUX_PATH_FLAGS);
    try {
        const pinned = await identity.stat({ bigint: true });
        if (!isSafeFile(pinned, folder.stats.dev) || fileVersion(pinned) !== fileVersion(before) || await linuxMountId(identity) !== folder.mountId) {
            throw new BridgeError("file/conflict");
        }
        return await open(`/proc/self/fd/${identity.fd}`, constants.O_RDONLY | constants.O_NONBLOCK);
    }
    finally {
        await close(identity);
    }
}
async function verifyReadableDirectory(path) {
    const directory = await opendir(path, { bufferSize: 1 });
    try {
        await directory.read();
    }
    finally {
        await directory.close();
    }
}
export class PlatformNasFiles {
    roots;
    pinnedRoots = new Map();
    probing = new Set();
    activeRequests = 0;
    constructor(config) {
        this.roots = parsePlatformNasRoots(config);
    }
    get configured() { return SUPPORTED_HOST && this.roots.size > 0; }
    async run(work) {
        if (this.activeRequests >= MAX_CONCURRENT_REQUESTS)
            throw new BridgeError("transport/rate-limited");
        ++this.activeRequests;
        try {
            return await work();
        }
        finally {
            --this.activeRequests;
        }
    }
    async probeRoot(resourceId, path) {
        const root = await openConfiguredDirectory(path);
        try {
            const known = this.pinnedRoots.get(resourceId);
            if (known && (known.mountId !== root.mountId || !sameObject(known.stats, root.stats)))
                return false;
            await verifyReadableDirectory(root.path);
            this.pinnedRoots.set(resourceId, { stats: root.stats, mountId: root.mountId });
            return true;
        }
        finally {
            await close(root.handle);
        }
    }
    async report() {
        const resources = Array.from(this.roots.keys(), resourceId => ({ resourceId, readable: false }));
        const queued = resources.values();
        let expired = false;
        const check = async () => {
            while (!expired && this.probing.size < MAX_CONCURRENT_PROBES) {
                const next = queued.next();
                if (next.done)
                    return;
                const row = next.value;
                if (this.probing.has(row.resourceId))
                    continue;
                this.probing.add(row.resourceId);
                try {
                    const readable = await this.probeRoot(row.resourceId, this.roots.get(row.resourceId)).catch(() => false);
                    if (!expired)
                        row.readable = readable;
                }
                finally {
                    this.probing.delete(row.resourceId);
                }
            }
        };
        let timeout;
        try {
            await Promise.race([Promise.all([check(), check()]), new Promise(done => {
                    timeout = setTimeout(done, PROBE_TIMEOUT_MS);
                    timeout.unref();
                })]);
            return { resources };
        }
        finally {
            expired = true;
            clearTimeout(timeout);
        }
    }
    async openRoot(resourceId) {
        const path = this.roots.get(resourceId);
        const known = this.pinnedRoots.get(resourceId);
        if (path === undefined || known === undefined)
            throw new BridgeError("resource/not-found");
        const root = await openConfiguredDirectory(path);
        if (known.mountId === root.mountId && sameObject(known.stats, root.stats))
            return root;
        await close(root.handle);
        throw new BridgeError("resource/not-found");
    }
    async readable(resourceId) {
        try {
            const root = await this.openRoot(resourceId);
            try {
                await verifyReadableDirectory(root.path);
                return true;
            }
            finally {
                await close(root.handle);
            }
        }
        catch {
            return false;
        }
    }
    async openFolder(resourceId, path) {
        const root = await this.openRoot(resourceId);
        return descend(root, path, true);
    }
    async directory(target, assertCurrent, reauthorize, entryBudget) {
        return disk(async () => {
            assertCurrent();
            const folder = await this.openFolder(target.resourceId, target.path);
            try {
                const entries = [];
                let scanned = 0;
                let truncated = false;
                assertCurrent();
                const handle = await opendir(folder.path);
                try {
                    while (scanned < MAX_DIRECTORY_SCAN) {
                        assertCurrent();
                        const item = await handle.read();
                        if (!item)
                            break;
                        ++scanned;
                        // Node replaces invalid UTF-8 during directory enumeration. Skip
                        // ambiguous names rather than using the decoded spelling as a path.
                        if (!isNasPathSegment(item.name) || item.name.includes("\uFFFD"))
                            continue;
                        const stats = await confinedEntry(folder, join(folder.path, item.name));
                        if (!stats || stats.dev !== folder.stats.dev || stats.ino <= 0n)
                            continue;
                        const kind = stats.isDirectory() ? "directory" : isSafeFile(stats, folder.stats.dev) ? "file" : undefined;
                        if (!kind || (kind === "file" && stats.size > BigInt(Number.MAX_SAFE_INTEGER)))
                            continue;
                        const entry = { name: item.name, kind, size: kind === "file" ? Number(stats.size) : null };
                        entryBudget -= Buffer.byteLength(JSON.stringify(entry)) + 1;
                        if (entries.length >= NAS_LIMITS.entries || entryBudget < 0) {
                            truncated = true;
                            break;
                        }
                        entries.push(entry);
                    }
                }
                finally {
                    await handle.close();
                }
                await reauthorize();
                const current = await this.openFolder(target.resourceId, target.path);
                try {
                    if (!sameDirectory(folder.stats, current.stats))
                        throw new BridgeError("file/conflict");
                }
                finally {
                    await close(current.handle);
                }
                assertCurrent();
                entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
                return { entries, truncated: truncated || scanned === MAX_DIRECTORY_SCAN };
            }
            finally {
                await close(folder.handle);
            }
        });
    }
    async read(request, assertCurrent, reauthorize, base64Budget) {
        return disk(async () => {
            assertCurrent();
            const { resourceId, path, offset } = request;
            const parent = path.slice(0, -1);
            const name = path[path.length - 1];
            const folder = await this.openFolder(resourceId, parent);
            try {
                const source = join(folder.path, name);
                const before = await lstat(source, { bigint: true });
                if (!isSafeFile(before, folder.stats.dev))
                    throw new BridgeError("resource/not-found");
                const handle = await openRegularFile(folder, source, before);
                try {
                    const opened = await handle.stat({ bigint: true });
                    const version = fileVersion(opened);
                    if (!isSafeFile(opened, folder.stats.dev) || version !== fileVersion(before)
                        || (request.version !== undefined && request.version !== version))
                        throw new BridgeError("file/conflict");
                    if (opened.size > BigInt(NAS_LIMITS.fileBytes))
                        throw new BridgeError("file/too-large");
                    const size = Number(opened.size);
                    if (offset > size)
                        throw new BridgeError("protocol/args-invalid");
                    const length = Math.min(request.length, size - offset);
                    if (Math.ceil(length / 3) * 4 > base64Budget)
                        throw new BridgeError("transport/frame-too-large");
                    const bytes = Buffer.alloc(length);
                    let filled = 0;
                    while (filled < length) {
                        assertCurrent();
                        const { bytesRead } = await handle.read(bytes, filled, length - filled, offset + filled);
                        if (bytesRead === 0)
                            throw new BridgeError("file/conflict");
                        filled += bytesRead;
                    }
                    await reauthorize();
                    const current = await this.openFolder(resourceId, parent);
                    try {
                        const named = await confinedEntry(current, join(current.path, name));
                        const after = await handle.stat({ bigint: true });
                        if (!sameDirectory(folder.stats, current.stats) || !named || !isSafeFile(named, folder.stats.dev) || !isSafeFile(after, folder.stats.dev)
                            || fileVersion(named) !== version || fileVersion(after) !== version)
                            throw new BridgeError("file/conflict");
                    }
                    finally {
                        await close(current.handle);
                    }
                    assertCurrent();
                    return { bytesBase64: bytes.toString("base64"), offset, size, version };
                }
                finally {
                    await close(handle);
                }
            }
            finally {
                await close(folder.handle);
            }
        });
    }
}
