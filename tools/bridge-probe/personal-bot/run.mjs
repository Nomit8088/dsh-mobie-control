import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Both the App and the standalone runtime are restarted. No managed profile or owner environment is inherited. */
export function runBotProbe() {
  assert.equal(process.env.CETUS_TEST_LAN_INTERFACE, '0', 'opt in with CETUS_TEST_LAN_INTERFACE=0');
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'cetus-bot-probe-'));
  const env = {
    SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    TMP: root, TEMP: root, TMPDIR: root, CETUS_TEST_LAN_INTERFACE: '0', CETUS_RC1_WRAP: randomBytes(32).toString('base64url'),
    MASTRA_TELEMETRY_DISABLED: 'true',
  };
  const start = performance.now();
  const phase = name => {
    const child = spawnSync(process.env.DSH_NODE_EXECUTABLE || process.execPath,
      [fileURLToPath(new URL('./child.mjs', import.meta.url)), name],
      { cwd: root, env, stdio: 'ignore', windowsHide: true, timeout: 45_000 });
    if (child.error) throw child.error;
    const report = join(root, `${name}.json`);
    assert.ok(existsSync(report), `${name} exited without evidence (${child.status})`);
    const evidence = JSON.parse(readFileSync(report, 'utf8'));
    assert.equal(child.status, 0, `${name} failed: ${JSON.stringify(evidence.failure)}`);
    assert.ok(!evidence.failure);
    assert.equal(evidence.externalConnections, 0);
    assert.equal(evidence.remainingListeners, 0);
    return evidence;
  };
  let result;
  try {
    result = { ...phase('exercise'), ...phase('recover') };
  } finally {
    delete env.CETUS_RC1_WRAP;
    assert.equal(dirname(root), temp);
    assert.equal(realpathSync.native(root), root);
    rmSync(root, { recursive: true, maxRetries: 3 });
  }
  return { ...result, cleaned: !existsSync(root), elapsedMs: Math.round(performance.now() - start) };
}

if (import.meta.main) console.log(JSON.stringify(runBotProbe()));
