import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PLATFORM_MAX_HTTP_BODY_BYTES } from './platform.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { isSkillManifest, SKILL_DIRECTORIES, SKILL_ROOT_FILES, skillCanonicalDigest, type SkillManifest } from './skill-resources.ts';

/**
 * Optional relaxations. `localPaths` accepts local file system paths inside file contents. Only a personal library opts in:
 * its skills run on the owner's own computers. Credentials, metadata and path names keep the strict rules.
 */
export interface SkillBundleRules {
  localPaths?: boolean;
  /**
   * A credential key followed by a reference instead of a value (a variable, call, environment lookup, placeholder or constant
   * name), and restricted file names marked `.example`, `.sample` or `.template`, are allowed. Literal values, key material,
   * inline URL passwords and known token prefixes stay rejected.
   */
  credentialReferences?: boolean;
}

export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_FILE = 1024 * 1024, MAX_TOTAL = 5 * MAX_FILE, MAX_FILES = 256;
const metadataPath = 'manifest.yaml';
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const limit = (path: string) => path === metadataPath ? 32 * 1024 : MAX_FILE;
/** Redacted rejection class. Never carries a path, name or file content. */
export type SkillBundleReason = 'link' | 'sensitive' | 'too-large' | 'path' | 'manifest' | 'content' | 'unreadable' | 'invalid';
function invalid(reason: SkillBundleReason = 'invalid'): never {
  throw Object.assign(new Error('Invalid or unsafe skill bundle'), { reason });
}
function check(ok: unknown, reason?: SkillBundleReason): asserts ok {
  if (!ok) invalid(reason);
}
/** Reason attached by `packSkillBundle` and the verifiers. Unknown errors map to `invalid`. */
export function skillBundleReason(error: unknown): SkillBundleReason {
  const reason = (error as { reason?: unknown } | null)?.reason;
  return ['link', 'sensitive', 'too-large', 'path', 'manifest', 'content', 'unreadable'].includes(reason as string) ? reason as SkillBundleReason : 'invalid';
}
function parse(text: string) {
  try { return JSON.parse(text); } catch { invalid('manifest'); }
}

// Only a flat mapping of scalars and inline arrays. No tags, aliases or implicit YAML coercions.
function metadata(text: string) {
  const fields: Record<string, unknown> = Object.create(null);
  if (text.trimStart().startsWith('{')) {
    const parsed = parse(text);
    // All values are scalars or arrays of scalars. Count keys before duplicate names can disappear.
    const keys = text.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g);
    check(keys?.length === Object.keys(parsed).length, 'manifest');
    Object.assign(fields, parsed);
  } else {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue;
      const match = /^([A-Za-z]+): +(.+)$/.exec(line);
      check(match && !Object.hasOwn(fields, match[1]), 'manifest');
      const [, key, raw] = match, value = raw.trim();
      if (key === 'schema' || key === 'modelInvocable' || value.startsWith('"')) fields[key] = parse(value);
      else if (value.startsWith('[') && value.endsWith(']')) {
        const list = value.slice(1, -1).trim();
        fields[key] = list ? list.split(',').map(item => item.trim()) : [];
      } else {
        check(!/^[!&*|>'{\[]| #|: /.test(value), 'manifest');
        fields[key] = value;
      }
    }
  }
  check(!Object.hasOwn(fields, 'files'), 'manifest');
  return fields;
}

const forbiddenName = /^(?:node_modules|__pycache__|cache|env|cw-env|config|settings|credentials?|secrets?|passwords?|tokens?|id_(?:rsa|ed25519|ecdsa|dsa))(?:[._-]|$)|\.(?:pem|key|p12|pfx|jks|keystore|env|pyc|log|sqlite|db|zip|tar|gz|7z|rar|exe|dll)$/i;
const localPath = /(?:\b[a-z]:[\\/]|\\\\|~\/|file:\/\/|(?:^|[\s"'`(=：:])\/[^/\s]+\/|\/(?:Users|Volumes|home|root|private|tmp|etc|mnt|opt|var|usr|data|storage|media)\/)/i;
const credential = /-----BEGIN [\w ]*PRIVATE KEY-----|(?:token|password|passwd|secret|api[_-]?key|authorization)["']?\s*[:=]\s*\S|\bBearer\s+\S+|:\/\/[^/:\s]+:[^/\s]+@|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[\w-]{12,}/i;
const keyMaterial = /-----BEGIN [\w ]*PRIVATE KEY-----|:\/\/[^/:\s]+:[^/\s]+@|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[\w-]{12,}/i;
const keyedValue = /(?:token|password|passwd|secret|api[_-]?key|authorization)["']?\s*(?::|=(?![=>]))\s*(?:["']?(?:Bearer|Basic|Token)\s+)?(\S+)|\bBearer\s+(\S+)/gi;
const placeholderWord = /^$|^[<{$%]|^(?:x+|\*+|\.+|_+|-+)$|^(?:your|example|placeholder|changeme|redacted|dummy|test|fake|mock|sample)/i;
const placeholder = { test: (v: string) => placeholderWord.test(v) || /^[A-Z][A-Z0-9_]*$/.test(v) };
/** True when the value after a credential key refers to something instead of carrying a secret. */
function credentialReference(raw: string): boolean {
  if (/^\{[A-Za-z_]\w*\}$/.test(raw.replace(/[,;)\]]+$/, ''))) return /^\{[A-Z_][A-Z0-9_]*\}/.test(raw);
  const value = raw.replace(/^\(+/, '').replace(/[,;)\]}]+$/, '');
  // Nothing on this line, e.g. `authorization = (`, or the key used as a variable name, e.g. `"Authorization": authorization`.
  if (!value || /^(?:[a-z]+_)*(?:token|secret|password|passwd|authorization|api_?key)(?:_[a-z]+)*$/i.test(value)
    || /^[a-z]+(?:Token|Secret|Password|Authorization|ApiKey)$/.test(value)) return true;
  const quote = value[0];
  if (quote === '"' || quote === "'" || quote === '`') {
    const end = value.indexOf(quote, 1);
    return placeholder.test(end > 0 ? value.slice(1, end) : value.slice(1));
  }
  if (/^(?:process\.env|os\.environ|os\.getenv|getenv\(|env\.|\$|\{\{|<|%\()/.test(value)) return true;
  if (/^(?:None|null|undefined|nil|true|false|self|this)$/.test(value) || /^[A-Z][A-Z0-9_]*$/.test(value)) return true;
  // A member access, index or call, e.g. `get_token()`, `self.api_key`, `headers.get("x")`.
  if (/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*|\[[^\]]*\]?|\(.*)+$/.test(value)) return true;
  // A plain variable name such as `token`, `jump_secret` or `jumpSecret`. A long all-lowercase word reads as a literal.
  if (/^(?:x+|\*+)$/i.test(value)) return true;
  if (!/^[a-z_][A-Za-z_]*\d{0,2}$/.test(value) || value.length < 3 || value.length > 40) return false;
  return value.includes('_') || /[a-z][A-Z]/.test(value) || value.length <= 10;
}
function credentialText(text: string, rules: SkillBundleRules): boolean {
  if (!rules.credentialReferences) return credential.test(text);
  if (keyMaterial.test(text)) return true;
  for (const match of text.matchAll(keyedValue)) if (!credentialReference(match[1] ?? match[2] ?? '')) return true;
  return false;
}
export function assertSkillText(text: string, rules: SkillBundleRules = {}): void {
  check(typeof text === 'string' && !/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/.test(text), 'content');
  const normalized = text.normalize('NFKC');
  check((rules.localPaths === true || !localPath.test(normalized)) && !credentialText(normalized, rules), 'sensitive');
}
/** Whether text contains a local file system path under the strict rule. For notices only. */
export function skillTextHasLocalPath(text: string): boolean {
  return typeof text === 'string' && localPath.test(text.normalize('NFKC'));
}
function textFile(data: Buffer, rules: SkillBundleRules = {}) {
  const text = data.toString('utf8');
  check(Buffer.from(text).equals(data), 'content');
  assertSkillText(text, rules);
  return text;
}
const exampleName = /\.(?:example|sample|template)(?:\.|$)/i;
function safePath(path: string, directory: boolean, rules: SkillBundleRules = {}) {
  check(Buffer.byteLength(path) <= 240 && path.normalize('NFC') === path, 'path');
  const parts = path.split('/');
  check(parts.length <= 8, 'path');
  if (!directory && (SKILL_ROOT_FILES as readonly string[]).includes(path)) return;
  check((SKILL_DIRECTORIES as readonly string[]).includes(parts[0]!) && (directory || parts.length > 1), 'path');
  for (const segment of parts) {
    const part = segment.normalize('NFKC');
    assertSkillText(part);
    check(!forbiddenName.test(part) || (rules.credentialReferences === true && exampleName.test(part)), 'sensitive');
    check(part && part.trim() === part && !part.startsWith('.') && !part.endsWith('.')
      && !/[/\\:\p{Cc}\p{Cs}\p{Cf}<>"|?*]/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part), 'path');
  }
}

// Encode the base64url array separately because the protocol canonicalizer bounds individual objects at 1 MiB.
function encode(manifest: SkillManifest, contents: string[]) {
  const canonical = platformCanonicalJson(manifest);
  check(Buffer.byteLength(canonical) <= PLATFORM_MAX_HTTP_BODY_BYTES - 1024, 'too-large');
  const bytes = Buffer.from(`{"contents":${JSON.stringify(contents)},"manifest":${canonical}}`);
  check(bytes.length <= MAX_BUNDLE_BYTES, 'too-large');
  return bytes;
}

function describe(paths: string[], contents: string[], rules: SkillBundleRules = {}): SkillManifest {
  check(paths.length <= MAX_FILES && contents.length === paths.length, 'too-large');
  const names = new Map<string, string>();
  let total = 0, fields: Record<string, unknown> | undefined;
  const files = paths.map((path, i) => {
    safePath(path, false, rules);
    let prefix = '';
    for (const part of path.split('/')) {
      prefix += '/' + part;
      const key = prefix.normalize('NFKC').toUpperCase();
      check(!names.has(key) || names.get(key) === prefix, 'path');
      names.set(key, prefix);
    }
    const value = contents[i];
    check(typeof value === 'string' && value.length <= Math.ceil(limit(path) * 4 / 3));
    const data = Buffer.from(value, 'base64url');
    total += data.length;
    check(data.toString('base64url') === value, 'content');
    check(data.length <= limit(path) && total <= MAX_TOTAL, 'too-large');
    const text = textFile(data, path === metadataPath ? {} : rules);
    if (path === 'SKILL.md') check(text.trim(), 'manifest');
    if (path === metadataPath) fields = metadata(text);
    return { path, bytes: data.length, digest: sha(data) };
  });
  const manifest = { ...fields, files };
  check(isSkillManifest(manifest), 'manifest');
  for (const field of [manifest.slug, manifest.version, ...manifest.resources]) assertSkillText(field);
  assertSkillText(manifest.name);
  assertSkillText(manifest.description);
  return manifest;
}

export function verifySkillBundle(bytes: Buffer, rules: SkillBundleRules = {}) {
  const { contents, ...facts } = readBundle(bytes, rules);
  return facts;
}

/** Verified file bytes in manifest order. Callers write them only below their own staging directory. */
export function unpackSkillBundle(bytes: Buffer, rules: SkillBundleRules = {}) {
  const { contents, ...facts } = readBundle(bytes, rules);
  return { ...facts, files: facts.manifest.files.map((file, i) => ({ path: file.path, data: Buffer.from(contents[i]!, 'base64url') })) };
}

function readBundle(bytes: Buffer, rules: SkillBundleRules = {}) {
  check(Buffer.isBuffer(bytes) && bytes.length <= MAX_BUNDLE_BYTES);
  // Bound the large array before parsing any JSON. Canonical base64url strings never contain quotes.
  const wire = bytes.toString('utf8'), prefix = '{"contents":["', separator = '"],"manifest":';
  const boundary = wire.indexOf(separator);
  check(wire.startsWith(prefix) && boundary >= prefix.length && bytes.length - boundary <= PLATFORM_MAX_HTTP_BODY_BYTES);
  const contents = wire.slice(prefix.length, boundary).split('","', MAX_FILES + 1);
  check(contents.length <= MAX_FILES);
  const supplied = parse(wire.slice(boundary + separator.length, -1));
  check(Array.isArray(supplied?.files) && supplied.files.length === contents.length);
  const manifest = describe(supplied.files.map((file: unknown) => {
    check(file && typeof file === 'object' && 'path' in file && typeof file.path === 'string');
    return file.path;
  }), contents, rules);
  // Exact reconstruction rejects duplicate keys, trailing data, undeclared fields and forged file descriptors.
  check(encode(manifest, contents).equals(bytes));
  return { manifest, manifestDigest: skillCanonicalDigest(manifest), treeDigest: skillCanonicalDigest(manifest.files), bundleDigest: sha(bytes), contents };
}

export interface SkillPackOptions extends SkillBundleRules {
  /** Local editor or OS metadata file names to leave out, e.g. `.DS_Store`. Never applied to release trees. */
  ignore?(name: string): boolean;
  /** Local cache directory names to leave out with their contents, e.g. `__pycache__`. Never applied to release trees. */
  ignoreDirectory?(name: string): boolean;
}
export async function packSkillBundle(root: string, options: SkillPackOptions = {}): Promise<Buffer> {
  try {
    const entries = await readDirectory(root, options);
    const paths = [...entries.keys()].sort(), contents = paths.map(path => entries.get(path)!);
    return encode(describe(paths, contents, options), contents);
  } catch (error) { rethrow(error); }
}

function rethrow(error: unknown): never {
  const reason = (error as { reason?: unknown } | null)?.reason;
  invalid(typeof reason === 'string' ? skillBundleReason(error) : 'unreadable');
}

export interface SkillFileData { path: string; data: Buffer }
/**
 * Files of one skill folder under the same rules as `packSkillBundle`, without requiring `manifest.yaml`.
 * Personal library mode reads DSH-native folders this way and supplies the manifest itself.
 */
export async function readSkillDirectory(root: string, options: SkillPackOptions = {}): Promise<SkillFileData[]> {
  try {
    const entries = await readDirectory(root, options);
    return [...entries.keys()].sort().map(path => {
      const data = Buffer.from(entries.get(path)!, 'base64url');
      safePath(path, false, options);
      check(data.length <= limit(path), 'too-large');
      textFile(data, options);
      return { path, data };
    });
  } catch (error) { rethrow(error); }
}

/** Canonical bundle for in-memory files, e.g. after Gateway rewrites `manifest.yaml`. Same checks as a packed folder. */
export function packSkillFiles(files: readonly SkillFileData[], rules: SkillBundleRules = {}): Buffer {
  check(Array.isArray(files) && files.length <= MAX_FILES, 'too-large');
  const sorted = [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  check(sorted.every((file, i) => typeof file?.path === 'string' && Buffer.isBuffer(file.data) && (!i || sorted[i - 1]!.path !== file.path)), 'path');
  const contents = sorted.map(file => file.data.toString('base64url'));
  return encode(describe(sorted.map(file => file.path), contents, rules), contents);
}

/** `manifest.yaml` text for the given v1 fields, as canonical JSON. Rejects anything the verifier would not read back. */
export function skillManifestText(fields: Omit<SkillManifest, 'files'>): string {
  const text = platformCanonicalJson(fields) + '\n';
  const parsed = metadata(text);
  check(isSkillManifest({ ...parsed, files: [{ path: 'SKILL.md', bytes: 1, digest: '0'.repeat(64) },
    { path: metadataPath, bytes: 1, digest: '0'.repeat(64) }] }), 'manifest');
  assertSkillText(text);
  return text;
}

async function readDirectory(root: string, options: SkillPackOptions): Promise<Map<string, string>> {
  check(typeof root === 'string' && root.trim(), 'unreadable');
  const source = resolve(root);
  check((await lstat(source)).isDirectory(), 'link');
  const base = await realpath(source), entries = new Map<string, string>();
  let total = 0, visited = 0;
  async function walk(dir: string) {
    const folder = join(base, dir);
    check((await lstat(folder)).isDirectory() && await realpath(folder) === folder, 'link');
    for await (const entry of await opendir(folder)) {
      const name = entry.name;
      check(!name.includes('\uFFFD'), 'path');
      check(++visited <= MAX_FILES * 8, 'too-large');
      const path = dir ? `${dir}/${name}` : name;
      const absolute = join(base, path);
      if (!entry.isDirectory() && !entry.isSymbolicLink() && options.ignore?.(name)) continue;
      if (entry.isDirectory() && options.ignoreDirectory?.(name)) continue;
      check(!entry.isSymbolicLink(), 'link');
      safePath(path, entry.isDirectory(), options);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const before = await lstat(absolute);
      total += before.size;
      check(before.isFile() && before.nlink === 1 && await realpath(absolute) === absolute, 'link');
      check(before.size <= limit(path) && total <= MAX_TOTAL && entries.size < MAX_FILES, 'too-large');
      const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        check(stat.isFile() && stat.nlink === 1 && stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size, 'unreadable');
        const data = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        check(offset === stat.size && (await handle.stat()).ctimeMs === stat.ctimeMs && await realpath(absolute) === absolute, 'unreadable');
        entries.set(path, data.toString('base64url', 0, offset));
      } finally { await handle.close(); }
    }
  }
  await walk('');
  return entries;
}
