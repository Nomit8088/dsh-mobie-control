import { createHash } from 'node:crypto';
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// Gradle keys artifacts by repository. Keep one complete metadata snapshot intact and
// seed its missing content-addressed files from the existing read-only dependency cache.
export async function seedGradleCache(env, metadataCache) {
  const source = resolve(metadataCache, 'modules-2');
  const primary = resolve(env.GRADLE_RO_DEP_CACHE, 'modules-2');
  const home = resolve(env.GRADLE_USER_HOME);
  for (const dir of [source, primary, home]) {
    if (realpathSync.native(dir) !== dir || !lstatSync(dir).isDirectory()) throw new Error('Unexpected Gradle cache path');
  }
  if (home !== resolve(env.HOME, 'gradle')) throw new Error('Expected a private Gradle home');
  const target = join(home, 'caches');
  mkdirSync(target);
  const copied = new Set();
  const stats = { artifacts: 0, added: 0, metadata: 0 };
  async function visit(root, parts) {
    const dir = join(root, ...parts);
    if (realpathSync.native(dir) !== dir) throw new Error('Unexpected dependency link');
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isSymbolicLink() || realpathSync.native(path) !== path) throw new Error('Unexpected dependency link');
      if (item.isDirectory()) { await visit(root, [...parts, item.name]); continue; }
      if (!item.isFile()) throw new Error('Unexpected dependency entry');
      const relative = join(...parts, item.name);
      if (copied.has(relative)) continue;
      const to = join(target, 'modules-2', relative);
      if (parts[0] === 'files-2.1') {
        if (parts.length !== 5 || !/^[0-9a-f]{1,40}$/.test(basename(dir)) || !/\.(jar|aar|pom|module|zip)$/.test(item.name)) {
          throw new Error('Unexpected Gradle artifact layout');
        }
      } else if (!item.name.endsWith('.bin')) throw new Error('Unexpected Gradle metadata');
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(path, to, constants.COPYFILE_EXCL);
      if (parts[0] === 'files-2.1') {
        const digest = createHash('sha1'); // Gradle files-2.1 directory format, not a trust anchor.
        for await (const chunk of createReadStream(to)) digest.update(chunk);
        if (digest.digest('hex') !== basename(dir).padStart(40, '0')) throw new Error('Gradle artifact does not match its cache address');
        stats.artifacts++;
        if (root === primary) stats.added++;
      } else stats.metadata++;
      copied.add(relative);
    }
  }
  await visit(source, ['metadata-2.107']);
  await visit(source, ['files-2.1']);
  await visit(primary, ['files-2.1']);
  return stats;
}
