import { randomUUID } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { link, lstat, mkdir, open, rm, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isSkillDigest, isSkillResourceId } from '@dsh-mobile/protocol';
import { MAX_BUNDLE_BYTES, verifySkillBundle } from "./skill-bundle.js";
import { PlatformHttpError, requirePlatform, sha256 } from "./platform-common.js";
async function directory(path) {
    try {
        await mkdir(path, { mode: 0o700 });
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            throw error;
    }
    requirePlatform((await lstat(path)).isDirectory(), 'authority/unavailable');
    return path;
}
async function read(path, size, digest, strict = false) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        requirePlatform(stat.isFile() && stat.size === size);
        const data = Buffer.alloc(size);
        let offset = 0;
        while (offset < size) {
            const { bytesRead } = await file.read(data, offset, size - offset);
            requirePlatform(bytesRead);
            offset += bytesRead;
        }
        requirePlatform(sha256(data) === digest);
        if (strict) {
            const current = await lstat(path);
            requirePlatform(current.isFile() && current.nlink === 1 && stat.nlink === 1 && current.dev === stat.dev
                && current.ino === stat.ino && current.ctimeMs === stat.ctimeMs && current.size === stat.size);
        }
        return data;
    }
    finally {
        await file.close();
    }
}
// Publish a fully flushed inode without ever replacing an earlier upload or release.
async function put(stage, target, bytes, digest) {
    const temp = join(stage, randomUUID());
    const file = await open(temp, 'wx', 0o600);
    try {
        try {
            await file.writeFile(bytes);
            await file.sync();
        }
        finally {
            await file.close();
        }
        try {
            await link(temp, target);
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
        await read(target, bytes.length, digest);
        if (process.platform !== 'win32') {
            const dir = await open(dirname(target), 'r');
            try {
                await dir.sync();
            }
            finally {
                await dir.close();
            }
        }
    }
    finally {
        await unlink(temp);
    }
}
export class SkillFiles {
    root;
    /** Personal library mode accepts local paths in stored artifacts. Default strict. */
    rules;
    constructor(database, rules = {}) { this.root = `${database}.skills`; this.rules = rules; }
    async stage(uploadId) {
        requirePlatform(isSkillResourceId(uploadId, 'upload'));
        const root = await directory(this.root);
        return directory(join(await directory(join(root, 'staging')), uploadId));
    }
    async write(uploadId, part, data) {
        const stage = await this.stage(uploadId);
        await put(stage, join(stage, String(part.offset)), data, part.digest);
    }
    async assemble(uploadId, parts, total) {
        const stage = await this.stage(uploadId);
        const bytes = Buffer.alloc(total);
        let next = 0;
        for (const part of parts) {
            requirePlatform(part.offset === next && next + part.bytes <= total);
            const data = await read(join(stage, String(next)), part.bytes, part.digest);
            next += data.copy(bytes, next);
        }
        requirePlatform(next === total);
        return bytes;
    }
    async retain(uploadId, bytes, digest) {
        requirePlatform(isSkillDigest(digest));
        const stage = await this.stage(uploadId);
        const objects = await directory(join(this.root, 'sha256'));
        await put(stage, join(objects, digest), bytes, digest);
    }
    /** Store a bundle built by the Gateway itself, e.g. a manifest rewrite. Same content addressing as an upload. */
    async save(bytes, digest) {
        requirePlatform(isSkillDigest(digest) && sha256(bytes) === digest && bytes.length > 0 && bytes.length <= MAX_BUNDLE_BYTES);
        const root = await directory(this.root);
        const stage = await directory(join(root, 'staging'));
        await put(stage, join(await directory(join(root, 'sha256')), digest), bytes, digest);
    }
    async inspect(facts) {
        try {
            const { bundle_digest, bytes } = facts;
            requirePlatform(isSkillDigest(bundle_digest) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_BUNDLE_BYTES);
            const objects = join(this.root, 'sha256'), path = join(objects, bundle_digest);
            const stamp = () => {
                requirePlatform(lstatSync(this.root).isDirectory() && lstatSync(objects).isDirectory());
                const stat = lstatSync(path, { bigint: true });
                requirePlatform(stat.isFile() && stat.nlink === 1n);
                return `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.size}`;
            };
            const before = stamp();
            const data = await read(path, bytes, bundle_digest, true);
            const actual = verifySkillBundle(data, this.rules);
            requirePlatform(actual.manifestDigest === facts.manifest_digest && actual.treeDigest === facts.tree_digest);
            const recheck = () => {
                try {
                    requirePlatform(stamp() === before);
                }
                catch {
                    throw new PlatformHttpError('authority/unavailable');
                }
            };
            recheck();
            return { data, recheck };
        }
        catch {
            throw new PlatformHttpError('authority/unavailable');
        }
    }
    async discard(uploadId) {
        const path = await this.stage(uploadId);
        await rm(path, { recursive: true, force: true });
    }
}
