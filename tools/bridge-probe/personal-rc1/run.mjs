import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const personal = new URL('../personal-access.mjs', import.meta.url);
const lan = new URL('../personal-lan/roundtrip.mjs', import.meta.url);

// Each scenario runs in two fresh processes. Only its temporary state crosses the restart.
export function runRc1Probe(scenarioUrl = new URL('./turn.mjs', import.meta.url)) {
  const install = process.env.DSH_INSTALL_DIR;
  assert.ok(install && isAbsolute(install), 'set DSH_INSTALL_DIR to the installed RC1 CLI');
  const installRoot = realpathSync.native(install);
  const scenario = realpathSync(fileURLToPath(scenarioUrl));
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'cetus-rc1-'));
  const home = join(root, '.dsh');
  const cwd = join(root, 'workspace');
  const env = {
    SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TMP: root, TEMP: root, TMPDIR: root,
    APPDATA: root, LOCALAPPDATA: root, DSH_HOME: home, DSH_PROFILE: 'personal-rc1',
    DSH_PROFILE_DIR: join(home, 'profiles', 'personal-rc1'), DSH_TELEMETRY_DISABLED: '1',
    DSH_INSTALL_DIR: installRoot, DSH_PERMISSION_MODE: 'read-only',
  };
  const started = performance.now();
  function phase(name) {
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE || process.execPath,
      [fileURLToPath(new URL('./child.mjs', import.meta.url)), name, scenario],
      { env, cwd, stdio: 'ignore', windowsHide: true, timeout: 45_000 });
    if (result.error) throw result.error;
    const report = join(root, `${name}.json`);
    assert.ok(existsSync(report), `${name} exited without evidence (${result.status})`);
    const evidence = JSON.parse(readFileSync(report, 'utf8'));
    assert.equal(result.status, 0, `${name} failed: ${JSON.stringify(evidence.failure)}`);
    assert.ok(!evidence.failure);
    return evidence;
  }
  let evidence;
  try {
    if (scenario === fileURLToPath(lan)) {
      assert.ok(process.env.CETUS_TEST_LAN_INTERFACE === '0', 'opt in with CETUS_TEST_LAN_INTERFACE=0');
      env.CETUS_TEST_LAN_INTERFACE = '0';
    }
    if (scenario === fileURLToPath(personal) || scenario === fileURLToPath(lan)) {
      env.CETUS_RC1_WRAP = randomBytes(32).toString('base64url');
    }
    mkdirSync(cwd);
    mkdirSync(home);
    const first = phase('exercise');
    const second = phase('recover');
    assert.equal(first.externalConnections + second.externalConnections, 0);
    evidence = { ...first, ...second };
  } finally {
    delete env.CETUS_RC1_WRAP;
    assert.equal(dirname(root), temp);
    assert.equal(realpathSync.native(root), root);
    rmSync(root, { recursive: true, maxRetries: 3 });
  }
  return { ...evidence, cleaned: !existsSync(root), elapsedMs: Math.round(performance.now() - started) };
}

if (import.meta.main) {
  const choices = { '--personal': personal, '--lan': lan };
  assert.ok(process.argv.length === 2 || (process.argv.length === 3 && Object.hasOwn(choices, process.argv[2])));
  console.log(JSON.stringify(runRc1Probe(choices[process.argv[2]])));
}
