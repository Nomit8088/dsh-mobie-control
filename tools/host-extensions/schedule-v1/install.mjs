import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, lstat, realpath } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HASHES, VERSION, outputs } from './patch.mjs';

export const EXTENSION = 'dsh-mobile-schedule-v1';
const backupName = '.dsh-mobile-schedule-v1-upstream';
const digest = (value) => createHash('sha256').update(value).digest('hex');
async function optional(path) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}
async function regular(path, allowMissing = false) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error(`Refusing non-regular file: ${path}`);
  } catch (error) { if (allowMissing && error.code === 'ENOENT') return; throw error; }
}

/** Preflight every file before writing. Interrupted installs are repairable by rerun. */
export async function install(hostRoot, { apply = false } = {}) {
  const host = await realpath(resolve(hostRoot));
  const hostPackage = JSON.parse(await readFile(join(host, 'package.json'), 'utf8'));
  if (hostPackage.name !== '@deepseek-ai/dsh' || hostPackage.version !== VERSION) {
    throw new Error(`Unsupported host ${hostPackage.name}@${hostPackage.version}; expected @deepseek-ai/dsh@${VERSION}`);
  }
  const packageRoot = join(host, 'node_modules/@deepseek-ai/dsh-schedule');
  if ((await realpath(packageRoot)).toLowerCase() !== resolve(packageRoot).toLowerCase()) {
    throw new Error(`Schedule package must be an ordinary directory under the selected host: ${packageRoot}`);
  }
  const backup = join(packageRoot, backupName);
  const originals = new Map();
  const observed = new Map();
  for (const [path, hash] of Object.entries(HASHES)) {
    const target = join(packageRoot, path);
    await regular(target);
    const current = await readFile(target, 'utf8');
    observed.set(path, current);
    const savedPath = join(backup, path);
    await regular(savedPath, true);
    const saved = await optional(savedPath);
    const original = saved ?? current;
    if (digest(original) !== hash) throw new Error(`Unsupported upstream hash: ${path}`);
    originals.set(path, original);
  }
  const schedulePackage = JSON.parse(originals.get('package.json'));
  if (schedulePackage.name !== '@deepseek-ai/dsh-schedule' || schedulePackage.version !== VERSION) {
    throw new Error('Schedule package identity/version mismatch');
  }
  const desired = await outputs(originals);
  const changes = [];
  for (const [path, content] of desired) {
    const target = join(packageRoot, path);
    await regular(target, true);
    const current = observed.has(path) ? observed.get(path) : await optional(target);
    const original = originals.get(path);
    if (current !== undefined && current !== content && current !== original) {
      throw new Error(`Refusing modified extension/host artifact: ${path}`);
    }
    if (current !== content) changes.push(path);
    observed.set(path, current);
  }
  if (apply && changes.length) {
    // Immutable originals permit exact output reconstruction after interrupted work.
    for (const [path, content] of originals) {
      const target = join(backup, path);
      await mkdir(dirname(target), { recursive: true });
      if (await optional(target) === undefined) await writeFile(target, content, { flag: 'wx' });
    }
    for (const path of changes) {
      const target = join(packageRoot, path);
      // Recheck the observed state immediately before replacing this artifact.
      if (await optional(target) !== observed.get(path)) throw new Error(`Concurrent artifact change: ${path}`);
      await mkdir(dirname(target), { recursive: true });
      const staged = `${target}.${randomUUID()}.tmp`;
      await writeFile(staged, desired.get(path), { flag: 'wx' });
      await rename(staged, target);
    }
  }
  return {
    extension: EXTENSION, hostVersion: VERSION, packageRoot,
    mode: apply ? 'apply' : 'check', changedFiles: changes,
    state: changes.length ? (apply ? 'applied' : 'pending') : 'already-applied',
    outputHashes: Object.fromEntries([...desired].map(([path, content]) => [path, digest(content)])),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const rootIndex = args.indexOf('--host-root');
    if (rootIndex < 0 || !args[rootIndex + 1]
      || args.some((arg, index) => index !== rootIndex + 1 && !['--host-root', '--apply', '--check'].includes(arg))
      || (args.includes('--apply') && args.includes('--check'))) {
      throw new Error('Usage: node tools/host-extensions/schedule-v1/install.mjs --host-root <DSH installation or controlled copy> [--check|--apply]');
    }
    console.log(JSON.stringify(await install(args[rootIndex + 1], { apply: args.includes('--apply') }), null, 2));
  } catch (error) {
    console.error(error.stack ?? String(error));
    process.exitCode = 1;
  }
}
