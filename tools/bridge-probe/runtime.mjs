import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { supportedCordis, supportedDsh } from '../../packages/dsh-mobile-bridge/src/host-version.ts';

// Check the actual files without importing plugins or consulting another installation.
export function checkBridgeRuntime(directory) {
  const root = realpathSync.native(directory);
  function local(file) {
    const actual = realpathSync.native(file);
    if (!actual.startsWith(root + sep)) throw new Error(`Outside DSH installation: ${file}`);
    if (!statSync(actual).isFile()) throw new Error(`Expected a DSH installation file: ${file}`);
    return actual;
  }
  for (const [id, version] of [['dsh', supportedDsh], ['cordis', supportedCordis], ['dsh-session-persistence-jsonl', supportedDsh]]) {
    const name = `@deepseek-ai/${id}`;
    const dir = id === 'dsh' ? root : join(root, 'node_modules', name);
    const pkg = JSON.parse(readFileSync(local(join(dir, 'package.json')), 'utf8'));
    if (pkg.name !== name || pkg.version !== version) throw new Error(`Expected ${name}@${version}, found ${pkg.name}@${pkg.version}`);
    if (id !== 'dsh') local(join(dir, 'lib/index.js'));
  }
  return supportedDsh;
}
