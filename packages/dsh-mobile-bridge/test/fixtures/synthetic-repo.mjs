import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const gitEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
export function git(root, ...args) { execFileSync('git', args, { cwd: root, env: gitEnv, stdio: 'pipe' }); }

export async function syntheticRepo(root, branch, remote) {
  git(root, 'init', '--template=', '-b', branch);
  git(root, 'remote', 'add', 'origin', remote);
  // Synthetic empty tree and HEAD, with no user Git identity or commit command.
  async function object(type, value) {
    const data = Buffer.from(`${type} ${Buffer.byteLength(value)}\0${value}`);
    const id = createHash('sha1').update(data).digest('hex');
    const dir = join(root, '.git', 'objects', id.slice(0, 2));
    await mkdir(dir, { recursive: true }); await writeFile(join(dir, id.slice(2)), deflateSync(data));
    return id;
  }
  const who = 'fixture <fixture@example.invalid> 1000000000 +0000';
  const head = await object('commit', `tree ${await object('tree', '')}\nauthor ${who}\ncommitter ${who}\n\nfixture\n`);
  await mkdir(join(root, '.git', 'refs', 'heads', 'release'), { recursive: true });
  await writeFile(join(root, '.git', 'refs', 'heads', branch), `${head}\n`);
  return head;
}
