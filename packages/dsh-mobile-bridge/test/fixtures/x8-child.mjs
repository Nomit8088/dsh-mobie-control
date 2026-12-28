import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// Only a private anonymous pipe, no signal or PID lookup. Both generations self-expire.
const birth = randomUUID();
const send = data => process.stdout.write(JSON.stringify({ pid: process.pid, birth, ...data }) + '\n');
const watchdog = setTimeout(() => process.exit(70), 5000);
const [role, claimId] = process.argv.slice(2);
// Negative control within the disposable test root. A cwd alone does not constrain either generation.
for (const dir of ['.', tmpdir(), '..']) {
  if (readFileSync(join(dir, 'marker'), 'utf8') !== claimId) process.exit(72);
  writeFileSync(join(dir, `${role}.control`), birth, { flag: 'wx', mode: 0o600 });
}
send({ role, claimId, cwd: realpathSync('.'), temp: realpathSync(tmpdir()), keys: Object.keys(process.env) });
if (role === 'parent') {
  process.stdin.once('data', message => {
    if (message.toString() !== birth) process.exit(71);
    // The Windows negative control must survive its parent's default job cleanup.
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'child', claimId], {
      env: process.env, detached: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'inherit', 'ignore'],
    });
    child.once('spawn', () => process.exit(42));
  });
} else {
  // EOF on the private pipe proves the original writer is gone, never that the tree is empty.
  process.stdin.resume().once('end', () => {
    send({ role: 'after-close', claimId });
    clearTimeout(watchdog);
  });
}
