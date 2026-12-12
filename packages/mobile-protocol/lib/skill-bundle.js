import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PLATFORM_MAX_HTTP_BODY_BYTES } from "./platform.js";
import { platformCanonicalJson } from "./platform-sign.js";
import { isSkillManifest, skillCanonicalDigest } from "./skill-resources.js";
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_FILE = 1024 * 1024, MAX_TOTAL = 5 * MAX_FILE, MAX_FILES = 256;
const metadataPath = 'manifest.yaml';
const sha = (data) => createHash('sha256').update(data).digest('hex');
const limit = (path) => path === metadataPath ? 32 * 1024 : MAX_FILE;
function invalid() { throw new Error('Invalid or unsafe skill bundle'); }
function check(ok) {
    if (!ok)
        invalid();
}
function parse(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        invalid();
    }
}
// Only a flat mapping of scalars and inline arrays. No tags, aliases or implicit YAML coercions.
function metadata(text) {
    const fields = Object.create(null);
    if (text.trimStart().startsWith('{')) {
        const parsed = parse(text);
        // All values are scalars or arrays of scalars. Count keys before duplicate names can disappear.
        const keys = text.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g);
        check(keys?.length === Object.keys(parsed).length);
        Object.assign(fields, parsed);
    }
    else {
        for (const line of text.split(/\r?\n/)) {
            if (!line.trim() || line.startsWith('#'))
                continue;
            const match = /^([A-Za-z]+): +(.+)$/.exec(line);
            check(match && !Object.hasOwn(fields, match[1]));
            const [, key, raw] = match, value = raw.trim();
            if (key === 'schema' || key === 'modelInvocable' || value.startsWith('"'))
                fields[key] = parse(value);
            else if (value.startsWith('[') && value.endsWith(']')) {
                const list = value.slice(1, -1).trim();
                fields[key] = list ? list.split(',').map(item => item.trim()) : [];
            }
            else {
                check(!/^[!&*|>'{\[]| #|: /.test(value));
                fields[key] = value;
            }
        }
    }
    check(!Object.hasOwn(fields, 'files'));
    return fields;
}
const forbiddenName = /^(?:node_modules|__pycache__|cache|env|cw-env|config|settings|credentials?|secrets?|passwords?|tokens?|id_(?:rsa|ed25519|ecdsa|dsa))(?:[._-]|$)|\.(?:pem|key|p12|pfx|jks|keystore|env|pyc|log|sqlite|db|zip|tar|gz|7z|rar|exe|dll)$/i;
const localPath = /(?:\b[a-z]:[\\/]|\\\\|~\/|file:\/\/|(?:^|[\s"'`(=：:])\/[^/\s]+\/|\/(?:Users|Volumes|home|root|private|tmp|etc|mnt|opt|var|usr|data|storage|media)\/)/i;
const credential = /-----BEGIN [\w ]*PRIVATE KEY-----|(?:token|password|passwd|secret|api[_-]?key|authorization)["']?\s*[:=]\s*\S|\bBearer\s+\S+|:\/\/[^/:\s]+:[^/\s]+@|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[\w-]{12,}/i;
export function assertSkillText(text) {
    check(typeof text === 'string' && !/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/.test(text));
    const normalized = text.normalize('NFKC');
    check(!localPath.test(normalized) && !credential.test(normalized));
}
function textFile(data) {
    const text = data.toString('utf8');
    check(Buffer.from(text).equals(data));
    assertSkillText(text);
    return text;
}
function safePath(path, directory) {
    check(Buffer.byteLength(path) <= 240 && path.normalize('NFC') === path);
    const parts = path.split('/');
    check(parts.length <= 8);
    if (!directory && (path === 'SKILL.md' || path === metadataPath))
        return;
    check(['references', 'scripts', 'templates'].includes(parts[0]) && (directory || parts.length > 1));
    for (const segment of parts) {
        const part = segment.normalize('NFKC');
        assertSkillText(part);
        check(part && part.trim() === part && !part.startsWith('.') && !part.endsWith('.') && !forbiddenName.test(part)
            && !/[/\\:\p{Cc}\p{Cs}\p{Cf}<>"|?*]/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
    }
}
// Encode the base64url array separately because the protocol canonicalizer bounds individual objects at 1 MiB.
function encode(manifest, contents) {
    const canonical = platformCanonicalJson(manifest);
    check(Buffer.byteLength(canonical) <= PLATFORM_MAX_HTTP_BODY_BYTES - 1024);
    const bytes = Buffer.from(`{"contents":${JSON.stringify(contents)},"manifest":${canonical}}`);
    check(bytes.length <= MAX_BUNDLE_BYTES);
    return bytes;
}
function describe(paths, contents) {
    check(paths.length <= MAX_FILES && contents.length === paths.length);
    const names = new Map();
    let total = 0, fields;
    const files = paths.map((path, i) => {
        safePath(path, false);
        let prefix = '';
        for (const part of path.split('/')) {
            prefix += '/' + part;
            const key = prefix.normalize('NFKC').toUpperCase();
            check(!names.has(key) || names.get(key) === prefix);
            names.set(key, prefix);
        }
        const value = contents[i];
        check(typeof value === 'string' && value.length <= Math.ceil(limit(path) * 4 / 3));
        const data = Buffer.from(value, 'base64url');
        total += data.length;
        check(data.toString('base64url') === value && data.length <= limit(path) && total <= MAX_TOTAL);
        const text = textFile(data);
        if (path === 'SKILL.md')
            check(text.trim());
        if (path === metadataPath)
            fields = metadata(text);
        return { path, bytes: data.length, digest: sha(data) };
    });
    const manifest = { ...fields, files };
    check(isSkillManifest(manifest));
    for (const field of [manifest.slug, manifest.version, ...manifest.resources])
        assertSkillText(field);
    assertSkillText(manifest.name);
    assertSkillText(manifest.description);
    return manifest;
}
export function verifySkillBundle(bytes) {
    const { contents, ...facts } = readBundle(bytes);
    return facts;
}
/** Verified file bytes in manifest order. Callers write them only below their own staging directory. */
export function unpackSkillBundle(bytes) {
    const { contents, ...facts } = readBundle(bytes);
    return { ...facts, files: facts.manifest.files.map((file, i) => ({ path: file.path, data: Buffer.from(contents[i], 'base64url') })) };
}
function readBundle(bytes) {
    check(Buffer.isBuffer(bytes) && bytes.length <= MAX_BUNDLE_BYTES);
    // Bound the large array before parsing any JSON. Canonical base64url strings never contain quotes.
    const wire = bytes.toString('utf8'), prefix = '{"contents":["', separator = '"],"manifest":';
    const boundary = wire.indexOf(separator);
    check(wire.startsWith(prefix) && boundary >= prefix.length && bytes.length - boundary <= PLATFORM_MAX_HTTP_BODY_BYTES);
    const contents = wire.slice(prefix.length, boundary).split('","', MAX_FILES + 1);
    check(contents.length <= MAX_FILES);
    const supplied = parse(wire.slice(boundary + separator.length, -1));
    check(Array.isArray(supplied?.files) && supplied.files.length === contents.length);
    const manifest = describe(supplied.files.map((file) => {
        check(file && typeof file === 'object' && 'path' in file && typeof file.path === 'string');
        return file.path;
    }), contents);
    // Exact reconstruction rejects duplicate keys, trailing data, undeclared fields and forged file descriptors.
    check(encode(manifest, contents).equals(bytes));
    return { manifest, manifestDigest: skillCanonicalDigest(manifest), treeDigest: skillCanonicalDigest(manifest.files), bundleDigest: sha(bytes), contents };
}
export async function packSkillBundle(root) {
    try {
        return await packDirectory(root);
    }
    catch {
        invalid();
    }
}
async function packDirectory(root) {
    check(typeof root === 'string' && root.trim());
    const source = resolve(root);
    check((await lstat(source)).isDirectory());
    const base = await realpath(source), entries = new Map();
    let total = 0, visited = 0;
    async function walk(dir) {
        const folder = join(base, dir);
        check((await lstat(folder)).isDirectory() && await realpath(folder) === folder);
        for await (const entry of await opendir(folder)) {
            const name = entry.name;
            check(!name.includes('\uFFFD') && ++visited <= MAX_FILES * 8);
            const path = dir ? `${dir}/${name}` : name;
            const absolute = join(base, path);
            safePath(path, entry.isDirectory());
            if (entry.isDirectory()) {
                await walk(path);
                continue;
            }
            const before = await lstat(absolute);
            total += before.size;
            check(before.isFile() && before.nlink === 1 && before.size <= limit(path) && total <= MAX_TOTAL
                && entries.size < MAX_FILES && await realpath(absolute) === absolute);
            const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const stat = await handle.stat();
                check(stat.isFile() && stat.nlink === 1 && stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size);
                const data = Buffer.alloc(stat.size + 1);
                let offset = 0;
                while (offset < data.length) {
                    const { bytesRead } = await handle.read(data, offset, data.length - offset);
                    if (!bytesRead)
                        break;
                    offset += bytesRead;
                }
                check(offset === stat.size && (await handle.stat()).ctimeMs === stat.ctimeMs && await realpath(absolute) === absolute);
                entries.set(path, data.toString('base64url', 0, offset));
            }
            finally {
                await handle.close();
            }
        }
    }
    await walk('');
    const paths = [...entries.keys()].sort(), contents = paths.map(path => entries.get(path));
    return encode(describe(paths, contents), contents);
}
