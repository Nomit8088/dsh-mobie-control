import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { cp, lstat, mkdir, open, opendir, realpath, rename, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkObsidianAbort, ObsidianVaultError } from "./obsidian-git.ts";

export const MAX_VAULT_ENTRIES = 50_000;
const NO_FOLLOW = constants.O_NOFOLLOW;
const MAX_DEPTH = 48;
const MAX_PATH_BYTES = 1_024;
const ACCOUNT_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface VaultStoragePaths {
  readonly container: string;
  readonly root: string;
  readonly stage: string;
  readonly backup: string;
}

export interface InspectedVaultPath {
  readonly absolute: string;
  readonly stats: Stats | undefined;
}

export function pathKey(segment: string): string {
  return segment.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();
}

function validSegment(part: string): boolean {
  const key = pathKey(part);
  return key !== "" && key !== "." && key !== ".." && !/[\\/:*?"<>|\p{Cc}]/u.test(key) &&
    !/[. ]$/.test(key) && Buffer.byteLength(part) <= 255 && Buffer.from(part).toString() === part;
}

export function vaultPathParts(path: string, access: "notes" | "checkout" = "notes"): string[] {
  if (typeof path !== "string" || Buffer.byteLength(path) > MAX_PATH_BYTES) throw new ObsidianVaultError("invalid-path");
  const parts = path.split("/");
  if (parts.length > MAX_DEPTH || parts.some(part => {
    const key = pathKey(part);
    return !validSegment(part) || key === ".git" || (access === "notes" && key === ".obsidian");
  })) throw new ObsidianVaultError("invalid-path");
  return parts;
}

export function isMarkdown(path: string): boolean {
  return /\.md$/i.test(path);
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function maybeLstat(path: string): Promise<Stats | undefined> {
  try { return await lstat(path); }
  catch (error) { if (missing(error)) return undefined; throw error; }
}

async function assertAvailableName(directory: string, requested: string): Promise<void> {
  const key = pathKey(requested);
  for await (const entry of await opendir(directory)) {
    if (pathKey(entry.name) === key) throw new ObsidianVaultError("unsafe-vault");
  }
}

async function containsExactEntry(directory: string, name: string): Promise<boolean> {
  for await (const entry of await opendir(directory)) {
    if (entry.name === name) return true;
  }
  return false;
}

async function verifiedDirectory(path: string, create: boolean): Promise<boolean> {
  let stats = await maybeLstat(path);
  if (!stats && create) {
    try { await mkdir(path, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error; }
    stats = await lstat(path);
  }
  if (!stats) return false;
  if (!stats.isDirectory() || await realpath(path) !== path) throw new ObsidianVaultError("unsafe-vault");
  return true;
}

export function validateVaultAccount(accountId: string): void {
  if (typeof accountId !== "string" || !ACCOUNT_SEGMENT.test(accountId)) throw new ObsidianVaultError("invalid-path");
}

export async function vaultStorage(dataDir: string, accountId: string, create: boolean): Promise<VaultStoragePaths | undefined> {
  validateVaultAccount(accountId);
  if (typeof NO_FOLLOW !== "number" || process.platform === "win32") throw new ObsidianVaultError("unsafe-vault");
  if (create) await mkdir(resolve(dataDir), { recursive: true, mode: 0o700 });
  let base: string;
  try { base = await realpath(resolve(dataDir)); }
  catch (error) { if (missing(error)) return; throw error; }
  const accounts = join(base, "accounts");
  const account = join(accounts, accountId);
  const container = join(account, "obsidian");
  if (!await verifiedDirectory(accounts, create) || !await verifiedDirectory(account, create)) return;
  // Account IDs are case-sensitive even when the backing filesystem folds case.
  if (!await containsExactEntry(accounts, accountId)) throw new ObsidianVaultError("unsafe-vault");
  if (!await verifiedDirectory(container, create)) return;
  return { container, root: join(container, "vault"), stage: join(container, "stage"), backup: join(container, "backup") };
}

export async function recoverVault(paths: VaultStoragePaths): Promise<boolean> {
  const active = await verifiedDirectory(paths.root, false);
  const backup = await verifiedDirectory(paths.backup, false);
  if (await verifiedDirectory(paths.stage, false)) await rm(paths.stage, { recursive: true, force: true });
  if (backup && !active) await rename(paths.backup, paths.root);
  else if (backup) await rm(paths.backup, { recursive: true, force: true });
  return active || backup;
}

export async function publishVault(paths: VaultStoragePaths, hadActive: boolean, signal?: AbortSignal, check?: () => void): Promise<void> {
  checkObsidianAbort(signal);
  check?.();
  if (hadActive) await rename(paths.root, paths.backup);
  try {
    checkObsidianAbort(signal);
    check?.();
    await rename(paths.stage, paths.root);
  } catch (error) {
    if (hadActive) await rename(paths.backup, paths.root);
    throw error;
  }
  if (hadActive) await rm(paths.backup, { recursive: true, force: true });
}

export async function discardStage(paths: VaultStoragePaths): Promise<void> {
  if (await verifiedDirectory(paths.stage, false)) await rm(paths.stage, { recursive: true, force: true });
}

export async function stageVault(paths: VaultStoragePaths, signal?: AbortSignal): Promise<void> {
  checkObsidianAbort(signal);
  await cp(paths.root, paths.stage, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true });
  checkObsidianAbort(signal);
}

export async function inspectVaultPath(root: string, parts: readonly string[], options: {
  readonly missingLeaf?: boolean;
  readonly createParents?: boolean;
} = {}): Promise<InspectedVaultPath> {
  if (!await verifiedDirectory(root, false)) throw new ObsidianVaultError("not-connected");
  let absolute = root;
  const segments = parts.entries();
  for (const [index, part] of segments) {
    const parent = absolute;
    absolute = join(parent, part);
    const leaf = index === parts.length - 1;
    let stats = await maybeLstat(absolute);
    if (!stats && !leaf && options.createParents) {
      await assertAvailableName(parent, part);
      await mkdir(absolute, { mode: 0o700 });
      stats = await lstat(absolute);
    }
    if (!stats) {
      if (leaf && options.missingLeaf) {
        await assertAvailableName(parent, part);
        return { absolute, stats };
      }
      throw new ObsidianVaultError("not-found");
    }
    if ((!stats.isDirectory() && (!leaf || !stats.isFile() || stats.nlink !== 1)) || await realpath(absolute) !== absolute) {
      throw new ObsidianVaultError("unsafe-vault");
    }
    if (leaf) return { absolute, stats };
  }
  return { absolute, stats: await lstat(absolute) };
}

// A connector-created clone has only these local configuration keys. Inspect them
// before invoking Git so repository config cannot add a helper, proxy, or another URL.
function expectedCloneConfig(section: string, key: string, value: string): boolean {
  if (section === "[core]") {
    if (key === "repositoryformatversion") return value === "0" || value === "1";
    if (key === "bare") return value === "false";
    return ["filemode", "logallrefupdates", "ignorecase", "precomposeunicode", "symlinks"].includes(key) &&
      (value === "true" || value === "false");
  }
  if (section === "[extensions]") return key === "objectformat" && value === "sha256";
  if (section === '[remote "origin"]') {
    return (key === "url" && /^https:\/\/[a-z0-9_.:\/-]+$/i.test(value)) ||
      (key === "tagopt" && value === "--no-tags") ||
      (key === "fetch" && /^\+refs\/heads\/[a-z0-9_./-]+:refs\/remotes\/origin\/[a-z0-9_./-]+$/i.test(value));
  }
  return /^\[branch "[a-z0-9_./-]+"\]$/i.test(section) &&
    ((key === "remote" && value === "origin") || (key === "merge" && /^refs\/heads\/[a-z0-9_./-]+$/i.test(value)));
}

export async function verifyVaultMetadata(root: string, signal?: AbortSignal): Promise<void> {
  const metadata = await inspectVaultPath(root, [".git"]);
  if (!metadata.stats?.isDirectory()) throw new ObsidianVaultError("unsafe-vault");
  const config = await readVaultBytes(root, [".git", "config"], 8_192, signal);
  const seen = new Set<string>();
  let section = "";
  for (const line of decodeVaultText(config.bytes).trimEnd().split("\n")) {
    if (line.startsWith("[")) {
      section = line;
      continue;
    }
    const entry = /^\t([a-zA-Z]+) = (.+)$/.exec(line);
    const key = entry?.[1]?.toLowerCase();
    if (!entry || !key || seen.has(`${section}/${key}`) || !expectedCloneConfig(section, key, entry[2]!)) {
      throw new ObsidianVaultError("unsafe-vault");
    }
    seen.add(`${section}/${key}`);
  }
  for (const parts of [["commondir"], ["objects", "info", "alternates"], ["objects", "info", "http-alternates"], ["info", "grafts"]]) {
    if (await maybeLstat(join(root, ".git", ...parts))) throw new ObsidianVaultError("unsafe-vault");
  }
}

export async function measureVault(root: string, limit: number, signal?: AbortSignal, changing: boolean | "git" = false): Promise<number> {
  if (!await verifiedDirectory(root, false)) {
    if (changing) return 0;
    throw new ObsidianVaultError("not-connected");
  }
  const pending = [{ path: root, depth: 0 }];
  let bytes = 0;
  let entries = 0;
  while (pending.length > 0) {
    const directory = pending.pop()!;
    checkObsidianAbort(signal);
    try {
      for await (const entry of await opendir(directory.path)) {
        checkObsidianAbort(signal);
        if (++entries > MAX_VAULT_ENTRIES || directory.depth > MAX_DEPTH + 4) throw new ObsidianVaultError("quota-exceeded");
        const path = join(directory.path, entry.name);
        const stats = await maybeLstat(path);
        if (!stats && changing) continue;
        if (stats?.isDirectory()) pending.push({ path, depth: directory.depth + 1 });
        else if (stats?.isFile() && stats.nlink === 1) bytes += stats.size;
        else {
          // Git replaces metadata and publishes pack files via link/unlink. Only
          // restart once after confirming the transition, recounting every entry.
          if (changing === "git" && stats?.isFile() && (
            (stats.nlink === 0 && path.startsWith(join(root, ".git") + "/")) ||
            (stats.nlink === 2 && directory.path === join(root, ".git", "objects", "pack"))
          )) {
            const current = await maybeLstat(path);
            if (!current || (current.isFile() && current.nlink === 1)) return measureVault(root, limit, signal, true);
          }
          throw new ObsidianVaultError("unsafe-vault");
        }
        if (bytes > limit) throw new ObsidianVaultError("quota-exceeded");
      }
    } catch (error) {
      if (!changing || !missing(error)) throw error;
    }
  }
  return bytes;
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && b.nlink === 1;
}

export async function readVaultBytes(root: string, parts: readonly string[], limit: number, signal?: AbortSignal): Promise<{ bytes: Buffer; stats: Stats }> {
  checkObsidianAbort(signal);
  const path = await inspectVaultPath(root, parts);
  if (!path.stats?.isFile()) throw new ObsidianVaultError("not-found");
  if (path.stats.size > limit) throw new ObsidianVaultError("invalid-note");
  const handle = await open(path.absolute, constants.O_RDONLY | constants.O_NONBLOCK | NO_FOLLOW);
  try {
    const initial = await handle.stat();
    if (!initial.isFile() || !sameFile(path.stats, initial)) throw new ObsidianVaultError("unsafe-vault");
    const bytes = Buffer.alloc(initial.size);
    for (let position = 0; position < bytes.length;) {
      checkObsidianAbort(signal);
      const { bytesRead } = await handle.read(bytes, position, bytes.length - position, position);
      if (bytesRead === 0) throw new ObsidianVaultError("unsafe-vault");
      position += bytesRead;
    }
    const confirmed = await inspectVaultPath(root, parts);
    if (!confirmed.stats || !sameFile(initial, confirmed.stats)) throw new ObsidianVaultError("unsafe-vault");
    checkObsidianAbort(signal);
    return { bytes, stats: initial };
  } finally {
    await handle.close();
  }
}

export function decodeVaultText(bytes: Buffer): string {
  try {
    const text = decoder.decode(bytes);
    if (!text.includes("\0")) return text;
  } catch { /* Invalid UTF-8. */ }
  throw new ObsidianVaultError("invalid-note");
}

export async function storeVaultNote(root: string, parts: readonly string[], path: InspectedVaultPath, bytes: Buffer, signal?: AbortSignal): Promise<void> {
  const parent = await inspectVaultPath(root, parts.slice(0, -1));
  const scratch = join(parent.absolute, `.cetus-${randomUUID()}.tmp`);
  const handle = await open(scratch, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const confirmed = await inspectVaultPath(root, parts, { missingLeaf: true });
    if ((path.stats && (!confirmed.stats || !sameFile(path.stats, confirmed.stats))) || (!path.stats && confirmed.stats)) {
      throw new ObsidianVaultError("unsafe-vault");
    }
    checkObsidianAbort(signal);
    await rename(scratch, confirmed.absolute);
  } finally {
    await unlink(scratch).catch(error => { if (!missing(error)) throw error; });
  }
}
