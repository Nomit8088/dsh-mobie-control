import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Last tracked Gateway build without the P8 setup channel. The working `lib` is rebuilt from source, so it cannot stand in for it. */
export const PRE_SETUP_COMMIT = 'cdc72141559fdb7b7f1a4084057faf676607185d';
const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
// `git archive` inside a subdirectory only sees that subtree, so it runs from the repository root.
const root = join(pkg, '..', '..');

/**
 * Extracts that build below the package, so `@dsh-mobile/protocol` still resolves, and returns its entry points.
 * Returns null (callers skip) when the commit is not in this clone.
 */
export async function preSetupGateway(t) {
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try { git('cat-file', '-e', `${PRE_SETUP_COMMIT}^{commit}`); } catch { return null; }
  const dir = await mkdtemp(join(pkg, '.baseline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync('tar', ['-x', '-C', dir], { input: git('archive', '--prefix=lib/', `${PRE_SETUP_COMMIT}:packages/gateway/lib`) });
  const load = name => import(pathToFileURL(join(dir, 'lib', name)).href);
  return {
    PlatformApi: (await load('platform-api.js')).PlatformApi, PlatformSigning: (await load('platform-signing.js')).PlatformSigning,
    PlatformStore: (await load('platform-store.js')).PlatformStore, platformServices: (await load('platform-server.js')).platformServices,
  };
}
