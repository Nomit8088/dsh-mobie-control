import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync, } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, inflateRawSync } from 'node:zlib';
import { canonicalPath } from "./platform-store.js";
import { PlatformReleaseError, requireRelease } from "./platform-release-contract.js";
const DIGEST = /^[0-9a-f]{64}$/;
const INVALID_LIVE = Symbol('invalid live marker');
export function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}
function missing(error) {
    return error.code === 'ENOENT';
}
// Node on Windows cannot open a directory for fsync. Its file data are synced
// and live is atomically renamed, but POSIX provides the directory durability.
function syncDirectory(path) {
    if (process.platform === 'win32')
        return;
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
        fsyncSync(fd);
    }
    finally {
        closeSync(fd);
    }
}
function ensureDirectory(path) {
    try {
        mkdirSync(path, { mode: 0o700 });
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            throw error;
    }
    requireRelease(lstatSync(path).isDirectory(), 'release/storage-invalid', 503);
    syncDirectory(dirname(path));
}
function openRegular(path, writable = false, before = lstatSync(path)) {
    requireRelease(before.isFile(), 'release/storage-invalid', 503);
    const access = writable ? constants.O_RDWR : constants.O_RDONLY;
    const fd = openSync(path, access | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
        const after = fstatSync(fd);
        requireRelease(after.isFile() && before.dev === after.dev && before.ino === after.ino, 'release/storage-invalid', 503);
        return fd;
    }
    catch (error) {
        closeSync(fd);
        throw error;
    }
}
function readSmall(path, limit) {
    const fd = openRegular(path);
    try {
        const size = fstatSync(fd).size;
        requireRelease(size > 0 && size <= limit, 'release/storage-invalid', 503);
        const result = readFileSync(fd);
        requireRelease(result.length === size, 'release/storage-invalid', 503);
        return result;
    }
    finally {
        closeSync(fd);
    }
}
function verifyBlob(fd, blob, copyTo) {
    requireRelease(fstatSync(fd).size === blob.sizeBytes, 'release/object-mismatch', 503);
    const hash = createHash('sha256');
    const bytes = Buffer.allocUnsafe(128 * 1024);
    let position = 0;
    while (position < blob.sizeBytes) {
        const read = readSync(fd, bytes, 0, Math.min(bytes.length, blob.sizeBytes - position), position);
        requireRelease(read > 0, 'release/object-mismatch', 503);
        hash.update(bytes.subarray(0, read));
        if (copyTo !== undefined) {
            let written = 0;
            while (written < read) {
                const count = writeSync(copyTo, bytes, written, read - written);
                requireRelease(count > 0, 'release/storage-invalid', 503);
                written += count;
            }
        }
        position += read;
    }
    requireRelease(readSync(fd, bytes, 0, 1, position) === 0 && hash.digest('hex') === blob.sha256, 'release/object-mismatch', 503);
}
function openVerified(path, blob) {
    const fd = openRegular(path);
    try {
        verifyBlob(fd, blob);
        return fd;
    }
    catch (error) {
        closeSync(fd);
        throw error;
    }
}
const MAX_APK_DIRECTORY_BYTES = 16 * 1024 * 1024;
const MAX_APK_XML_BYTES = 4 * 1024 * 1024;
const XML_NO_INDEX = 0xffffffff;
const ANDROID_VERSION_CODE = 0x0101021b;
const ANDROID_VERSION_CODE_MAJOR = 0x01010576;
const APK_VERIFICATION_FILE = /^\.apk-verify-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.apk$/;
function requireApk(test) {
    requireRelease(test, 'release/apk-format');
}
function verifyBinaryManifest(bytes) {
    requireApk(bytes.length >= 8 && bytes.readUInt16LE(0) === 3 && bytes.readUInt16LE(2) === 8
        && bytes.readUInt32LE(4) === bytes.length);
    let offset = 8;
    const poolHeader = 28;
    requireApk(offset + poolHeader <= bytes.length && bytes.readUInt16LE(offset) === 1 && bytes.readUInt16LE(offset + 2) === poolHeader);
    const poolSize = bytes.readUInt32LE(offset + 4);
    const stringCount = bytes.readUInt32LE(offset + 8);
    const styleCount = bytes.readUInt32LE(offset + 12);
    const utf8 = (bytes.readUInt32LE(offset + 16) & 0x100) !== 0;
    const stringsStart = bytes.readUInt32LE(offset + 20);
    const stylesStart = bytes.readUInt32LE(offset + 24);
    const stringsEnd = stylesStart || poolSize;
    requireApk(poolSize % 4 === 0 && offset + poolSize <= bytes.length && stringCount > 0
        && poolHeader + 4 * (stringCount + styleCount) <= stringsStart && stringsStart < stringsEnd
        && stringsEnd <= poolSize && (styleCount === 0 ? stylesStart === 0 : stylesStart > 0 && stylesStart < poolSize));
    const pool = bytes.subarray(offset, offset + stringsEnd);
    const stringOffset = (index) => stringsStart + pool.readUInt32LE(poolHeader + index * 4);
    for (let index = 0; index < stringCount; index++) {
        let start = stringOffset(index);
        if (utf8) {
            requireApk(start < stringsEnd);
            start += (pool[start] & 0x80) !== 0 ? 2 : 1; // UTF-16 code-unit count
            requireApk(start < stringsEnd);
            const first = pool[start++];
            let length = first;
            if ((first & 0x80) !== 0) {
                requireApk(start < stringsEnd);
                length = ((first & 0x7f) << 8) | pool[start++];
            }
            requireApk(start + length < stringsEnd && pool[start + length] === 0);
        }
        else {
            requireApk(start + 2 <= stringsEnd && start % 2 === 0);
            const first = pool.readUInt16LE(start);
            start += 2;
            let length = first;
            if ((first & 0x8000) !== 0) {
                requireApk(start + 2 <= stringsEnd);
                length = (first & 0x7fff) * 0x10000 + pool.readUInt16LE(start);
                start += 2;
            }
            const terminator = start + 2 * length;
            requireApk(terminator + 2 <= stringsEnd && pool.readUInt16LE(terminator) === 0);
        }
    }
    const stringRef = (index, optional = false) => {
        requireApk(index < stringCount || (optional && index === XML_NO_INDEX));
    };
    const encodeAscii = (value) => utf8
        ? Buffer.from(String.fromCharCode(value.length, value.length) + value + '\0')
        : Buffer.from(String.fromCharCode(value.length) + value + '\0', 'utf16le');
    const manifestRoot = encodeAscii('manifest');
    const androidNamespace = encodeAscii('http://schemas.android.com/apk/res/android');
    const versionCodeName = encodeAscii('versionCode');
    const versionCodeMajorName = encodeAscii('versionCodeMajor');
    const matchesString = (index, expected) => {
        if (index === XML_NO_INDEX)
            return false;
        const start = stringOffset(index);
        return pool.subarray(start, start + expected.length).equals(expected);
    };
    offset += poolSize;
    const elements = [];
    const namespaces = [];
    let rootSeen = false;
    let versionCode;
    let versionCodeMajor;
    let resourceMap = Buffer.alloc(0);
    let mapAllowed = true;
    while (offset < bytes.length) {
        requireApk(offset + 8 <= bytes.length);
        const type = bytes.readUInt16LE(offset);
        const header = bytes.readUInt16LE(offset + 2);
        const size = bytes.readUInt32LE(offset + 4);
        const end = offset + size;
        const body = offset + header;
        requireApk(size % 4 === 0 && end <= bytes.length && header >= 8 && body <= end);
        if (type === 0x180) {
            requireApk(mapAllowed && header === 8 && (size - header) / 4 <= stringCount);
            resourceMap = bytes.subarray(body, end);
        }
        else {
            requireApk(header === 16 && body + 8 <= end);
            stringRef(bytes.readUInt32LE(offset + 12), true);
            const namespace = bytes.readUInt32LE(body);
            const name = bytes.readUInt32LE(body + 4);
            if (type === 0x100) {
                stringRef(namespace, true);
                stringRef(name);
                namespaces.push({ prefix: namespace, uri: name, depth: elements.length });
            }
            else if (type === 0x101) {
                const declaration = namespaces.pop();
                requireApk(declaration?.prefix === namespace && declaration.uri === name && declaration.depth === elements.length);
            }
            else if (type === 0x102) {
                stringRef(namespace, true);
                stringRef(name);
                requireApk(body + 20 <= end);
                const attributeStart = bytes.readUInt16LE(body + 8);
                const attributeSize = bytes.readUInt16LE(body + 10);
                const attributeCount = bytes.readUInt16LE(body + 12);
                const attributes = body + attributeStart;
                requireApk(attributeStart >= 20 && attributeSize >= 20 && attributes + attributeSize * attributeCount <= end
                    && bytes.readUInt16LE(body + 14) <= attributeCount && bytes.readUInt16LE(body + 16) <= attributeCount
                    && bytes.readUInt16LE(body + 18) <= attributeCount);
                const root = elements.length === 0;
                if (root) {
                    requireApk(!rootSeen && namespace === XML_NO_INDEX && matchesString(name, manifestRoot));
                    rootSeen = true;
                }
                for (let index = 0; index < attributeCount; index++) {
                    const attribute = attributes + index * attributeSize;
                    const attributeNamespace = bytes.readUInt32LE(attribute);
                    const attributeName = bytes.readUInt32LE(attribute + 4);
                    const valueType = bytes[attribute + 15];
                    const value = bytes.readUInt32LE(attribute + 16);
                    stringRef(attributeNamespace, true);
                    stringRef(attributeName);
                    stringRef(bytes.readUInt32LE(attribute + 8), true);
                    requireApk(bytes.readUInt16LE(attribute + 12) === 8 && bytes[attribute + 14] === 0);
                    if (valueType === 3)
                        stringRef(value);
                    if (!root)
                        continue;
                    const idOffset = attributeName * 4;
                    const resourceId = idOffset < resourceMap.length ? resourceMap.readUInt32LE(idOffset) : 0;
                    const android = matchesString(attributeNamespace, androidNamespace);
                    const namesVersionCode = android && matchesString(attributeName, versionCodeName);
                    const namesVersionCodeMajor = android && matchesString(attributeName, versionCodeMajorName);
                    if (namesVersionCode || resourceId === ANDROID_VERSION_CODE) {
                        requireApk(namesVersionCode && resourceId === ANDROID_VERSION_CODE && versionCode === undefined
                            && (valueType === 0x10 || valueType === 0x11));
                        versionCode = value;
                    }
                    if (namesVersionCodeMajor || resourceId === ANDROID_VERSION_CODE_MAJOR) {
                        requireApk(namesVersionCodeMajor && resourceId === ANDROID_VERSION_CODE_MAJOR && versionCodeMajor === undefined
                            && (valueType === 0x10 || valueType === 0x11));
                        versionCodeMajor = value;
                    }
                }
                elements.push({ namespace, name });
            }
            else if (type === 0x103) {
                const element = elements.pop();
                requireApk(element?.namespace === namespace && element.name === name);
            }
            else {
                requireApk(type === 0x104 && elements.length > 0 && body + 12 <= end);
                stringRef(namespace);
            }
        }
        mapAllowed = false;
        offset = end;
    }
    requireApk(rootSeen && elements.length === 0 && namespaces.length === 0);
    requireRelease(versionCode !== undefined && (versionCodeMajor === undefined || versionCodeMajor === 0), 'release/apk-version-mismatch');
    return versionCode;
}
function verifyApkZip(fd, size) {
    const zipEnd = 22;
    const tail = Buffer.alloc(Math.min(size, zipEnd + 0xffff));
    const readAt = (buffer, offset) => {
        requireApk(offset >= 0 && offset + buffer.length <= size);
        let read = 0;
        while (read < buffer.length) {
            const count = readSync(fd, buffer, read, buffer.length - read, offset + read);
            requireApk(count > 0);
            read += count;
        }
    };
    readAt(tail, size - tail.length);
    let end = tail.length - zipEnd;
    while (end >= 0 && (tail.readUInt32LE(end) !== 0x06054b50 || end + zipEnd + tail.readUInt16LE(end + 20) !== tail.length))
        end--;
    requireApk(end >= 0);
    const count = tail.readUInt16LE(end + 10);
    const directory = tail.readUInt32LE(end + 16);
    const directoryBytes = tail.readUInt32LE(end + 12);
    requireApk(count > 0 && count < 0xffff && count === tail.readUInt16LE(end + 8) && tail.readUInt32LE(end + 4) === 0
        && count * 46 <= directoryBytes && directoryBytes <= MAX_APK_DIRECTORY_BYTES
        && directory + directoryBytes === size - tail.length + end);
    const central = Buffer.allocUnsafe(directoryBytes);
    readAt(central, directory);
    const local = Buffer.allocUnsafe(30);
    const localName = Buffer.allocUnsafe(0xffff);
    const descriptor = Buffer.allocUnsafe(16);
    const manifestName = Buffer.from('AndroidManifest.xml');
    const regions = [];
    let manifest;
    let offset = 0;
    for (let index = 0; index < count; index++) {
        requireApk(offset + 46 <= central.length && central.readUInt32LE(offset) === 0x02014b50);
        const flags = central.readUInt16LE(offset + 8);
        const method = central.readUInt16LE(offset + 10);
        const crc = central.readUInt32LE(offset + 16);
        const compressed = central.readUInt32LE(offset + 20);
        const expanded = central.readUInt32LE(offset + 24);
        const nameLength = central.readUInt16LE(offset + 28);
        const location = central.readUInt32LE(offset + 42);
        const nameEnd = offset + 46 + nameLength;
        const next = nameEnd + central.readUInt16LE(offset + 30) + central.readUInt16LE(offset + 32);
        requireApk(nameLength > 0 && next <= central.length && central.readUInt16LE(offset + 34) === 0
            && (flags & ~0x080e) === 0 && (method === 8 || (method === 0 && compressed === expanded))
            && expanded !== 0xffffffff && location + local.length + nameLength <= directory);
        readAt(local, location);
        const actualName = localName.subarray(0, nameLength);
        readAt(actualName, location + local.length);
        requireApk(local.readUInt32LE(0) === 0x04034b50 && local.readUInt16LE(6) === flags && local.readUInt16LE(8) === method
            && local.readUInt16LE(26) === nameLength && actualName.equals(central.subarray(offset + 46, nameEnd)));
        const data = location + local.length + nameLength + local.readUInt16LE(28);
        let entryEnd = data + compressed;
        requireApk(entryEnd <= directory);
        const localCrc = local.readUInt32LE(14);
        const localCompressed = local.readUInt32LE(18);
        const localExpanded = local.readUInt32LE(22);
        if ((flags & 8) === 0) {
            requireApk(localCrc === crc && localCompressed === compressed && localExpanded === expanded);
        }
        else {
            requireApk((localCrc === 0 || localCrc === crc) && (localCompressed === 0 || localCompressed === compressed)
                && (localExpanded === 0 || localExpanded === expanded) && entryEnd + 12 <= directory);
            readAt(descriptor.subarray(0, 12), entryEnd);
            if (descriptor.readUInt32LE(0) === crc && descriptor.readUInt32LE(4) === compressed && descriptor.readUInt32LE(8) === expanded) {
                entryEnd += 12;
            }
            else {
                requireApk(descriptor.readUInt32LE(0) === 0x08074b50 && entryEnd + 16 <= directory);
                readAt(descriptor.subarray(12), entryEnd + 12);
                requireApk(descriptor.readUInt32LE(4) === crc && descriptor.readUInt32LE(8) === compressed && descriptor.readUInt32LE(12) === expanded);
                entryEnd += 16;
            }
        }
        regions.push({ start: location, end: entryEnd });
        if (actualName.equals(manifestName)) {
            requireApk(!manifest && compressed > 0 && compressed <= MAX_APK_XML_BYTES && expanded > 0 && expanded <= MAX_APK_XML_BYTES);
            const input = Buffer.allocUnsafe(compressed);
            readAt(input, data);
            if (method === 0)
                manifest = input;
            else {
                let inflated;
                try {
                    inflated = inflateRawSync(input, { info: true, maxOutputLength: expanded });
                }
                catch {
                    throw new PlatformReleaseError('release/apk-format', 400);
                }
                requireApk(inflated.engine.bytesWritten === compressed);
                manifest = inflated.buffer;
            }
            requireApk(manifest.length === expanded && crc32(manifest) === crc);
        }
        offset = next;
    }
    requireApk(manifest && offset === central.length);
    // APK Signature Scheme v2/v3 permits an opaque signing block before the directory.
    regions.sort((left, right) => left.start - right.start);
    requireApk(regions.every((region, index) => index === 0 || region.start >= regions[index - 1].end));
    return verifyBinaryManifest(manifest);
}
function unlinkIfPresent(path) {
    try {
        unlinkSync(path);
    }
    catch (error) {
        if (!missing(error))
            throw error;
    }
}
function linkNew(source, dest) {
    let linked = false;
    try {
        linkSync(source, dest);
        linked = true;
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            throw error;
    }
    syncDirectory(dirname(dest));
    return linked;
}
export class ReleaseFiles {
    root;
    owner;
    staging;
    objects;
    candidates;
    constructor(root, authority, issuer) {
        requireRelease(typeof root === 'string' && root.length > 0, 'release/storage-invalid', 503);
        const created = mkdirSync(root, { recursive: true, mode: 0o700 });
        this.root = canonicalPath(root);
        // mkdir({recursive}) reports the first directory it had to make. Persist each
        // new ancestor's directory entry on filesystems that support directory sync.
        if (created !== undefined) {
            const top = canonicalPath(created);
            for (let directory = this.root; directory !== top; directory = dirname(directory))
                syncDirectory(dirname(directory));
            syncDirectory(dirname(top));
        }
        this.staging = join(this.root, 'staging');
        this.objects = join(this.root, 'objects');
        this.candidates = join(this.root, 'candidates');
        const lockPath = join(this.root, '.owner.sqlite');
        try {
            requireRelease(lstatSync(lockPath).isFile(), 'release/storage-invalid', 503);
        }
        catch (error) {
            if (!missing(error))
                throw error;
        }
        this.owner = new DatabaseSync(lockPath, { timeout: 0 });
        try {
            // Rollback-journal exclusive mode retains the OS lock after COMMIT until
            // this connection closes. A crashed process releases it automatically.
            this.owner.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; BEGIN EXCLUSIVE;');
            requireRelease(this.owner.prepare('PRAGMA journal_mode').get()?.journal_mode === 'delete', 'release/storage-invalid', 503);
            this.owner.exec('CREATE TABLE IF NOT EXISTS owner (singleton INTEGER PRIMARY KEY CHECK(singleton=1), authority TEXT NOT NULL, issuer TEXT NOT NULL);');
            this.owner.prepare('INSERT OR IGNORE INTO owner VALUES (1, ?, ?)').run(authority, issuer);
            const owner = this.owner.prepare('SELECT authority, issuer FROM owner WHERE singleton=1').get();
            requireRelease(owner?.authority === authority && owner.issuer === issuer, 'release/root-owned', 409);
            this.owner.exec('COMMIT');
            syncDirectory(this.root);
            for (const path of [this.staging, this.objects, this.candidates])
                ensureDirectory(path);
        }
        catch (error) {
            this.owner.close();
            if (error.code === 'ERR_SQLITE_ERROR' && error.errcode === 5) {
                throw new PlatformReleaseError('release/root-busy', 503);
            }
            throw error;
        }
    }
    close() { this.owner.close(); }
    pinUpdateKey(fingerprint, verifyLegacy) {
        this.owner.exec('PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE;');
        try {
            this.owner.exec(`CREATE TABLE IF NOT EXISTS update_manifest_trust (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), fingerprint TEXT NOT NULL
      ) STRICT;`);
            const pin = this.owner.prepare('SELECT fingerprint FROM update_manifest_trust WHERE singleton=1').get();
            if (pin) {
                requireRelease(fingerprint !== null, 'release/update-key-unavailable', 503);
                requireRelease(fingerprint === pin.fingerprint, 'release/update-key-mismatch', 409);
            }
            else {
                verifyLegacy();
                if (fingerprint !== null)
                    this.owner.prepare('INSERT INTO update_manifest_trust VALUES (1, ?)').run(fingerprint);
            }
            this.owner.exec('COMMIT');
        }
        catch (error) {
            if (this.owner.isTransaction)
                this.owner.exec('ROLLBACK');
            throw error;
        }
    }
    pruneStaging(referenced) {
        // Called under the root lock before any request can acquire a staging file.
        requireRelease(lstatSync(this.staging).isDirectory(), 'release/storage-invalid', 503);
        const interrupted = /^\.incoming-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
        let removed = false;
        for (const entry of readdirSync(this.staging, { withFileTypes: true })) {
            const ownedName = interrupted.test(entry.name) || DIGEST.test(entry.name) || APK_VERIFICATION_FILE.test(entry.name);
            if (!entry.isFile() || !ownedName || referenced.has(entry.name))
                continue;
            unlinkIfPresent(join(this.staging, entry.name));
            removed = true;
        }
        if (removed)
            syncDirectory(this.staging);
    }
    removeStaged(digest) {
        const path = this.blobPath(this.staging, digest);
        if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
            return;
        unlinkSync(path);
        syncDirectory(this.staging);
    }
    objectExists(digest) {
        return !!lstatSync(this.blobPath(this.objects, digest), { throwIfNoEntry: false });
    }
    archiveApk(blob, recordIntent) {
        const path = this.blobPath(this.objects, blob.sha256);
        closeSync(openVerified(path, blob));
        // A crash on either side of unlink is distinguishable from a missing object.
        recordIntent();
        unlinkSync(path);
        syncDirectory(this.objects);
    }
    blobPath(directory, digest) {
        requireRelease(DIGEST.test(digest) && lstatSync(directory).isDirectory(), 'release/storage-invalid', 503);
        return join(directory, digest);
    }
    async stage(req, maxBytes, pin, expectedSha256) {
        const length = req.headers['content-length'];
        requireRelease(length === undefined || (/^\d+$/.test(length) && Number(length) <= maxBytes), 'release/upload-too-large', 413);
        requireRelease(req.headers['content-encoding'] === undefined || req.headers['content-encoding'] === 'identity', 'release/upload-encoding', 415);
        requireRelease(lstatSync(this.staging).isDirectory(), 'release/storage-invalid', 503);
        const temporary = join(this.staging, `.incoming-${randomUUID()}`);
        const file = await open(temporary, 'wx', 0o600);
        try {
            const hash = createHash('sha256');
            let sizeBytes = 0;
            // Keep an incomplete request open for the HTTP caller's error response.
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                requireRelease(Buffer.isBuffer(chunk), 'release/upload-invalid');
                sizeBytes += chunk.length;
                requireRelease(sizeBytes <= maxBytes, 'release/upload-too-large', 413);
                hash.update(chunk);
                let position = 0;
                while (position < chunk.length) {
                    const { bytesWritten } = await file.write(chunk, position, chunk.length - position);
                    requireRelease(bytesWritten > 0, 'release/storage-invalid', 503);
                    position += bytesWritten;
                }
            }
            requireRelease(req.complete && sizeBytes > 0 && (length === undefined || Number(length) === sizeBytes), 'release/upload-invalid');
            await file.sync();
            await file.close();
            const blob = { sha256: hash.digest('hex'), sizeBytes };
            requireRelease(expectedSha256 === undefined || blob.sha256 === expectedSha256, 'release/upload-digest-mismatch');
            const destination = this.blobPath(this.staging, blob.sha256);
            linkNew(temporary, destination);
            closeSync(openVerified(destination, blob));
            // Pin before yielding, including while a replacement manifest awaits verification.
            pin(blob.sha256);
            return blob;
        }
        finally {
            try {
                await file.close();
            }
            finally {
                try {
                    await unlink(temporary);
                }
                catch (error) {
                    if (!missing(error))
                        throw error;
                }
            }
        }
    }
    readStaged(blob, limit) {
        const bytes = readSmall(this.blobPath(this.staging, blob.sha256), limit);
        requireRelease(bytes.length === blob.sizeBytes && sha256(bytes) === blob.sha256, 'release/object-mismatch', 503);
        return bytes;
    }
    async verifyStagedApk(blob, expectedVersion, inspectSignature) {
        const source = this.blobPath(this.staging, blob.sha256);
        const temporary = join(this.staging, `.apk-verify-${randomUUID()}.apk`);
        const copy = openSync(temporary, 'wx+', 0o600);
        try {
            try {
                const fd = openRegular(source);
                try {
                    verifyBlob(fd, blob, copy);
                }
                finally {
                    closeSync(fd);
                }
                requireRelease(verifyApkZip(copy, blob.sizeBytes) === expectedVersion, 'release/apk-version-mismatch');
            }
            finally {
                closeSync(copy);
            }
            await inspectSignature(temporary);
        }
        finally {
            unlinkIfPresent(temporary);
        }
    }
    materialize(blob, allowStaging = true) {
        const dest = this.blobPath(this.objects, blob.sha256);
        let object;
        try {
            object = openRegular(dest, true);
        }
        catch (error) {
            if (!allowStaging || !missing(error))
                throw error;
            this.copyObject(this.blobPath(this.staging, blob.sha256), dest, blob, false);
            return;
        }
        try {
            if (fstatSync(object).nlink === 1) {
                verifyBlob(object, blob);
                fsyncSync(object);
                syncDirectory(this.objects);
                return;
            }
        }
        finally {
            closeSync(object);
        }
        // Older stores hard-linked staging and objects. Close the old object before
        // replacing its name so the rename also works on Windows.
        this.copyObject(dest, dest, blob, true);
    }
    copyObject(sourcePath, dest, blob, replace) {
        const temporary = join(this.objects, `.object-${randomUUID()}`);
        const copy = openSync(temporary, 'wx', 0o600);
        try {
            try {
                const source = openRegular(sourcePath);
                try {
                    verifyBlob(source, blob, copy);
                }
                finally {
                    closeSync(source);
                }
                fsyncSync(copy);
            }
            finally {
                closeSync(copy);
            }
            if (replace) {
                renameSync(temporary, dest);
                syncDirectory(this.objects);
            }
            else if (!linkNew(temporary, dest)) {
                closeSync(openVerified(dest, blob));
            }
        }
        finally {
            unlinkIfPresent(temporary);
        }
    }
    readRetainedManifest(blob, limit) {
        let bytes;
        try {
            bytes = readSmall(this.blobPath(this.objects, blob.sha256), limit);
        }
        catch (error) {
            if (!missing(error))
                throw error;
            return this.readStaged(blob, limit);
        }
        requireRelease(bytes.length === blob.sizeBytes && sha256(bytes) === blob.sha256, 'release/object-mismatch', 503);
        return bytes;
    }
    openVerifiedObject(blob) {
        // ReleaseFiles owns the only writer. Verified objects remain immutable while
        // the public response streams this same descriptor, including Range requests.
        return openVerified(this.blobPath(this.objects, blob.sha256), blob);
    }
    actual(product) {
        const path = join(this.root, `live-${product}`);
        try {
            let before;
            try {
                before = lstatSync(path);
            }
            catch (error) {
                if (missing(error))
                    return null;
                throw error;
            }
            if (!before.isFile())
                return INVALID_LIVE;
            const fd = openRegular(path, false, before);
            try {
                const size = fstatSync(fd).size;
                const bytes = size > 0 && size <= 4096 ? Buffer.allocUnsafe(size + 1) : null;
                const count = bytes ? readSync(fd, bytes, 0, bytes.length, 0) : 0;
                const after = lstatSync(path);
                // A change during the read is uncertainty, even when the marker was present at first.
                requireRelease(before.dev === after.dev && before.ino === after.ino && before.size === size
                    && size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'release/live-unreadable', 503);
                if (!bytes)
                    return INVALID_LIVE;
                requireRelease(count === size, 'release/live-unreadable', 503);
                return sha256(bytes.subarray(0, count));
            }
            finally {
                closeSync(fd);
            }
        }
        catch {
            throw new PlatformReleaseError('release/live-unreadable', 503);
        }
    }
    candidate(product, previous, bytes, digest) {
        requireRelease(bytes.length > 0 && bytes.length <= 4096 && sha256(bytes) === digest, 'release/candidate-mismatch', 503);
        const target = this.blobPath(this.candidates, digest);
        if (this.readCandidate(target)?.equals(bytes))
            return;
        const temporary = join(this.candidates, `.candidate-${randomUUID()}`);
        try {
            this.writeNew(temporary, bytes);
            if (!linkNew(temporary, target)) {
                requireRelease(this.actual(product) === previous, 'release/live-diverged', 503);
                try {
                    requireRelease(lstatSync(target).isFile(), 'release/candidate-mismatch', 503);
                    renameSync(temporary, target);
                }
                catch (error) {
                    if (this.candidateInaccessible(error))
                        throw new PlatformReleaseError('release/candidate-mismatch', 503);
                    throw error;
                }
                syncDirectory(this.candidates);
            }
            requireRelease(this.readCandidate(target)?.equals(bytes), 'release/candidate-mismatch', 503);
        }
        finally {
            unlinkIfPresent(temporary);
        }
    }
    readCandidate(path) {
        try {
            return readSmall(path, 4096);
        }
        catch (error) {
            if (missing(error) || this.candidateInaccessible(error)
                || (error instanceof PlatformReleaseError && error.code === 'release/storage-invalid'))
                return undefined;
            throw error;
        }
    }
    candidateInaccessible(error) {
        const { code } = error;
        return code === 'EACCES' || code === 'EPERM' || code === 'EBUSY';
    }
    activate(product, previous, digest, beforeReplace) {
        const path = this.blobPath(this.candidates, digest);
        const bytes = this.readCandidate(path);
        requireRelease(bytes && sha256(bytes) === digest, 'release/candidate-mismatch', 503);
        const temporary = join(this.root, `.switch-${randomUUID()}`);
        try {
            this.writeNew(temporary, bytes);
            requireRelease(this.actual(product) === previous, 'release/live-diverged', 503);
            beforeReplace();
            renameSync(temporary, join(this.root, `live-${product}`));
            syncDirectory(this.root);
        }
        finally {
            unlinkIfPresent(temporary);
        }
    }
    syncLive(product) {
        try {
            const fd = openRegular(join(this.root, `live-${product}`), true);
            try {
                fsyncSync(fd);
            }
            finally {
                closeSync(fd);
            }
            syncDirectory(this.root);
        }
        catch {
            throw new PlatformReleaseError('release/live-unreadable', 503);
        }
    }
    writeNew(path, bytes) {
        const fd = openSync(path, 'wx', 0o600);
        try {
            writeFileSync(fd, bytes);
            fsyncSync(fd);
        }
        finally {
            closeSync(fd);
        }
    }
}
